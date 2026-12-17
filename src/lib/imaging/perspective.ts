import { createPixelBuffer } from './canvasUtils';
import {
  PAPER_DIMENSIONS_MM,
  type CropAspect,
  type PixelBuffer,
  type Point,
  type Quad,
  type RotationAngle,
} from './types';

function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Reliably orders 4 points into [Top-Left, Top-Right, Bottom-Right, Bottom-Left].
 * Uses sum/difference heuristics first and falls back to centroid-angle ordering
 * if extreme rotations cause duplicate corner assignments.
 */
export function orderQuad(points: readonly Point[]): Quad {
  if (points.length !== 4) {
    throw new Error(`orderQuad requires 4 points, received ${points.length}`);
  }

  const pts = points.map((p) => ({ x: p.x, y: p.y }));

  let minSumIdx = 0;
  let maxSumIdx = 0;
  let minDiffIdx = 0;
  let maxDiffIdx = 0;

  for (let i = 1; i < 4; i++) {
    const sum = pts[i].x + pts[i].y;
    const diff = pts[i].y - pts[i].x;

    if (sum < pts[minSumIdx].x + pts[minSumIdx].y) minSumIdx = i;
    if (sum > pts[maxSumIdx].x + pts[maxSumIdx].y) maxSumIdx = i;
    if (diff < pts[minDiffIdx].y - pts[minDiffIdx].x) minDiffIdx = i;
    if (diff > pts[maxDiffIdx].y - pts[maxDiffIdx].x) maxDiffIdx = i;
  }

  const indices = new Set([minSumIdx, minDiffIdx, maxSumIdx, maxDiffIdx]);
  if (indices.size === 4) {
    return [pts[minSumIdx], pts[minDiffIdx], pts[maxSumIdx], pts[maxDiffIdx]];
  }

  // Fallback: sort clockwise around centroid starting at top-left-most point
  const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) / 4;
  const cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) / 4;

  const sorted = [...pts].sort(
    (a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx)
  );

  // Rotate cyclic order so index 0 has smallest (x + y)
  let start = 0;
  for (let i = 1; i < 4; i++) {
    if (sorted[i].x + sorted[i].y < sorted[start].x + sorted[start].y) {
      start = i;
    }
  }

  return [
    sorted[start],
    sorted[(start + 1) % 4],
    sorted[(start + 2) % 4],
    sorted[(start + 3) % 4],
  ];
}

export function quadArea(quad: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < 4; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

export function isConvexQuad(quad: readonly Point[]): boolean {
  if (quad.length !== 4) return false;
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    const c = quad[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-6) return false;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) {
      sign = s;
    } else if (sign !== s) {
      return false;
    }
  }
  return quadArea(quad) > 1;
}

/**
 * Solves for the 3x3 planar homography matrix H mapping srcQuad -> dstQuad
 * using an 8x8 linear system and Gaussian elimination with partial pivoting.
 * Returns a 9-element Float64Array [h0..h7, 1].
 */
export function solveHomography(srcQuad: Quad, dstQuad: Quad): Float64Array {
  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const { x, y } = srcQuad[i];
    const { x: u, y: v } = dstQuad[i];

    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);

    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  const n = 8;
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(A[col][col]);
    for (let row = col + 1; row < n; row++) {
      const val = Math.abs(A[row][col]);
      if (val > maxAbs) {
        maxAbs = val;
        pivotRow = row;
      }
    }

    if (maxAbs < 1e-12) {
      throw new Error('Degenerate quadrilateral: cannot solve homography');
    }

    if (pivotRow !== col) {
      [A[col], A[pivotRow]] = [A[pivotRow], A[col]];
      [b[col], b[pivotRow]] = [b[pivotRow], b[col]];
    }

    const pivot = A[col][col];
    for (let row = col + 1; row < n; row++) {
      const factor = A[row][col] / pivot;
      if (factor === 0) continue;
      for (let k = col; k < n; k++) {
        A[row][k] -= factor * A[col][k];
      }
      b[row] -= factor * b[col];
    }
  }

  const h = new Float64Array(9);
  h[8] = 1;
  for (let row = n - 1; row >= 0; row--) {
    let sum = b[row];
    for (let k = row + 1; k < n; k++) {
      sum -= A[row][k] * h[k];
    }
    h[row] = sum / A[row][row];
  }

  return h;
}

