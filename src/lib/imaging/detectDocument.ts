import { downscaleBuffer } from './canvasUtils';
import { isConvexQuad, orderQuad, quadArea } from './perspective';
import type { DetectionResult, PixelBuffer, Point, Quad } from './types';

function toGrayscale(buf: PixelBuffer): Uint8Array {
  const n = buf.width * buf.height;
  const gray = new Uint8Array(n);
  const d = buf.data;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    gray[i] = Math.round(0.299 * d[o] + 0.587 * d[o + 1] + 0.114 * d[o + 2]);
  }
  return gray;
}

/** Separable 5-tap Gaussian blur [1, 4, 6, 4, 1] / 16 */
function gaussianBlur5(gray: Uint8Array, w: number, h: number): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - 2);
      const x1 = Math.max(0, x - 1);
      const x3 = Math.min(w - 1, x + 1);
      const x4 = Math.min(w - 1, x + 2);
      tmp[row + x] =
        (gray[row + x0] +
          4 * gray[row + x1] +
          6 * gray[row + x] +
          4 * gray[row + x3] +
          gray[row + x4]) /
        16;
    }
  }

  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - 2) * w;
    const y1 = Math.max(0, y - 1) * w;
    const y2 = y * w;
    const y3 = Math.min(h - 1, y + 1) * w;
    const y4 = Math.min(h - 1, y + 2) * w;
    for (let x = 0; x < w; x++) {
      out[y2 + x] =
        (tmp[y0 + x] +
          4 * tmp[y1 + x] +
          6 * tmp[y2 + x] +
          4 * tmp[y3 + x] +
          tmp[y4 + x]) /
        16;
    }
  }

  return out;
}

function morph1D(
  src: Uint8Array,
  w: number,
  h: number,
  radius: number,
  mode: 'max' | 'min'
): Uint8Array {
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  const deque = new Int32Array(Math.max(w, h));
  const isMax = mode === 'max';

  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let head = 0;
    let tail = 0;
    for (let x = 0; x < w + radius; x++) {
      if (x < w) {
        const val = src[row + x];
        while (
          tail > head &&
          (isMax
            ? src[row + deque[tail - 1]] <= val
            : src[row + deque[tail - 1]] >= val)
        ) {
          tail--;
        }
        deque[tail++] = x;
      }
      const center = x - radius;
      if (center >= 0) {
        while (head < tail && deque[head] < center - radius) {
          head++;
        }
        tmp[row + center] = src[row + deque[head]];
      }
    }
  }

  // Vertical pass
  for (let x = 0; x < w; x++) {
    let head = 0;
    let tail = 0;
    for (let y = 0; y < h + radius; y++) {
      if (y < h) {
        const val = tmp[y * w + x];
        while (
          tail > head &&
          (isMax
            ? tmp[deque[tail - 1] * w + x] <= val
            : tmp[deque[tail - 1] * w + x] >= val)
        ) {
          tail--;
        }
        deque[tail++] = y;
      }
      const center = y - radius;
      if (center >= 0) {
        while (head < tail && deque[head] < center - radius) {
          head++;
        }
        out[center * w + x] = tmp[deque[head] * w + x];
      }
    }
  }

  return out;
}

function morphClose(gray: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  const dilated = morph1D(gray, w, h, radius, 'max');
  return morph1D(dilated, w, h, radius, 'min');
}

function computeSobel(
  blurred: Float32Array,
  w: number,
  h: number
): { mag: Float32Array; gx: Float32Array; gy: Float32Array } {
  const mag = new Float32Array(w * h);
  const gxArr = new Float32Array(w * h);
  const gyArr = new Float32Array(w * h);

  for (let y = 1; y < h - 1; y++) {
    const r0 = (y - 1) * w;
    const r1 = y * w;
    const r2 = (y + 1) * w;
    for (let x = 1; x < w - 1; x++) {
      const a00 = blurred[r0 + x - 1];
      const a01 = blurred[r0 + x];
      const a02 = blurred[r0 + x + 1];
      const a10 = blurred[r1 + x - 1];
      const a12 = blurred[r1 + x + 1];
      const a20 = blurred[r2 + x - 1];
      const a21 = blurred[r2 + x];
      const a22 = blurred[r2 + x + 1];

      const gx = -a00 + a02 - 2 * a10 + 2 * a12 - a20 + a22;
      const gy = -a00 - 2 * a01 - a02 + a20 + 2 * a21 + a22;
      const idx = r1 + x;
      gxArr[idx] = gx;
      gyArr[idx] = gy;
      mag[idx] = Math.hypot(gx, gy);
    }
  }

  return { mag, gx: gxArr, gy: gyArr };
}

