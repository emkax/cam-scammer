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

/** Reduce a convex hull polygon to 4 vertices using cyclic greedy area-loss removal */
function hullToQuad(hull: Point[]): Quad | null {
  if (hull.length < 4) return null;
  if (hull.length === 4) {
    return orderQuad(hull);
  }

  const poly = [...hull];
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

  const samplesPerSide = 32;
  const totalSamples = samplesPerSide * 4;
  let totalEdgeScore = 0;
  let hitCount = 0;
  let minSideCoverage = 1;
  let insideBrighter = 0;
  let insideDarker = 0;

  const cx = (quad[0].x + quad[1].x + quad[2].x + quad[3].x) * 0.25;
  const cy = (quad[0].y + quad[1].y + quad[2].y + quad[3].y) * 0.25;

  for (let side = 0; side < 4; side++) {
    const a = quad[side];
    const b = quad[(side + 1) % 4];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const len = Math.hypot(ex, ey);
    if (len < 16) return -1;

    // Unit outward normal
    let nx = -ey / len;
    let ny = ex / len;
    const mx = (a.x + b.x) * 0.5;
    const my = (a.y + b.y) * 0.5;
    if ((mx - cx) * nx + (my - cy) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }

    let sideHits = 0;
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

      if (bestAligned > 22) sideHits++;
      totalEdgeScore += Math.min(bestAligned, 80);

      // Paper interior vs exterior brightness: a real sheet has a consistent sign all round
      const inX = Math.round(px - nx * 5);
      const inY = Math.round(py - ny * 5);
      const outX = Math.round(px + nx * 5);
      const outY = Math.round(py + ny * 5);
      if (
        inX >= 0 && inX < w && inY >= 0 && inY < h &&
        outX >= 0 && outX < w && outY >= 0 && outY < h
      ) {
        const inside = gray[inY * w + inX];
        const outside = gray[outY * w + outX];
        if (inside > outside + 6) insideBrighter++;
        else if (outside > inside + 6) insideDarker++;
      }
    }
    hitCount += sideHits;
    minSideCoverage = Math.min(minSideCoverage, sideHits / samplesPerSide);
  }

  const edgeStrength = totalEdgeScore / (totalSamples * 80);
  const edgeCoverage = hitCount / totalSamples;
  const polarity = Math.abs(insideBrighter - insideDarker) / totalSamples;

  if (edgeCoverage < 0.28) return -1;

  const areaScore = Math.min(1, areaRatio / 0.6);
  return (
    edgeCoverage * 0.26 +
    minSideCoverage * 0.2 +
    edgeStrength * 0.14 +
    areaScore * 0.14 +
    rectangularity * 0.1 +
    polarity * 0.16
  );
}

function pointInConvexQuad(p: Point, quad: Quad): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    const s = cross >= 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

interface FitLine {
  /** A point on the line */
  px: number;
  py: number;
  /** Unit direction */
  dx: number;
  dy: number;
}

/** Bilinear luminance lookup (pixel-centre convention), clamped to the image. */
function sampleLum(buf: PixelBuffer, x: number, y: number): number {
  const w = buf.width;
  const h = buf.height;
  const cx = x < 0 ? 0 : x > w - 1 ? w - 1 : x;
  const cy = y < 0 ? 0 : y > h - 1 ? h - 1 : y;
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = x0 < w - 1 ? x0 + 1 : x0;
  const y1 = y0 < h - 1 ? y0 + 1 : y0;
  const fx = cx - x0;
  const fy = cy - y0;
  const d = buf.data;
  const i00 = (y0 * w + x0) * 4;
  const i10 = (y0 * w + x1) * 4;
  const i01 = (y1 * w + x0) * 4;
  const i11 = (y1 * w + x1) * 4;
  const l00 = 0.299 * d[i00] + 0.587 * d[i00 + 1] + 0.114 * d[i00 + 2];
  const l10 = 0.299 * d[i10] + 0.587 * d[i10 + 1] + 0.114 * d[i10 + 2];
  const l01 = 0.299 * d[i01] + 0.587 * d[i01 + 1] + 0.114 * d[i01 + 2];
  const l11 = 0.299 * d[i11] + 0.587 * d[i11 + 1] + 0.114 * d[i11 + 2];
  return (
    l00 * (1 - fx) * (1 - fy) + l10 * fx * (1 - fy) + l01 * (1 - fx) * fy + l11 * fx * fy
  );
}

interface EdgeSample {
  x: number;
  y: number;
  weight: number;
}

/**
 * Walks along one side of a rough quad and, at evenly spaced stations, searches
 * along the outward normal for the paper boundary: the outermost strong
 * brightness step of the side's dominant polarity. Picking the outermost step
 * keeps printed frames, table borders and header bars near the edge from
 * pulling the fit inward. Returns sub-pixel edge locations.
 */