export function applyHomography(
  H: Float64Array,
  x: number,
  y: number
): Point {
  const w = H[6] * x + H[7] * y + H[8];
  const invW = Math.abs(w) < 1e-12 ? 1 : 1 / w;
  return {
    x: (H[0] * x + H[1] * y + H[2]) * invW,
    y: (H[3] * x + H[4] * y + H[5]) * invW,
  };
}

export function computeTargetSize(
  quad: Quad,
  aspect: CropAspect = 'auto',
  maxDimension = 2480
): { width: number; height: number } {
  const [tl, tr, br, bl] = quad;
  const topW = dist(tl, tr);
  const bottomW = dist(bl, br);
  const leftH = dist(tl, bl);
  const rightH = dist(tr, br);

  const avgW = Math.max(16, (topW + bottomW) * 0.5);
  const avgH = Math.max(16, (leftH + rightH) * 0.5);

  let ratio = avgW / avgH;

  if (aspect !== 'auto') {
    const dim = PAPER_DIMENSIONS_MM[aspect];
    const paperPortraitRatio = dim.widthMm / dim.heightMm;
    const isQuadLandscape = avgW > avgH * 1.05;
    ratio = isQuadLandscape ? 1 / paperPortraitRatio : paperPortraitRatio;
  }

  let outW: number;
  let outH: number;

  if (aspect === 'auto') {
    outW = Math.round(Math.max(topW, bottomW));
    outH = Math.round(Math.max(leftH, rightH));
  } else {
    const baseArea = avgW * avgH;
    outH = Math.round(Math.sqrt(baseArea / ratio));
    outW = Math.round(outH * ratio);
  }

  outW = Math.max(32, outW);
  outH = Math.max(32, outH);

  const longest = Math.max(outW, outH);
  if (maxDimension > 0 && longest > maxDimension) {
    const s = maxDimension / longest;
    outW = Math.max(32, Math.round(outW * s));
    outH = Math.max(32, Math.round(outH * s));
  }

  return { width: outW, height: outH };
}

/**
 * Warps the region inside `quad` into a straight rectangular PixelBuffer
 * using inverse homography (dst -> src) and bilinear interpolation.
 */
export function warpPerspective(
  src: PixelBuffer,
  quad: Quad,
  options?: { aspect?: CropAspect; maxDimension?: number }
): PixelBuffer {
  const ordered = orderQuad(quad);
  const aspect = options?.aspect ?? 'auto';
  const maxDimension = options?.maxDimension ?? 2480;
  const { width: dstW, height: dstH } = computeTargetSize(
    ordered,
    aspect,
    maxDimension
  );

  const dstQuad: Quad = [
    { x: 0, y: 0 },
    { x: dstW - 1, y: 0 },
    { x: dstW - 1, y: dstH - 1 },
    { x: 0, y: dstH - 1 },
  ];

  // Inverse homography: destination pixel -> source pixel
  const H = solveHomography(dstQuad, ordered);
  const dst = createPixelBuffer(dstW, dstH);

  const srcData = src.data;
  const dstData = dst.data;
  const srcW = src.width;
  const srcH = src.height;
  const maxX = srcW - 1;
  const maxY = srcH - 1;

  const h0 = H[0], h1 = H[1], h2 = H[2];
  const h3 = H[3], h4 = H[4], h5 = H[5];
  const h6 = H[6], h7 = H[7], h8 = H[8];

  for (let v = 0; v < dstH; v++) {
    let numX = h1 * v + h2;
    let numY = h4 * v + h5;
    let den = h7 * v + h8;

    for (let u = 0; u < dstW; u++) {
      const invW = Math.abs(den) < 1e-12 ? 1 : 1 / den;
      const sx = numX * invW;
      const sy = numY * invW;
      const di = (v * dstW + u) * 4;

      if (sx < -0.5 || sx > maxX + 0.5 || sy < -0.5 || sy > maxY + 0.5) {
        dstData[di] = 255;
        dstData[di + 1] = 255;
        dstData[di + 2] = 255;
        dstData[di + 3] = 255;
      } else {
        const cx = sx < 0 ? 0 : sx > maxX ? maxX : sx;
        const cy = sy < 0 ? 0 : sy > maxY ? maxY : sy;

        const x0 = Math.floor(cx);
        const y0 = Math.floor(cy);
        const x1 = x0 < maxX ? x0 + 1 : maxX;
        const y1 = y0 < maxY ? y0 + 1 : maxY;

        const fx = cx - x0;
        const fy = cy - y0;
        const invFx = 1 - fx;
        const invFy = 1 - fy;

        const w00 = invFx * invFy;
        const w10 = fx * invFy;
        const w01 = invFx * fy;
        const w11 = fx * fy;

        const i00 = (y0 * srcW + x0) * 4;
        const i10 = (y0 * srcW + x1) * 4;
        const i01 = (y1 * srcW + x0) * 4;
        const i11 = (y1 * srcW + x1) * 4;

        dstData[di] =
          srcData[i00] * w00 +
          srcData[i10] * w10 +
          srcData[i01] * w01 +
          srcData[i11] * w11;
        dstData[di + 1] =
          srcData[i00 + 1] * w00 +
          srcData[i10 + 1] * w10 +
          srcData[i01 + 1] * w01 +
          srcData[i11 + 1] * w11;
        dstData[di + 2] =
          srcData[i00 + 2] * w00 +
          srcData[i10 + 2] * w10 +
          srcData[i01 + 2] * w01 +
          srcData[i11 + 2] * w11;
        dstData[di + 3] = 255;
      }

      numX += h0;
      numY += h3;
      den += h6;
    }
  }

  return dst;
}