function otsuThreshold(gray: Uint8Array): number {
  const hist = new Int32Array(256);
  for (let i = 0; i < gray.length; i++) {
    hist[gray[i]]++;
  }
  const total = gray.length;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];

  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let best = 128;

  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;

    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maxVar) {
      maxVar = between;
      best = t;
    }
  }
  return best;
}

/** Andrew's monotone chain convex hull */
function convexHull(points: Point[]): Point[] {
  if (points.length <= 3) return points;
  const sorted = [...points].sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  const cross = (o: Point, a: Point, b: Point) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Point[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }

  const upper: Point[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }

  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function pointToSegmentDist(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function douglasPeuckerOpen(pts: Point[], eps: number): Point[] {
  if (pts.length <= 2) return pts;
  let maxD = -1;
  let idx = 0;
  const first = pts[0];
  const last = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) {
    const d = pointToSegmentDist(pts[i], first, last);
    if (d > maxD) {
      maxD = d;
      idx = i;
    }
  }
  if (maxD > eps) {
    const left = douglasPeuckerOpen(pts.slice(0, idx + 1), eps);
    const right = douglasPeuckerOpen(pts.slice(idx), eps);
    return left.slice(0, -1).concat(right);
  }
  return [first, last];
}

/** Reduce a convex hull polygon to 4 vertices */
function hullToQuad(hull: Point[]): Quad | null {
  if (hull.length < 4) return null;
  if (hull.length === 4) {
    return orderQuad(hull);
  }

  // First simplify with Douglas-Peucker across a range of epsilons
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of hull) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const diag = Math.hypot(maxX - minX, maxY - minY);

  // Split hull at farthest antipodal-like pair to run open DP cleanly
  let splitIdx = 0;
  let bestD = -1;
  for (let i = 1; i < hull.length; i++) {
    const d = Math.hypot(hull[i].x - hull[0].x, hull[i].y - hull[0].y);
    if (d > bestD) {
      bestD = d;
      splitIdx = i;
    }
  }

  const arc1 = hull.slice(0, splitIdx + 1);
  const arc2 = hull.slice(splitIdx).concat([hull[0]]);

  let bestPoly = hull;
  for (let factor = 0.015; factor <= 0.16; factor += 0.01) {
    const eps = diag * factor;
    const s1 = douglasPeuckerOpen(arc1, eps);
    const s2 = douglasPeuckerOpen(arc2, eps);
    const combined = s1.slice(0, -1).concat(s2.slice(0, -1));
    if (combined.length === 4) {
      return orderQuad(combined);
    }
    if (combined.length >= 4 && combined.length < bestPoly.length) {
      bestPoly = combined;
    }
  }

  // Greedily remove the vertex causing the smallest triangle area loss until 4 remain
  const poly = [...bestPoly];
  while (poly.length > 4) {
    let minArea = Infinity;
    let removeIdx = 0;
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const prev = poly[(i - 1 + n) % n];
      const curr = poly[i];
      const next = poly[(i + 1) % n];
      const triArea = Math.abs(
        (curr.x - prev.x) * (next.y - prev.y) - (curr.y - prev.y) * (next.x - prev.x)
      );
      if (triArea < minArea) {
        minArea = triArea;
        removeIdx = i;
      }
    }
    poly.splice(removeIdx, 1);
  }

  return poly.length === 4 ? orderQuad(poly) : null;
}

function extractMaskCandidates(
  mask: Uint8Array,
  w: number,
  h: number,
  minAreaPx: number,
  maxAreaPx: number
): Quad[] {
  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  const candidates: Quad[] = [];

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const start = y * w + x;
      if (mask[start] === 0 || visited[start] === 1) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;
      const boundary: Point[] = [];
      let area = 0;

      while (head < tail) {
        const idx = queue[head++];
        area++;
        const cy = Math.floor(idx / w);
        const cx = idx - cy * w;
        let isBoundary = cx === 0 || cy === 0 || cx === w - 1 || cy === h - 1;

        const neighbors = [
          cx > 0 ? idx - 1 : -1,
          cx < w - 1 ? idx + 1 : -1,
          cy > 0 ? idx - w : -1,
          cy < h - 1 ? idx + w : -1,
        ];

        for (let k = 0; k < 4; k++) {
          const nIdx = neighbors[k];
          if (nIdx < 0) continue;
          if (mask[nIdx] === 0) {
            isBoundary = true;
          } else if (visited[nIdx] === 0) {
            visited[nIdx] = 1;
            queue[tail++] = nIdx;
          }
        }

        if (isBoundary) {
          boundary.push({ x: cx, y: cy });
        }
      }

      if (area >= minAreaPx && area <= maxAreaPx && boundary.length >= 12) {
        const hull = convexHull(boundary);
        const quad = hullToQuad(hull);
        if (quad && isConvexQuad(quad)) {
          candidates.push(quad);
        }
      }
    }
  }

  return candidates;
}