function collectEdgeSamples(
  buf: PixelBuffer,
  a: Point,
  b: Point,
  nx: number,
  ny: number,
  searchHalf: number,
  proximitySigma: number,
  polarity: 1 | -1 | 0
): { samples: EdgeSample[]; stations: number; polarity: 1 | -1 } {
  const ex = b.x - a.x;
  const ey = b.y - a.y;
  const len = Math.hypot(ex, ey);
  const tx = ex / len;
  const ty = ey / len;
  const stations = Math.max(20, Math.min(140, Math.round(len / 8)));
  const tangentialHalf = Math.max(1, Math.min(4, Math.round(len / 220)));
  const S = Math.max(3, Math.round(searchHalf));
  const span = 2 * S + 5;
  const offset = S + 2;
  const profile = new Float32Array(span);
  const grad = new Float32Array(span);
  // Smoothed outward gradient per station; positive = brightness falls moving outward
  const profiles: Float32Array[] = [];
  const bases: Point[] = [];
  // Net brightness change across the window (inner end minus outer end)
  let netDrop = 0;

  for (let s = 0; s < stations; s++) {
    const t = 0.06 + (0.88 * (s + 0.5)) / stations;
    const bx = a.x + ex * t;
    const by = a.y + ey * t;

    for (let i = 0; i < span; i++) {
      const k = i - offset;
      const px = bx + nx * k;
      const py = by + ny * k;
      let acc = 0;
      for (let j = -tangentialHalf; j <= tangentialHalf; j++) {
        acc += sampleLum(buf, px + tx * j, py + ty * j);
      }
      profile[i] = acc / (2 * tangentialHalf + 1);
    }
    for (let i = 1; i < span - 1; i++) grad[i] = (profile[i - 1] - profile[i + 1]) * 0.5;
    const sm = new Float32Array(span);
    for (let i = 2; i < span - 2; i++) {
      sm[i] = (grad[i - 1] + 2 * grad[i] + grad[i + 1]) * 0.25;
    }
    netDrop += profile[0] - profile[span - 1];
    profiles.push(sm);
    bases.push({ x: bx, y: by });
  }

  // Paper brighter than its surroundings => brightness falls moving outward (+1).
  // Using the net change rather than the strongest step keeps dark printed borders
  // just inside the edge from flipping the decision.
  const chosen: 1 | -1 = polarity !== 0 ? polarity : netDrop >= 0 ? 1 : -1;
  // Minimum brightness step (grey levels per pixel) that counts as a real edge
  const minStep = 2.5;
  const samples: EdgeSample[] = [];

  for (let s = 0; s < stations; s++) {
    const sm = profiles[s];
    let best = 0;
    const peaks: { i: number; v: number }[] = [];
    for (let i = 3; i < span - 3; i++) {
      const c = chosen * sm[i];
      if (c < minStep || c < chosen * sm[i - 1] || c < chosen * sm[i + 1]) continue;
      const k = i - offset;
      const prox =
        proximitySigma > 0 ? Math.exp(-(k * k) / (2 * proximitySigma * proximitySigma)) : 1;
      const v = c * (0.35 + 0.65 * prox);
      peaks.push({ i, v });
      if (v > best) best = v;
    }
    if (peaks.length === 0) continue;

    let pick = -1;
    for (const p of peaks) {
      if (p.v >= best * 0.55 && p.i > pick) pick = p.i;
    }
    const l = chosen * sm[pick - 1];
    const c = chosen * sm[pick];
    const r = chosen * sm[pick + 1];
    const den = l - 2 * c + r;
    const sub = Math.abs(den) > 1e-6 ? Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / den)) : 0;
    const k = pick - offset + sub;
    samples.push({
      x: bases[s].x + nx * k,
      y: bases[s].y + ny * k,
      weight: Math.min(c, 60),
    });
  }
  return { samples, stations, polarity: chosen };
}

function fitLineTLS(pts: EdgeSample[], mask: Uint8Array): FitLine | null {
  let sw = 0;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < pts.length; i++) {
    if (!mask[i]) continue;
    sw += pts[i].weight;
    mx += pts[i].x * pts[i].weight;
    my += pts[i].y * pts[i].weight;
  }
  if (sw <= 0) return null;
  mx /= sw;
  my /= sw;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < pts.length; i++) {
    if (!mask[i]) continue;
    const dx = pts[i].x - mx;
    const dy = pts[i].y - my;
    const w = pts[i].weight;
    sxx += w * dx * dx;
    sxy += w * dx * dy;
    syy += w * dy * dy;
  }
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return { px: mx, py: my, dx: Math.cos(theta), dy: Math.sin(theta) };
}

