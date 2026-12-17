import { describe, expect, it } from 'vitest';
import { detectDocumentQuad } from '../detectDocument';
import { cornerErrors, project, renderScene } from './sceneFixtures';
import type { Quad } from '../types';

const W = 600;
const H = 800;
const f = 1.05 * H;

function detectScene(quad: Quad, opts: Partial<Parameters<typeof renderScene>[0]>) {
  const buf = renderScene({
    W,
    H,
    quad,
    docW: 410,
    docH: 580,
    bg: () => [50, 44, 40],
    noise: 4,
    ...opts,
  });
  const res = detectDocumentQuad(buf);
  return { res, errors: cornerErrors(res.quad, quad) };
}

describe('detectDocumentQuad corner accuracy', () => {
  it('places corners within a pixel on a tilted page', () => {
    const quad = project(410, 580, f, 0.3, -0.12, 0.05, 1.3 * f, W / 2, H / 2);
    const { res, errors } = detectScene(quad, {});
    expect(res.detected).toBe(true);
    expect(Math.max(...errors)).toBeLessThan(1);
  });

  it('snaps to the paper edge, not a printed border just inside it', () => {
    const quad = project(410, 580, f, 0.18, -0.12, -0.04, 1.3 * f, W / 2, H / 2);
    const { res, errors } = detectScene(quad, { innerFrame: true });
    expect(res.detected).toBe(true);
    expect(Math.max(...errors)).toBeLessThan(1);
  });

  it('finds a white page on a light desk instead of the text block', () => {
    const quad = project(410, 580, f, 0.15, -0.1, 0.03, 1.3 * f, W / 2, H / 2);
    const { res, errors } = detectScene(quad, { bg: () => [214, 212, 208] });
    expect(res.detected).toBe(true);
    expect(Math.max(...errors)).toBeLessThan(1.5);
  });

  it('recovers the true corner of a page with a folded corner', () => {
    const quad = project(410, 580, f, 0.15, -0.05, 0.08, 1.25 * f, W / 2, H / 2);
    const { res, errors } = detectScene(quad, { foldCorner: 0.08 });
    expect(res.detected).toBe(true);
    expect(Math.max(...errors)).toBeLessThan(1.5);
  });

  it('does not report a page on a plain textured surface', () => {
    const off = [
      { x: -9000, y: -9000 },
      { x: -8990, y: -9000 },
      { x: -8990, y: -8990 },
      { x: -9000, y: -8990 },
    ] as Quad;
    const buf = renderScene({
      W,
      H,
      quad: off,
      docW: 10,
      docH: 10,
      noise: 4,
      supersample: 1,
      bg: (x, y) => {
        const s = Math.sin(y * 0.18 + Math.sin(x * 0.008) * 3) * 10;
        return [96 + s, 70 + s, 50 + s];
      },
    });
    expect(detectDocumentQuad(buf).detected).toBe(false);
  });
});