function internalAnglesValid(quad: Quad): { valid: boolean; rectangularity: number } {
  let maxDeviation = 0;
  for (let i = 0; i < 4; i++) {
    const prev = quad[(i + 3) % 4];
    const curr = quad[i];
    const next = quad[(i + 1) % 4];
    const v1x = prev.x - curr.x;
    const v1y = prev.y - curr.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);
    if (len1 < 12 || len2 < 12) return { valid: false, rectangularity: 0 };

    const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (len1 * len2)));
    const deg = (Math.acos(cos) * 180) / Math.PI;
    if (deg < 42 || deg > 138) {
      return { valid: false, rectangularity: 0 };
    }
    const dev = Math.abs(90 - deg);
    if (dev > maxDeviation) maxDeviation = dev;
  }

  return { valid: true, rectangularity: Math.max(0, 1 - maxDeviation / 48) };
}

function scoreQuadCandidate(
  quad: Quad,
  w: number,
  h: number,
  mag: Float32Array,
  gx: Float32Array,
  gy: Float32Array,
  gray: Uint8Array
): number {
  const imgArea = w * h;
  const area = quadArea(quad);
  const areaRatio = area / imgArea;
  if (areaRatio < 0.1 || areaRatio > 0.97) return -1;

  const { valid, rectangularity } = internalAnglesValid(quad);
  if (!valid) return -1;

  const samplesPerSide = 26;
  let totalEdgeScore = 0;
  let hitCount = 0;
  const totalSamples = samplesPerSide * 4;
  let contrastHits = 0;

  const cx = (quad[0].x + quad[1].x + quad[2].x + quad[3].x) * 0.25;
  const cy = (quad[0].y + quad[1].y + quad[2].y + quad[3].y) * 0.25;

  for (let side = 0; side < 4; side++) {
    const a = quad[side];
    const b = quad[(side + 1) % 4];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const len = Math.hypot(ex, ey);
    if (len < 16) return -1;

    // Unit outward-ish normal
    let nx = -ey / len;
    let ny = ex / len;
    const mx = (a.x + b.x) * 0.5;
    const my = (a.y + b.y) * 0.5;
    if ((mx - cx) * nx + (my - cy) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }

    for (let s = 1; s <= samplesPerSide; s++) {
      const t = s / (samplesPerSide + 1);
      const px = a.x + ex * t;
      const py = a.y + ey * t;

      let bestAligned = 0;
      for (let off = -3; off <= 3; off++) {
        const sx = Math.round(px + nx * off);
        const sy = Math.round(py + ny * off);
        if (sx < 1 || sx >= w - 1 || sy < 1 || sy >= h - 1) continue;
        const idx = sy * w + sx;
        const m = mag[idx];
        if (m < 8) continue;
        const align = Math.abs(gx[idx] * nx + gy[idx] * ny) / (m + 1e-5);
        const val = m * (0.4 + 0.6 * align);
        if (val > bestAligned) bestAligned = val;
      }

      if (bestAligned > 22) hitCount++;
      totalEdgeScore += Math.min(bestAligned, 160);

      // Check paper interior vs exterior brightness delta
      const inX = Math.round(px - nx * 6);
      const inY = Math.round(py - ny * 6);
      const outX = Math.round(px + nx * 6);
      const outY = Math.round(py + ny * 6);
      if (
        inX >= 0 && inX < w && inY >= 0 && inY < h &&
        outX >= 0 && outX < w && outY >= 0 && outY < h
      ) {
        if (gray[inY * w + inX] > gray[outY * w + outX] + 10) {
          contrastHits++;
        }
      }
    }
  }

  const edgeStrength = totalEdgeScore / (totalSamples * 100);
  const edgeCoverage = hitCount / totalSamples;
  const contrastRatio = contrastHits / totalSamples;

  if (edgeCoverage < 0.28) return -1;

  const areaScore = Math.min(1, areaRatio / 0.6);
  return (
    edgeStrength * 0.36 +
    edgeCoverage * 0.32 +
    areaScore * 0.14 +
    rectangularity * 0.1 +
    contrastRatio * 0.08
  );
}

