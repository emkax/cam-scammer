import { describe, expect, it } from 'vitest';
import { createPixelBuffer } from '../canvasUtils';
import { enhanceDocument } from '../enhance';
import { DEFAULT_ENHANCEMENT_OPTIONS, type PixelBuffer } from '../types';

function createShadowedDocFixture(): {
  buf: PixelBuffer;
  isText: (x: number, y: number) => boolean;
} {
  const W = 320;
  const H = 240;
  const buf = createPixelBuffer(W, H);

  const isText = (x: number, y: number) => {
    const inLeftColumn = x >= 40 && x <= 130;
    const inRightColumn = x >= 190 && x <= 280;
    const inRow = y >= 40 && y <= 200 && y % 28 < 6;
    return (inLeftColumn || inRightColumn) && inRow;
  };

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const shadowed = x >= W * 0.5;
      if (isText(x, y)) {
        const v = shadowed ? 22 : 38;
        buf.data[i] = v;
        buf.data[i + 1] = v;
        buf.data[i + 2] = v;
      } else if (shadowed) {
        // Heavy shadow side
        buf.data[i] = 115;
        buf.data[i + 1] = 110;
        buf.data[i + 2] = 98;
      } else {
        // Lit warm paper side
        buf.data[i] = 222;
        buf.data[i + 1] = 216;
        buf.data[i + 2] = 202;
      }
      buf.data[i + 3] = 255;
    }
  }

  return { buf, isText };
}

function measureRegions(
  buf: PixelBuffer,
  isText: (x: number, y: number) => boolean
) {
  let litPaperSum = 0;
  let litPaperCount = 0;
  let shadowPaperSum = 0;
  let shadowPaperCount = 0;
  let textSum = 0;
  let textCount = 0;

  for (let y = 16; y < buf.height - 16; y++) {
    for (let x = 16; x < buf.width - 16; x++) {
      const i = (y * buf.width + x) * 4;
      const lum = (buf.data[i] + buf.data[i + 1] + buf.data[i + 2]) / 3;
      if (isText(x, y)) {
        textSum += lum;
        textCount++;
      } else if (x < buf.width * 0.42) {
        litPaperSum += lum;
        litPaperCount++;
      } else if (x > buf.width * 0.58) {
        shadowPaperSum += lum;
        shadowPaperCount++;
      }
    }
  }

  return {
    litPaperMean: litPaperSum / litPaperCount,
    shadowPaperMean: shadowPaperSum / shadowPaperCount,
    textMean: textSum / textCount,
  };
}

describe('enhanceDocument print-quality pipeline', () => {
  it('print-clean strips shadows and yields bright white paper with dark readable text', () => {
    const { buf, isText } = createShadowedDocFixture();
    const out = enhanceDocument(buf, {
      ...DEFAULT_ENHANCEMENT_OPTIONS,
      filter: 'print-clean',
    });

    const stats = measureRegions(out, isText);
    expect(stats.litPaperMean).toBeGreaterThan(238);
    expect(stats.shadowPaperMean).toBeGreaterThan(235);
    expect(stats.textMean).toBeLessThan(70);
  });

  it('crisp-bw removes shadows before adaptive thresholding so shadowed half stays clean white', () => {
    const { buf, isText } = createShadowedDocFixture();
    const out = enhanceDocument(buf, {
      ...DEFAULT_ENHANCEMENT_OPTIONS,
      filter: 'crisp-bw',
    });

    const stats = measureRegions(out, isText);
    expect(stats.litPaperMean).toBeGreaterThan(245);
    expect(stats.shadowPaperMean).toBeGreaterThan(242);
    expect(stats.textMean).toBeLessThan(55);
  });

  it('grayscale-print normalizes uneven lighting into clean grayscale print tones', () => {
    const { buf, isText } = createShadowedDocFixture();
    const out = enhanceDocument(buf, {
      ...DEFAULT_ENHANCEMENT_OPTIONS,
      filter: 'grayscale-print',
    });

    const stats = measureRegions(out, isText);
    expect(stats.litPaperMean).toBeGreaterThan(238);
    expect(stats.shadowPaperMean).toBeGreaterThan(235);
    expect(stats.textMean).toBeLessThan(75);
  });

  it('keeps large solid dark areas dark instead of treating them as shadow', () => {
    const W = 400;
    const H = 560;
    const buf = createPixelBuffer(W, H);
    const block = (x: number, y: number) => x > 200 && x < 380 && y > 300 && y < 460;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        // Lighting falls off toward the left edge
        const light = 0.6 + 0.4 * Math.min(1, x / 300);
        const v = block(x, y) ? 38 : 232;
        buf.data[i] = v * light;
        buf.data[i + 1] = v * light;
        buf.data[i + 2] = (v - 8) * light;
        buf.data[i + 3] = 255;
      }
    }

    const meanLum = (out: PixelBuffer, pred: (x: number, y: number) => boolean) => {
      let sum = 0;
      let n = 0;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          if (!pred(x, y)) continue;
          const i = (y * W + x) * 4;
          sum += (out.data[i] + out.data[i + 1] + out.data[i + 2]) / 3;
          n++;
        }
      }
      return sum / n;
    };
    const blockInterior = (x: number, y: number) => x > 230 && x < 350 && y > 330 && y < 430;
    const shadedPaper = (x: number, y: number) => x > 10 && x < 60 && y > 40 && y < 520;

    for (const filter of ['print-clean', 'grayscale-print', 'crisp-bw'] as const) {
      const out = enhanceDocument(buf, { ...DEFAULT_ENHANCEMENT_OPTIONS, filter });
      expect(meanLum(out, blockInterior)).toBeLessThan(40);
      expect(meanLum(out, shadedPaper)).toBeGreaterThan(240);
    }
  });
});
