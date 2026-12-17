import { describe, expect, it } from 'vitest';
import { createPixelBuffer } from '../canvasUtils';
import { detectDocumentQuad } from '../detectDocument';
import type { Point, Quad } from '../types';

function pointInQuad(p: Point, quad: Quad): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    const s = cross >= 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return false;
  }
  return true;
}

describe('detectDocumentQuad', () => {
  it('detects corners of a tilted white document with interior text on a dark surface', () => {
    const W = 400;
    const H = 500;
    const buf = createPixelBuffer(W, H);

    const gtQuad: Quad = [
      { x: 68, y: 58 },
      { x: 325, y: 46 },
      { x: 348, y: 432 },
      { x: 52, y: 445 },
    ];

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        if (pointInQuad({ x, y }, gtQuad)) {
          // Simulated dark text bars inside the paper
          const inTextBand =
            x > 95 &&
            x < 305 &&
            y > 95 &&
            y < 395 &&
            y % 26 < 7;
          const v = inTextBand ? 38 : 236;
          buf.data[i] = v;
          buf.data[i + 1] = v - 2;
          buf.data[i + 2] = v - 6;
        } else {
          // Dark wooden desk
          buf.data[i] = 42;
          buf.data[i + 1] = 32;
          buf.data[i + 2] = 26;
        }
        buf.data[i + 3] = 255;
      }
    }

    const res = detectDocumentQuad(buf);
    expect(res.detected).toBe(true);
    expect(res.confidence).toBeGreaterThan(0.34);

    for (let k = 0; k < 4; k++) {
      const err = Math.hypot(res.quad[k].x - gtQuad[k].x, res.quad[k].y - gtQuad[k].y);
      expect(err).toBeLessThan(25);
    }
  });

  it('falls back gracefully on a uniform blank frame', () => {
    const buf = createPixelBuffer(300, 400);
    buf.data.fill(128);
    const res = detectDocumentQuad(buf);
    expect(res.detected).toBe(false);
    expect(res.quad).toHaveLength(4);
    expect(res.quad[0].x).toBeGreaterThan(0);
    expect(res.quad[2].x).toBeLessThan(300);
  });
});