export function defaultInsetQuad(width: number, height: number, insetRatio = 0.04): Quad {
  const dx = Math.round(width * insetRatio);
  const dy = Math.round(height * insetRatio);
  return [
    { x: dx, y: dy },
    { x: width - 1 - dx, y: dy },
    { x: width - 1 - dx, y: height - 1 - dy },
    { x: dx, y: height - 1 - dy },
  ];
}

/**
 * Automatically detects the 4 corners of a document sheet inside `src`.
 * Falls back gracefully to a 4% inset quad with `detected: false`.
 */
export function detectDocumentQuad(src: PixelBuffer): DetectionResult {
  if (src.width < 32 || src.height < 32) {
    return {
      quad: defaultInsetQuad(src.width, src.height),
      detected: false,
      confidence: 0,
    };
  }

  const { buffer: small, scale } = downscaleBuffer(src, 420);
  const w = small.width;
  const h = small.height;
  const totalPx = w * h;
  const minAreaPx = Math.floor(totalPx * 0.12);
  const maxAreaPx = Math.floor(totalPx * 0.96);

  const gray = toGrayscale(small);
  const blurred = gaussianBlur5(gray, w, h);
  const { mag, gx, gy } = computeSobel(blurred, w, h);

  // Strategy 1: Morphological close removes dark text inside bright paper
  const closed = morphClose(gray, w, h, 5);
  const otsu = otsuThreshold(closed);
  const thresholds = [otsu, Math.max(85, otsu - 22)];

  const candidates: Quad[] = [];

  for (const th of thresholds) {
    const mask = new Uint8Array(totalPx);
    for (let i = 0; i < totalPx; i++) {
      mask[i] = closed[i] >= th ? 1 : 0;
    }
    candidates.push(...extractMaskCandidates(mask, w, h, minAreaPx, maxAreaPx));
  }

  // Strategy 2: Edge-based region mask (dilate edges -> check interior connected blobs or edge hulls)
  let maxMag = 0;
  for (let i = 0; i < mag.length; i++) {
    if (mag[i] > maxMag) maxMag = mag[i];
  }
  if (maxMag > 24) {
    const edgeTh = Math.max(22, maxMag * 0.18);
    const edgeMask = new Uint8Array(totalPx);
    for (let i = 0; i < totalPx; i++) {
      edgeMask[i] = mag[i] >= edgeTh ? 1 : 0;
    }
    const dilatedEdges = morph1D(edgeMask, w, h, 2, 'max');
    // Also extract boundary hulls of major edge structures
    candidates.push(...extractMaskCandidates(dilatedEdges, w, h, minAreaPx * 0.25, maxAreaPx));
  }

  let bestScore = -1;
  let bestQuad: Quad | null = null;

  for (const cand of candidates) {
    const score = scoreQuadCandidate(cand, w, h, mag, gx, gy, gray);
    if (score > bestScore) {
      bestScore = score;
      bestQuad = cand;
    }
  }

  if (!bestQuad || bestScore < 0.34) {
    return {
      quad: defaultInsetQuad(src.width, src.height),
      detected: false,
      confidence: 0,
    };
  }

  const invScale = 1 / scale;
  const scaled: Quad = [
    {
      x: Math.max(0, Math.min(src.width - 1, Math.round(bestQuad[0].x * invScale))),
      y: Math.max(0, Math.min(src.height - 1, Math.round(bestQuad[0].y * invScale))),
    },
    {
      x: Math.max(0, Math.min(src.width - 1, Math.round(bestQuad[1].x * invScale))),
      y: Math.max(0, Math.min(src.height - 1, Math.round(bestQuad[1].y * invScale))),
    },
    {
      x: Math.max(0, Math.min(src.width - 1, Math.round(bestQuad[2].x * invScale))),
      y: Math.max(0, Math.min(src.height - 1, Math.round(bestQuad[2].y * invScale))),
    },
    {
      x: Math.max(0, Math.min(src.width - 1, Math.round(bestQuad[3].x * invScale))),
      y: Math.max(0, Math.min(src.height - 1, Math.round(bestQuad[3].y * invScale))),
    },
  ];

  return {
    quad: orderQuad(scaled),
    detected: true,
    confidence: Math.min(1, Number(bestScore.toFixed(3))),
  };
}
