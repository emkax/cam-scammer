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

export interface AspectEstimate {
  /** Estimated real-world width / height of the photographed rectangle */
  ratio: number;
  /** Recovered focal length in pixels, or null when the view was too flat to tell */
  focalPx: number | null;
}

/**
 * Recovers the true width/height ratio of a rectangle from its perspective image
 * (Zhang & He, "Whiteboard scanning and image enhancement", 2007). Assumes square
 * pixels and a principal point at the image centre, which holds for phone and
 * webcam photos. When the focal length cannot be recovered (nearly flat views or
 * tilt around a single axis) a typical phone-camera focal length is assumed.
 */
export function estimateAspectRatio(
  quad: Quad,
  imageWidth: number,
  imageHeight: number
): AspectEstimate {
  const [tl, tr, br, bl] = quad;
  const u0 = (imageWidth - 1) * 0.5;
  const v0 = (imageHeight - 1) * 0.5;
  const L = Math.max(imageWidth, imageHeight);
  // Normalise coordinates by L for numerical stability
  const m1 = [(tl.x - u0) / L, (tl.y - v0) / L, 1];
  const m2 = [(tr.x - u0) / L, (tr.y - v0) / L, 1];
  const m3 = [(bl.x - u0) / L, (bl.y - v0) / L, 1];
  const m4 = [(br.x - u0) / L, (br.y - v0) / L, 1];

  const cross = (a: number[], b: number[]) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  const m14 = cross(m1, m4);
  const d2 = dot(cross(m2, m4), m3);
  const d3 = dot(cross(m3, m4), m2);

  const sideFallback = () => {
    const w = (dist(tl, tr) + dist(bl, br)) * 0.5;
    const h = (dist(tl, bl) + dist(tr, br)) * 0.5;
    return { ratio: w / Math.max(1e-6, h), focalPx: null };
  };
  if (Math.abs(d2) < 1e-12 || Math.abs(d3) < 1e-12) return sideFallback();

  const k2 = dot(m14, m3) / d2;
  const k3 = dot(m14, m2) / d3;
  const n2 = [k2 * m2[0] - m1[0], k2 * m2[1] - m1[1], k2 * m2[2] - m1[2]];
  const n3 = [k3 * m3[0] - m1[0], k3 * m3[1] - m1[1], k3 * m3[2] - m1[2]];

  // Focal length is only observable when both vanishing points are finite
  let f: number | null = null;
  const zz = n2[2] * n3[2];
  const n2xy = Math.hypot(n2[0], n2[1]);
  const n3xy = Math.hypot(n3[0], n3[1]);
  const persp2 = Math.abs(n2[2]) / Math.max(1e-9, n2xy);
  const persp3 = Math.abs(n3[2]) / Math.max(1e-9, n3xy);
  if (persp2 > 0.06 && persp3 > 0.06 && Math.abs(zz) > 1e-12) {
    const f2 = -(n2[0] * n3[0] + n2[1] * n3[1]) / zz;
    if (f2 > 0) {
      const fc = Math.sqrt(f2);
      // Plausible camera range: ~110 degree to ~20 degree field of view
      if (fc > 0.35 && fc < 3) f = fc;
    }
  }
  // Typical phone main camera / webcam: ~0.8x the long image side
  const fUse = f ?? 0.82;
  const num = (n2[0] * n2[0] + n2[1] * n2[1]) / (fUse * fUse) + n2[2] * n2[2];
  const den = (n3[0] * n3[0] + n3[1] * n3[1]) / (fUse * fUse) + n3[2] * n3[2];
  if (!(num > 0) || !(den > 0)) return sideFallback();
  const ratio = Math.sqrt(num / den);
  if (!Number.isFinite(ratio) || ratio <= 0) return sideFallback();
  // Guard against images whose optical centre is far from the frame centre (e.g. pre-cropped photos)
  const side = sideFallback().ratio;
  if (Math.abs(Math.log(ratio / side)) > Math.log(1.6)) return sideFallback();
  return { ratio, focalPx: f === null ? null : f * L };
}

/** Standard sheet shapes (width / height, portrait) used to tidy up auto estimates. */
const STANDARD_SHEET_RATIOS = [
  PAPER_DIMENSIONS_MM.a4.widthMm / PAPER_DIMENSIONS_MM.a4.heightMm, // A-series (A3/A4/A5)
  PAPER_DIMENSIONS_MM.letter.widthMm / PAPER_DIMENSIONS_MM.letter.heightMm,
  PAPER_DIMENSIONS_MM.legal.widthMm / PAPER_DIMENSIONS_MM.legal.heightMm,
];

/** Snaps an estimated ratio onto a standard paper shape when it is within `tolerance`. */
export function snapToStandardRatio(ratio: number, tolerance = 0.02): number {
  let best = ratio;
  let bestErr = tolerance;
  for (const r of STANDARD_SHEET_RATIOS) {
    for (const cand of [r, 1 / r]) {
      const err = Math.abs(ratio / cand - 1);
      if (err < bestErr) {
        bestErr = err;
        best = cand;
      }
    }
  }
  return best;
}

