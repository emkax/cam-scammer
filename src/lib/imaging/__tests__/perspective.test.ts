import { describe, expect, it } from 'vitest';
import { createPixelBuffer } from '../canvasUtils';
import {
  applyHomography,
  isConvexQuad,
  orderQuad,
  quadArea,
  rotateBuffer90,
  solveHomography,
  warpPerspective,
} from '../perspective';
import type { Quad } from '../types';

function setPx(
  buf: ReturnType<typeof createPixelBuffer>,
  x: number,
  y: number,
  r: number,
  g: number,
  b: number
) {
  const i = (y * buf.width + x) * 4;
  buf.data[i] = r;
  buf.data[i + 1] = g;
  buf.data[i + 2] = b;
  buf.data[i + 3] = 255;
}

function getPx(buf: ReturnType<typeof createPixelBuffer>, x: number, y: number) {
  const i = (y * buf.width + x) * 4;
  return [buf.data[i], buf.data[i + 1], buf.data[i + 2]];
}

describe('perspective geometry & warp', () => {
  it('orders arbitrary point permutations into [TL, TR, BR, BL]', () => {
    const tl = { x: 20, y: 30 };
    const tr = { x: 210, y: 15 };
    const br = { x: 240, y: 320 };
    const bl = { x: 10, y: 300 };

    const ordered = orderQuad([br, tl, bl, tr]);
    expect(ordered).toEqual([tl, tr, br, bl]);
  });

  it('orders rotated diamond-like quads without duplicate corners', () => {
    const pts = [
      { x: 150, y: 20 },
      { x: 280, y: 140 },
      { x: 140, y: 280 },
      { x: 20, y: 160 },
    ];
    const ordered = orderQuad(pts);
    const unique = new Set(ordered.map((p) => `${p.x},${p.y}`));
    expect(unique.size).toBe(4);
    expect(isConvexQuad(ordered)).toBe(true);
    expect(quadArea(ordered)).toBeGreaterThan(20000);
  });

  it('detects non-convex bowtie quadrilaterals', () => {
    expect(
      isConvexQuad([
        { x: 0, y: 0 },
        { x: 100, y: 100 },
        { x: 100, y: 0 },
        { x: 0, y: 100 },
      ])
    ).toBe(false);
  });

  it('solves exact homography mapping dstQuad corners to srcQuad corners', () => {
    const srcQuad: Quad = [
      { x: 45, y: 30 },
      { x: 270, y: 55 },
      { x: 290, y: 360 },
      { x: 25, y: 340 },
    ];
    const dstQuad: Quad = [
      { x: 0, y: 0 },
      { x: 199, y: 0 },
      { x: 199, y: 299 },
      { x: 0, y: 299 },
    ];

    const H = solveHomography(dstQuad, srcQuad);
    for (let i = 0; i < 4; i++) {
      const mapped = applyHomography(H, dstQuad[i].x, dstQuad[i].y);
      expect(mapped.x).toBeCloseTo(srcQuad[i].x, 4);
      expect(mapped.y).toBeCloseTo(srcQuad[i].y, 4);
    }
  });

  it('warps a tilted quadrilateral with colored corners to an aligned rectangle', () => {
    const W = 240;
    const H = 240;
    const src = createPixelBuffer(W, H);

    // Fill background gray
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        setPx(src, x, y, 30, 30, 30);
      }
    }

    const srcQuad: Quad = [
      { x: 50, y: 40 },
      { x: 190, y: 55 },
      { x: 205, y: 195 },
      { x: 35, y: 185 },
    ];

    // Paint clean rectangular document in dst space onto src via forward homography
    const docW = 140;
    const docH = 140;
    const docQuad: Quad = [
      { x: 0, y: 0 },
      { x: docW - 1, y: 0 },
      { x: docW - 1, y: docH - 1 },
      { x: 0, y: docH - 1 },
    ];
    const Hinv = solveHomography(srcQuad, docQuad);

    for (let y = 30; y < 210; y++) {
      for (let x = 25; x < 215; x++) {
        const dp = applyHomography(Hinv, x, y);
        if (dp.x < 0 || dp.x > docW - 1 || dp.y < 0 || dp.y > docH - 1) continue;
        // Distinct colors in the 4 quadrants: TL=Red, TR=Green, BR=Blue, BL=Yellow
        if (dp.x < docW * 0.5 && dp.y < docH * 0.5) setPx(src, x, y, 220, 20, 20);
        else if (dp.x >= docW * 0.5 && dp.y < docH * 0.5) setPx(src, x, y, 20, 220, 20);
        else if (dp.x >= docW * 0.5 && dp.y >= docH * 0.5) setPx(src, x, y, 20, 20, 220);
        else setPx(src, x, y, 220, 220, 20);
      }
    }

    const warped = warpPerspective(src, srcQuad, { aspect: 'auto', maxDimension: 500 });
    expect(warped.width).toBeGreaterThan(100);
    expect(warped.height).toBeGreaterThan(100);

    const tl = getPx(warped, 6, 6);
    const tr = getPx(warped, warped.width - 7, 6);
    const br = getPx(warped, warped.width - 7, warped.height - 7);
    const bl = getPx(warped, 6, warped.height - 7);

    expect(tl[0]).toBeGreaterThan(180);
    expect(tl[1]).toBeLessThan(60);

    expect(tr[1]).toBeGreaterThan(180);
    expect(tr[0]).toBeLessThan(60);

    expect(br[2]).toBeGreaterThan(180);
    expect(br[0]).toBeLessThan(60);

    expect(bl[0]).toBeGreaterThan(180);
    expect(bl[1]).toBeGreaterThan(180);
    expect(bl[2]).toBeLessThan(60);
  });

  it('rotates buffer cleanly in 90-degree increments', () => {
    const src = createPixelBuffer(3, 2);
    // (0,0)=red, (2,0)=green, (2,1)=blue, (0,1)=white
    setPx(src, 0, 0, 255, 0, 0);
    setPx(src, 2, 0, 0, 255, 0);
    setPx(src, 2, 1, 0, 0, 255);
    setPx(src, 0, 1, 255, 255, 255);

    const r90 = rotateBuffer90(src, 90);
    expect(r90.width).toBe(2);
    expect(r90.height).toBe(3);
    expect(getPx(r90, 1, 0)).toEqual([255, 0, 0]);
    expect(getPx(r90, 1, 2)).toEqual([0, 255, 0]);

    const r360 = rotateBuffer90(rotateBuffer90(r90, 90), 180);
    expect(r360.width).toBe(3);
    expect(r360.height).toBe(2);
    expect(getPx(r360, 0, 0)).toEqual([255, 0, 0]);
    expect(getPx(r360, 2, 1)).toEqual([0, 0, 255]);
  });
});