export function rotateBuffer90(
  src: PixelBuffer,
  degrees: RotationAngle
): PixelBuffer {
  const norm = (((degrees % 360) + 360) % 360) as RotationAngle;
  if (norm === 0) {
    return {
      width: src.width,
      height: src.height,
      data: new Uint8ClampedArray(src.data),
    };
  }

  const sw = src.width;
  const sh = src.height;
  const dw = norm === 180 ? sw : sh;
  const dh = norm === 180 ? sh : sw;
  const dst = createPixelBuffer(dw, dh);
  const s = src.data;
  const d = dst.data;

  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      let nx: number;
      let ny: number;
      if (norm === 90) {
        nx = sh - 1 - y;
        ny = x;
      } else if (norm === 180) {
        nx = sw - 1 - x;
        ny = sh - 1 - y;
      } else {
        // 270
        nx = y;
        ny = sw - 1 - x;
      }

      const si = (y * sw + x) * 4;
      const di = (ny * dw + nx) * 4;
      d[di] = s[si];
      d[di + 1] = s[si + 1];
      d[di + 2] = s[si + 2];
      d[di + 3] = s[si + 3];
    }
  }

  return dst;
}

/**
 * Fine deskew rotation around image center with crisp white background fill.
 */
export function deskewBuffer(
  src: PixelBuffer,
  angleDegrees: number
): PixelBuffer {
  if (Math.abs(angleDegrees) < 0.05) {
    return {
      width: src.width,
      height: src.height,
      data: new Uint8ClampedArray(src.data),
    };
  }

  const w = src.width;
  const h = src.height;
  const dst = createPixelBuffer(w, h);
  const rad = (-angleDegrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = (w - 1) * 0.5;
  const cy = (h - 1) * 0.5;

  const s = src.data;
  const d = dst.data;
  const maxX = w - 1;
  const maxY = h - 1;

  for (let y = 0; y < h; y++) {
    const dy = y - cy;
    for (let x = 0; x < w; x++) {
      const dx = x - cx;
      const sx = cos * dx - sin * dy + cx;
      const sy = sin * dx + cos * dy + cy;
      const di = (y * w + x) * 4;

      if (sx < 0 || sx > maxX || sy < 0 || sy > maxY) {
        d[di] = 255;
        d[di + 1] = 255;
        d[di + 2] = 255;
        d[di + 3] = 255;
        continue;
      }

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = x0 < maxX ? x0 + 1 : maxX;
      const y1 = y0 < maxY ? y0 + 1 : maxY;
      const fx = sx - x0;
      const fy = sy - y0;
      const invFx = 1 - fx;
      const invFy = 1 - fy;

      const w00 = invFx * invFy;
      const w10 = fx * invFy;
      const w01 = invFx * fy;
      const w11 = fx * fy;

      const i00 = (y0 * w + x0) * 4;
      const i10 = (y0 * w + x1) * 4;
      const i01 = (y1 * w + x0) * 4;
      const i11 = (y1 * w + x1) * 4;

      d[di] = s[i00] * w00 + s[i10] * w10 + s[i01] * w01 + s[i11] * w11;
      d[di + 1] = s[i00 + 1] * w00 + s[i10 + 1] * w10 + s[i01 + 1] * w01 + s[i11 + 1] * w11;
      d[di + 2] = s[i00 + 2] * w00 + s[i10 + 2] * w10 + s[i01 + 2] * w01 + s[i11 + 2] * w11;
      d[di + 3] = 255;
    }
  }

  return dst;
}