export function computeTargetSize(
  quad: Quad,
  aspect: CropAspect = 'auto',
  maxDimension = 2480,
  imageSize?: { width: number; height: number }
): { width: number; height: number } {
  const [tl, tr, br, bl] = quad;
  const topW = dist(tl, tr);
  const bottomW = dist(bl, br);
  const leftH = dist(tl, bl);
  const rightH = dist(tr, br);

  const avgW = Math.max(16, (topW + bottomW) * 0.5);
  const avgH = Math.max(16, (leftH + rightH) * 0.5);

  // True shape of the sheet, corrected for perspective foreshortening when possible
  const trueRatio = imageSize
    ? estimateAspectRatio(quad, imageSize.width, imageSize.height).ratio
    : avgW / avgH;

  let outW: number;
  let outH: number;

  if (aspect === 'auto') {
    if (imageSize) {
      const ratio = snapToStandardRatio(trueRatio);
      // Keep at least as many pixels as the largest observed side
      outH = Math.max(Math.max(leftH, rightH), Math.max(topW, bottomW) / ratio);
      outW = outH * ratio;
      outW = Math.round(outW);
      outH = Math.round(outH);
    } else {
      outW = Math.round(Math.max(topW, bottomW));
      outH = Math.round(Math.max(leftH, rightH));
    }
  } else {
    const dim = PAPER_DIMENSIONS_MM[aspect];
    const paperPortraitRatio = dim.widthMm / dim.heightMm;
    const isQuadLandscape = trueRatio > 1.05;
    const ratio = isQuadLandscape ? 1 / paperPortraitRatio : paperPortraitRatio;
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
 *
 * The quad corners are treated as the outer edges of the sheet, so they map to
 * the outer edges of the output rather than to the centres of its corner pixels.
 * When the output is noticeably smaller than the source region, each output
 * pixel averages a k x k grid of samples so fine print does not alias.
 */
export function warpPerspective(
  src: PixelBuffer,
  quad: Quad,
  options?: { aspect?: CropAspect; maxDimension?: number }
): PixelBuffer {
  const ordered = orderQuad(quad);
  const aspect = options?.aspect ?? 'auto';
  const maxDimension = options?.maxDimension ?? 2480;
  const { width: dstW, height: dstH } = computeTargetSize(ordered, aspect, maxDimension, {
    width: src.width,
    height: src.height,
  });

  const dstQuad: Quad = [
    { x: -0.5, y: -0.5 },
    { x: dstW - 0.5, y: -0.5 },
    { x: dstW - 0.5, y: dstH - 0.5 },
    { x: -0.5, y: dstH - 0.5 },
  ];

  // Inverse homography: destination pixel -> source pixel
  const H = solveHomography(dstQuad, ordered);
  const dst = createPixelBuffer(dstW, dstH);

  const [tl, tr, br, bl] = ordered;
  const shrink = Math.max(
    Math.max(dist(tl, tr), dist(bl, br)) / dstW,
    Math.max(dist(tl, bl), dist(tr, br)) / dstH
  );
  const ss = shrink >= 1.35 ? Math.min(3, Math.ceil(shrink)) : 1;

  const srcData = src.data;
  const dstData = dst.data;
  const srcW = src.width;
  const srcH = src.height;
  const maxX = srcW - 1;
  const maxY = srcH - 1;

  const h0 = H[0], h1 = H[1], h2 = H[2];
  const h3 = H[3], h4 = H[4], h5 = H[5];
  const h6 = H[6], h7 = H[7], h8 = H[8];

  const acc = new Float64Array(3);
  const sampleInto = (sx: number, sy: number) => {
    if (sx < -0.5 || sx > maxX + 0.5 || sy < -0.5 || sy > maxY + 0.5) {
      acc[0] += 255;
      acc[1] += 255;
      acc[2] += 255;
      return;
    }
    const cx = sx < 0 ? 0 : sx > maxX ? maxX : sx;
    const cy = sy < 0 ? 0 : sy > maxY ? maxY : sy;
    const x0 = Math.floor(cx);
    const y0 = Math.floor(cy);
    const x1 = x0 < maxX ? x0 + 1 : maxX;
    const y1 = y0 < maxY ? y0 + 1 : maxY;
    const fx = cx - x0;
    const fy = cy - y0;
    const w00 = (1 - fx) * (1 - fy);
    const w10 = fx * (1 - fy);
    const w01 = (1 - fx) * fy;
    const w11 = fx * fy;
    const i00 = (y0 * srcW + x0) * 4;
    const i10 = (y0 * srcW + x1) * 4;
    const i01 = (y1 * srcW + x0) * 4;
    const i11 = (y1 * srcW + x1) * 4;
    acc[0] += srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11;
    acc[1] +=
      srcData[i00 + 1] * w00 + srcData[i10 + 1] * w10 + srcData[i01 + 1] * w01 + srcData[i11 + 1] * w11;
    acc[2] +=
      srcData[i00 + 2] * w00 + srcData[i10 + 2] * w10 + srcData[i01 + 2] * w01 + srcData[i11 + 2] * w11;
  };

  const invN = 1 / (ss * ss);
  for (let v = 0; v < dstH; v++) {
    for (let u = 0; u < dstW; u++) {
      acc[0] = 0;
      acc[1] = 0;
      acc[2] = 0;
      for (let j = 0; j < ss; j++) {
        const vv = ss === 1 ? v : v - 0.5 + (j + 0.5) / ss;
        for (let i = 0; i < ss; i++) {
          const uu = ss === 1 ? u : u - 0.5 + (i + 0.5) / ss;
          const den = h6 * uu + h7 * vv + h8;
          const invW = Math.abs(den) < 1e-12 ? 1 : 1 / den;
          sampleInto((h0 * uu + h1 * vv + h2) * invW, (h3 * uu + h4 * vv + h5) * invW);
        }
      }
      const di = (v * dstW + u) * 4;
      dstData[di] = acc[0] * invN;
      dstData[di + 1] = acc[1] * invN;
      dstData[di + 2] = acc[2] * invN;
      dstData[di + 3] = 255;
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