function lineDistance(line: FitLine, x: number, y: number): number {
  return Math.abs((x - line.px) * line.dy - (y - line.py) * line.dx);
}

/** Deterministic RANSAC + weighted total-least-squares line fit. */
function fitLineRobust(
  pts: EdgeSample[],
  tol: number
): { line: FitLine; inliers: number } | null {
  const n = pts.length;
  if (n < 6) return null;

  let bestCount = -1;
  let bestMask: Uint8Array | null = null;
  const trials = Math.min(120, (n * (n - 1)) / 2);
  const mask = new Uint8Array(n);

  for (let it = 0; it < trials; it++) {
    const i = (it * 7919 + 3) % n;
    const j = (it * 104729 + 11 + Math.floor(n / 2)) % n;
    if (i === j) continue;
    const ax = pts[i].x;
    const ay = pts[i].y;
    const dx = pts[j].x - ax;
    const dy = pts[j].y - ay;
    const len = Math.hypot(dx, dy);
    if (len < 4) continue;
    const cand: FitLine = { px: ax, py: ay, dx: dx / len, dy: dy / len };
    let count = 0;
    for (let k = 0; k < n; k++) {
      const inl = lineDistance(cand, pts[k].x, pts[k].y) <= tol ? 1 : 0;
      mask[k] = inl;
      count += inl * pts[k].weight;
    }
    if (count > bestCount) {
      bestCount = count;
      bestMask = new Uint8Array(mask);
    }
  }
  if (!bestMask) return null;

  let line = fitLineTLS(pts, bestMask);
  if (!line) return null;
  for (let pass = 0; pass < 3; pass++) {
    for (let k = 0; k < n; k++) {
      bestMask[k] = lineDistance(line, pts[k].x, pts[k].y) <= tol ? 1 : 0;
    }
    const next = fitLineTLS(pts, bestMask);
    if (!next) break;
    line = next;
  }
  let inliers = 0;
  for (let k = 0; k < n; k++) if (bestMask[k]) inliers++;
  return { line, inliers };
}

function intersectLines(l1: FitLine, l2: FitLine): Point | null {
  const den = l1.dx * l2.dy - l1.dy * l2.dx;
  if (Math.abs(den) < 1e-6) return null;
  const t = ((l2.px - l1.px) * l2.dy - (l2.py - l1.py) * l2.dx) / den;
  return { x: l1.px + l1.dx * t, y: l1.py + l1.dy * t };
}

/**
 * Snaps a rough document quad onto the actual paper edges with sub-pixel accuracy.
 * Each side is re-measured at full resolution, fitted with a robust straight line,
 * and the corners are recomputed as line intersections. That also recovers corners
 * that are folded, rounded, or slightly hidden. Sides that cannot be measured
 * reliably keep their rough position.
 */
export function refineQuadEdges(src: PixelBuffer, quad: Quad, searchHalfPx?: number): Quad {
  const w = src.width;
  const h = src.height;
  const diag = Math.hypot(w, h);
  const S = searchHalfPx ?? Math.max(6, diag * 0.012);

  const cx = (quad[0].x + quad[1].x + quad[2].x + quad[3].x) * 0.25;
  const cy = (quad[0].y + quad[1].y + quad[2].y + quad[3].y) * 0.25;

  const lines: FitLine[] = [];
  for (let side = 0; side < 4; side++) {
    const a = quad[side];
    const b = quad[(side + 1) % 4];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const len = Math.hypot(ex, ey);
    const coarse: FitLine = { px: a.x, py: a.y, dx: ex / len, dy: ey / len };
    if (len < 24) {
      lines.push(coarse);
      continue;
    }
    let nx = -ey / len;
    let ny = ex / len;
    if (((a.x + b.x) * 0.5 - cx) * nx + ((a.y + b.y) * 0.5 - cy) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }

    // Pass 1: wide search biased toward the rough edge
    const pass1 = collectEdgeSamples(src, a, b, nx, ny, S, S * 0.6, 0);
    const tol1 = Math.max(1.2, diag * 0.0012);
    const fit1 = fitLineRobust(pass1.samples, tol1);
    if (!fit1 || fit1.inliers < pass1.stations * 0.3) {
      lines.push(coarse);
      continue;
    }

    // Pass 2: narrow search around the first fit for sub-pixel precision
    const fa = projectOntoLine(fit1.line, a);
    const fb = projectOntoLine(fit1.line, b);
    const pass2 = collectEdgeSamples(
      src,
      fa,
      fb,
      nx,
      ny,
      Math.max(3, tol1 * 3),
      0,
      pass1.polarity
    );
    const fit2 = fitLineRobust(pass2.samples, Math.max(0.8, tol1 * 0.75));
    const best =
      fit2 && fit2.inliers >= pass2.stations * 0.3 ? fit2.line : fit1.line;

    // Reject fits that drift too far from the rough side
    const cosAng = Math.abs(best.dx * coarse.dx + best.dy * coarse.dy);
    const midX = (a.x + b.x) * 0.5;
    const midY = (a.y + b.y) * 0.5;
    if (cosAng < Math.cos((6 * Math.PI) / 180) || lineDistance(best, midX, midY) > S * 1.5) {
      lines.push(coarse);
      continue;
    }
    lines.push(best);
  }

  const refined: Point[] = [];
  for (let i = 0; i < 4; i++) {
    const prev = lines[(i + 3) % 4];
    const cur = lines[i];
    const p = intersectLines(prev, cur);
    if (!p || Math.hypot(p.x - quad[i].x, p.y - quad[i].y) > Math.max(S * 4, diag * 0.06)) {
      return quad;
    }
    refined.push({
      x: Math.max(0, Math.min(w - 1, p.x)),
      y: Math.max(0, Math.min(h - 1, p.y)),
    });
  }

  const out = refined as Quad;
  if (!isConvexQuad(out)) return quad;
  const areaRatio = quadArea(out) / Math.max(1, quadArea(quad));
  if (areaRatio < 0.8 || areaRatio > 1.25) return quad;
  return out;
}

