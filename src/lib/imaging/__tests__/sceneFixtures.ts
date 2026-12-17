/** Synthetic camera-photo fixtures with exact ground-truth page corners. */
import { createPixelBuffer } from '../canvasUtils';
import { applyHomography, solveHomography } from '../perspective';
import type { PixelBuffer, Point, Quad } from '../types';

export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function gauss(r: () => number) {
  const u = Math.max(1e-9, r());
  const v = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export interface SceneOpts {
  W: number;
  H: number;
  quad: Quad;
  docW: number;
  docH: number;
  bg: (x: number, y: number) => [number, number, number];
  paper?: [number, number, number];
  noise?: number;
  header?: boolean;
  shadow?: (x: number, y: number) => number; // multiplier
  foldCorner?: number; // fraction of doc width folded at TR
  seed?: number;
  innerFrame?: boolean;
  blur?: number;
  pen?: boolean;
  supersample?: number;
}

/** Renders a pinhole-ish projected document with anti-aliased edges (4x4 supersampling). */
export function renderScene(o: SceneOpts): PixelBuffer {
  const buf = createPixelBuffer(o.W, o.H);
  const docQuad: Quad = [
    { x: 0, y: 0 },
    { x: o.docW, y: 0 },
    { x: o.docW, y: o.docH },
    { x: 0, y: o.docH },
  ];
  const img2doc = solveHomography(o.quad, docQuad);
  const paper = o.paper ?? [238, 234, 226];
  const r = rng(o.seed ?? 7);
  const fold = (o.foldCorner ?? 0) * o.docW;

  const docColor = (u: number, v: number): [number, number, number] | null => {
    if (u < 0 || v < 0 || u > o.docW || v > o.docH) return null;
    if (fold > 0 && o.docW - u + v < fold) return null; // folded-away TR triangle
    const mu = u / o.docW;
    const mv = v / o.docH;
    if (o.innerFrame) {
      const du = Math.min(u, o.docW - u);
      const dv = Math.min(v, o.docH - v);
      const dd = Math.min(du, dv);
      if (dd > 14 && dd < 18) return [30, 30, 30];
    }
    if (o.header && mv > 0.05 && mv < 0.13 && mu > 0.07 && mu < 0.93) return [22, 28, 44];
    if (mu > 0.09 && mu < 0.91 && mv > 0.18 && mv < 0.92) {
      const line = (mv * 60) % 1;
      const word = (mu * 23 + Math.floor(mv * 60) * 0.37) % 1;
      if (line < 0.32 && word < 0.78) return [40, 40, 46];
    }
    return paper;
  };

  const SS = o.supersample ?? 3;
  for (let y = 0; y < o.H; y++) {
    for (let x = 0; x < o.W; x++) {
      let R = 0, G = 0, B = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS;
          const py = y + (sy + 0.5) / SS;
          const d = applyHomography(img2doc, px, py);
          let c = docColor(d.x, d.y) ?? o.bg(px, py);
          if (o.pen && Math.abs((py - o.H * 0.78) - (px - o.W * 0.3) * 0.35) < 9 && px > o.W * 0.25 && px < o.W * 0.55) c = [20, 30, 120];
          R += c[0]; G += c[1]; B += c[2];
        }
      }
      const n = SS * SS;
      const m = o.shadow ? o.shadow(x, y) : 1;
      const i = (y * o.W + x) * 4;
      const nz = o.noise ? gauss(r) * o.noise : 0;
      buf.data[i] = (R / n) * m + nz;
      buf.data[i + 1] = (G / n) * m + nz;
      buf.data[i + 2] = (B / n) * m + nz;
      buf.data[i + 3] = 255;
    }
  }
  if (o.blur) gaussianBlurRGB(buf, o.blur);
  return buf;
}

function gaussianBlurRGB(buf: PixelBuffer, sigma: number) {
  const r = Math.ceil(sigma * 3);
  const k: number[] = [];
  let s = 0;
  for (let i = -r; i <= r; i++) { const v = Math.exp(-(i * i) / (2 * sigma * sigma)); k.push(v); s += v; }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  const { width: W, height: H, data } = buf;
  const tmp = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) {
    let a = 0; for (let i = -r; i <= r; i++) { const xx = Math.min(W - 1, Math.max(0, x + i)); a += data[(y * W + xx) * 4 + c] * k[i + r]; }
    tmp[(y * W + x) * 3 + c] = a;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) {
    let a = 0; for (let i = -r; i <= r; i++) { const yy = Math.min(H - 1, Math.max(0, y + i)); a += tmp[(yy * W + x) * 3 + c] * k[i + r]; }
    data[(y * W + x) * 4 + c] = a;
  }
}

/** Ground-truth quad pixel coords use continuous coordinates; detector works in pixel-center coords (x+0.5). */
export function cornerErrors(found: Quad, gt: Quad): number[] {
  return found.map((p, i) => Math.hypot(p.x + 0.5 - gt[i].x, p.y + 0.5 - gt[i].y));
}

export function project(
  rectW: number,
  rectH: number,
  f: number,
  rx: number,
  ry: number,
  rz: number,
  dist: number,
  cx: number,
  cy: number
): Quad {
  const pts: [number, number][] = [
    [-rectW / 2, -rectH / 2],
    [rectW / 2, -rectH / 2],
    [rectW / 2, rectH / 2],
    [-rectW / 2, rectH / 2],
  ];
  const [sx, cxr] = [Math.sin(rx), Math.cos(rx)];
  const [sy, cyr] = [Math.sin(ry), Math.cos(ry)];
  const [sz, czr] = [Math.sin(rz), Math.cos(rz)];
  return pts.map(([X, Y]) => {
    // rotate z
    let x = X * czr - Y * sz;
    let y = X * sz + Y * czr;
    let z = 0;
    // rotate x
    const y2 = y * cxr - z * sx;
    const z2 = y * sx + z * cxr;
    y = y2; z = z2;
    // rotate y
    const x3 = x * cyr + z * sy;
    const z3 = -x * sy + z * cyr;
    x = x3; z = z3 + dist;
    return { x: cx + (f * x) / z, y: cy + (f * y) / z } as Point;
  }) as Quad;
}