function projectOntoLine(line: FitLine, p: Point): Point {
  const t = (p.x - line.px) * line.dx + (p.y - line.py) * line.dy;
  return { x: line.px + line.dx * t, y: line.py + line.dy * t };
}

/** Real sheets score ~0.75-1.0; textured backgrounds without a page stay below ~0.45. */
const MIN_DETECTION_SCORE = 0.5;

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
export function detectDocumentQuad(
  src: PixelBuffer,
  options: { refine?: boolean } = {}
): DetectionResult {
  if (src.width < 32 || src.height < 32) {
    return {
      quad: defaultInsetQuad(src.width, src.height),
      detected: false,
      confidence: 0,
    };
  }

  const { buffer: small } = downscaleBuffer(src, 420);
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

  // Snap each rough candidate to nearby edges at the working scale, then score it
  const smallDiag = Math.hypot(w, h);
  const scored: { quad: Quad; score: number }[] = [];
  for (const cand of candidates) {
    const rawScore = scoreQuadCandidate(cand, w, h, mag, gx, gy, gray);
    const snapped = refineQuadEdges(small, cand, Math.max(4, smallDiag * 0.016));
    const snappedScore =
      snapped === cand ? rawScore : scoreQuadCandidate(snapped, w, h, mag, gx, gy, gray);
    if (snappedScore >= rawScore && snappedScore > 0) {
      scored.push({ quad: snapped, score: snappedScore });
    } else if (rawScore > 0) {
      scored.push({ quad: cand, score: rawScore });
    }
  }
  scored.sort((p, q) => q.score - p.score);

  let bestScore = scored.length > 0 ? scored[0].score : -1;
  let bestQuad: Quad | null = scored.length > 0 ? scored[0].quad : null;

  // A sheet encloses its own content (text blocks, frames, photos). When a nearly
  // as good candidate fully contains the best one, it is the actual page.
  if (bestQuad) {
    const inner = bestQuad;
    const innerArea = quadArea(inner);
    let outer: { quad: Quad; score: number } | null = null;
    for (const c of scored) {
      if (c.quad === inner || c.score < bestScore * 0.85) continue;
      if (quadArea(c.quad) < innerArea * 1.12) continue;
      if (!inner.every((p) => pointInConvexQuad(p, c.quad))) continue;
      if (!outer || quadArea(c.quad) > quadArea(outer.quad)) outer = c;
    }
    if (outer) {
      bestQuad = outer.quad;
      bestScore = outer.score;
    }
  }

  if (!bestQuad || bestScore < MIN_DETECTION_SCORE) {
    return {
      quad: defaultInsetQuad(src.width, src.height),
      detected: false,
      confidence: 0,
    };
  }

  // Map back to full resolution using the same pixel-centre convention as downscaleBuffer
  const xRatio = src.width / w;
  const yRatio = src.height / h;
  const scaled = bestQuad.map((p) => ({
    x: Math.max(0, Math.min(src.width - 1, (p.x + 0.5) * xRatio - 0.5)),
    y: Math.max(0, Math.min(src.height - 1, (p.y + 0.5) * yRatio - 0.5)),
  }));
  const rough = orderQuad(scaled);

  const refined =
    options.refine === false
      ? rough
      : refineQuadEdges(
          src,
          rough,
          Math.max(Math.hypot(src.width, src.height) * 0.012, 6 * Math.max(xRatio, yRatio))
        );

  return {
    quad: refined,
    detected: true,
    confidence: Math.min(1, Number(bestScore.toFixed(3))),
  };
}
