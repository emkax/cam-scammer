import {
  clonePixelBuffer,
  createPixelBuffer,
  downscaleBuffer,
} from './canvasUtils';
import type { EnhancementOptions, PixelBuffer } from './types';

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Separable sliding-window maximum (dilation) or minimum (erosion) over a square
 * window of the given radius, on a single-channel array. O(1) per pixel.
 */
function morphChannel(
  src: Uint8Array,
  w: number,
  h: number,
  radius: number,
  mode: 'max' | 'min' = 'max'
): Uint8Array {
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  const deque = new Int32Array(Math.max(w, h));
  const isMax = mode === 'max';

  for (let y = 0; y < h; y++) {
    const row = y * w;
    let head = 0;
    let tail = 0;
    for (let x = 0; x < w + radius; x++) {
      if (x < w) {
        const val = src[row + x];
        while (
          tail > head &&
          (isMax ? src[row + deque[tail - 1]] <= val : src[row + deque[tail - 1]] >= val)
        ) {
          tail--;
        }
        deque[tail++] = x;
      }
      const center = x - radius;
      if (center >= 0) {
        while (head < tail && deque[head] < center - radius) head++;
        tmp[row + center] = src[row + deque[head]];
      }
    }
  }

  for (let x = 0; x < w; x++) {
    let head = 0;
    let tail = 0;
    for (let y = 0; y < h + radius; y++) {
      if (y < h) {
        const val = tmp[y * w + x];
        while (
          tail > head &&
          (isMax ? tmp[deque[tail - 1] * w + x] <= val : tmp[deque[tail - 1] * w + x] >= val)
        ) {
          tail--;
        }
        deque[tail++] = y;
      }
      const center = y - radius;
      if (center >= 0) {
        while (head < tail && deque[head] < center - radius) head++;
        out[center * w + x] = tmp[deque[head] * w + x];
      }
    }
  }

  return out;
}

/** Separable O(1)-per-pixel box blur on single-channel Uint8Array */
function boxBlurChannel(
  src: Uint8Array,
  w: number,
  h: number,
  radius: number
): Uint8Array {
  const tmp = new Float32Array(w * h);
  const out = new Uint8Array(w * h);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    let count = 0;
    for (let x = 0; x <= Math.min(w - 1, radius); x++) {
      sum += src[row + x];
      count++;
    }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / count;
      const addX = x + radius + 1;
      const remX = x - radius;
      if (addX < w) {
        sum += src[row + addX];
        count++;
      }
      if (remX >= 0) {
        sum -= src[row + remX];
        count--;
      }
    }
  }

  for (let x = 0; x < w; x++) {
    let sum = 0;
    let count = 0;
    for (let y = 0; y <= Math.min(h - 1, radius); y++) {
      sum += tmp[y * w + x];
      count++;
    }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = clampByte(sum / count);
      const addY = y + radius + 1;
      const remY = y - radius;
      if (addY < h) {
        sum += tmp[addY * w + x];
        count++;
      }
      if (remY >= 0) {
        sum -= tmp[remY * w + x];
        count--;
      }
    }
  }

  return out;
}

/**
 * Estimates the paper's lighting (including shadows) at a coarse resolution and
 * divides it out per RGB channel so the sheet becomes evenly lit.
 *
 * A local maximum filter removes the ink and leaves the paper level. On its own
 * that also treats any large solid area (black boxes, dark headers, colour photos)
 * as "paper in shadow" and bleaches it. To avoid that, areas that are far darker
 * than the surrounding paper, or clearly coloured, and are enclosed by paper are
 * recognised as printed content and get the surrounding paper level instead.
 */
export function normalizeIllumination(src: PixelBuffer): PixelBuffer {
  const { buffer: coarse } = downscaleBuffer(src, 240);
  const cw = coarse.width;
  const ch = coarse.height;
  const cn = cw * ch;

  const rChan = new Uint8Array(cn);
  const gChan = new Uint8Array(cn);
  const bChan = new Uint8Array(cn);
  for (let i = 0; i < cn; i++) {
    const o = i * 4;
    rChan[i] = coarse.data[o];
    gChan[i] = coarse.data[o + 1];
    bChan[i] = coarse.data[o + 2];
  }

  const dilateRadius = Math.max(6, Math.round(Math.min(cw, ch) * 0.045));
  const blurRadius = Math.max(4, Math.round(dilateRadius * 0.75));
  const islandRadius = Math.max(12, Math.round(Math.min(cw, ch) * 0.3));

  // Paper level with ink removed (follows shadows, but also follows big solid areas)
  const dR = morphChannel(rChan, cw, ch, dilateRadius, 'max');
  const dG = morphChannel(gChan, cw, ch, dilateRadius, 'max');
  const dB = morphChannel(bChan, cw, ch, dilateRadius, 'max');
  // Same with enclosed dark islands filled in by a large closing
  const close = (c: Uint8Array) =>
    morphChannel(morphChannel(c, cw, ch, islandRadius, 'max'), cw, ch, islandRadius, 'min');
  const cR = close(dR);
  const cG = close(dG);
  const cB = close(dB);

  const mR = new Uint8Array(cn);
  const mG = new Uint8Array(cn);
  const mB = new Uint8Array(cn);
  for (let i = 0; i < cn; i++) {
    const lumD = 0.299 * dR[i] + 0.587 * dG[i] + 0.114 * dB[i];
    const lumC = 0.299 * cR[i] + 0.587 * cG[i] + 0.114 * cB[i];
    const ratio = lumD / Math.max(1, lumC);
    const relChroma =
      (Math.max(dR[i], dG[i], dB[i]) - Math.min(dR[i], dG[i], dB[i])) / Math.max(1, lumD);
    // Even deep shadows rarely drop paper below ~40% brightness, and they stay
    // roughly neutral; black/dark fills sit well below that, colour fills are saturated.
    const content = Math.max(
      1 - smoothstep(0.24, 0.38, ratio),
      ratio < 0.97 ? smoothstep(0.3, 0.45, relChroma) : 0
    );
    mR[i] = dR[i] + (cR[i] - dR[i]) * content;
    mG[i] = dG[i] + (cG[i] - dG[i]) * content;
    mB[i] = dB[i] + (cB[i] - dB[i]) * content;
  }

  const bgR = boxBlurChannel(mR, cw, ch, blurRadius);
  const bgG = boxBlurChannel(mG, cw, ch, blurRadius);
  const bgB = boxBlurChannel(mB, cw, ch, blurRadius);

  const dst = createPixelBuffer(src.width, src.height);
  const s = src.data;
  const d = dst.data;
  const sw = src.width;
  const sh = src.height;

  const xRatio = cw / sw;
  const yRatio = ch / sh;

  for (let y = 0; y < sh; y++) {
    const cy = Math.max(0, Math.min(ch - 1, (y + 0.5) * yRatio - 0.5));
    const y0 = Math.floor(cy);
    const y1 = Math.min(ch - 1, y0 + 1);
    const fy = cy - y0;
    const invFy = 1 - fy;

    for (let x = 0; x < sw; x++) {
      const cx = Math.max(0, Math.min(cw - 1, (x + 0.5) * xRatio - 0.5));
      const x0 = Math.floor(cx);
      const x1 = Math.min(cw - 1, x0 + 1);
      const fx = cx - x0;
      const invFx = 1 - fx;

      const w00 = invFx * invFy;
      const w10 = fx * invFy;
      const w01 = invFx * fy;
      const w11 = fx * fy;

      const i00 = y0 * cw + x0;
      const i10 = y0 * cw + x1;
      const i01 = y1 * cw + x0;
      const i11 = y1 * cw + x1;

      const lr = Math.max(28, bgR[i00] * w00 + bgR[i10] * w10 + bgR[i01] * w01 + bgR[i11] * w11);
      const lg = Math.max(28, bgG[i00] * w00 + bgG[i10] * w10 + bgG[i01] * w01 + bgG[i11] * w11);
      const lb = Math.max(28, bgB[i00] * w00 + bgB[i10] * w10 + bgB[i01] * w01 + bgB[i11] * w11);

      const idx = (y * sw + x) * 4;
      d[idx] = clampByte((255 * s[idx]) / lr);
      d[idx + 1] = clampByte((255 * s[idx + 1]) / lg);
      d[idx + 2] = clampByte((255 * s[idx + 2]) / lb);
      d[idx + 3] = 255;
    }
  }

  return dst;
}

/**
 * Fast 3x3 edge-preserving smooth: averages neighbors whose color difference
 * is within threshold so sensor grain disappears without blurring crisp text edges.
 */
function applyLightDenoise(src: PixelBuffer): PixelBuffer {
  const w = src.width;
  const h = src.height;
  const dst = createPixelBuffer(w, h);
  const s = src.data;
  const d = dst.data;
  const thresh = 32;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ci = (y * w + x) * 4;
      const cr = s[ci];
      const cg = s[ci + 1];
      const cb = s[ci + 2];

      let sumR = cr * 2;
      let sumG = cg * 2;
      let sumB = cb * 2;
      let weight = 2;

      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const ni = (ny * w + nx) * 4;
          const nr = s[ni];
          const ng = s[ni + 1];
          const nb = s[ni + 2];
          if (
            Math.abs(nr - cr) + Math.abs(ng - cg) + Math.abs(nb - cb) <=
            thresh * 2
          ) {
            sumR += nr;
            sumG += ng;
            sumB += nb;
            weight++;
          }
        }
      }

      d[ci] = sumR / weight;
      d[ci + 1] = sumG / weight;
      d[ci + 2] = sumB / weight;
      d[ci + 3] = 255;
    }
  }

  return dst;
}

/**
 * Separable 3x3 Gaussian unsharp mask with a noise-gate threshold so flat white
 * paper remains spotless while text strokes become razor-sharp.
 */
export function applyUnsharpMask(src: PixelBuffer, sharpness: number): PixelBuffer {
  if (sharpness <= 0) return src;
  const amount = (sharpness / 100) * 1.35;
  const w = src.width;
  const h = src.height;
  const s = src.data;
  const tmp = new Float32Array(w * h * 3);
  const dst = createPixelBuffer(w, h);
  const d = dst.data;

  // Horizontal [1, 2, 1] / 4
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const xl = Math.max(0, x - 1);
      const xr = Math.min(w - 1, x + 1);
      const il = (y * w + xl) * 4;
      const ic = (y * w + x) * 4;
      const ir = (y * w + xr) * 4;
      const ti = (y * w + x) * 3;
      tmp[ti] = (s[il] + 2 * s[ic] + s[ir]) * 0.25;
      tmp[ti + 1] = (s[il + 1] + 2 * s[ic + 1] + s[ir + 1]) * 0.25;
      tmp[ti + 2] = (s[il + 2] + 2 * s[ic + 2] + s[ir + 2]) * 0.25;
    }
  }

  // Vertical [1, 2, 1] / 4 + thresholded unsharp
  for (let y = 0; y < h; y++) {
    const yu = Math.max(0, y - 1);
    const yd = Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x++) {
      const iu = (yu * w + x) * 3;
      const ic = (y * w + x) * 3;
      const id = (yd * w + x) * 3;
      const di = (y * w + x) * 4;

      for (let c = 0; c < 3; c++) {
        const orig = s[di + c];
        const blur = (tmp[iu + c] + 2 * tmp[ic + c] + tmp[id + c]) * 0.25;
        const diff = orig - blur;
        d[di + c] = Math.abs(diff) > 4 ? clampByte(orig + amount * diff) : orig;
      }
      d[di + 3] = 255;
    }
  }

  return dst;
}

function adjustTone(
  val: number,
  contrast: number,
  brightness: number,
  blackFloor: number
): number {
  // Deepen dark ink toward 0 while keeping dynamic range smooth
  let x = ((val - blackFloor) / Math.max(1, 255 - blackFloor)) * 255;
  x = Math.max(0, Math.min(255, x));

  // Brightness shift
  x += brightness * 1.4;

  // Contrast factor
  const cFactor = (259 * (contrast * 1.6 + 255)) / (255 * (259 - contrast * 1.6));
  x = cFactor * (x - 128) + 128;

  return clampByte(x);
}

function applyPrintClean(
  src: PixelBuffer,
  options: EnhancementOptions
): PixelBuffer {
  let work = normalizeIllumination(src);
  if (options.denoise) {
    work = applyLightDenoise(work);
  }

  const dst = createPixelBuffer(work.width, work.height);
  const s = work.data;
  const d = dst.data;

  // Higher whiteness lowers the cutoff above which paper tones snap to #FFFFFF
  const whiteCutoff = 248 - options.whiteness * 0.72; // ~196 at default 72
  const blackFloor = 14 + Math.max(0, options.contrast) * 0.35;

  for (let i = 0; i < s.length; i += 4) {
    const r = s[i];
    const g = s[i + 1];
    const b = s[i + 2];

    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const chroma = maxC - minC;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;

    // Push near-achromatic paper highlights smoothly to pure white
    const isPaperTone = lum > whiteCutoff && chroma < 48;
    const whiteBlend = isPaperTone
      ? smoothstep(whiteCutoff, Math.min(254, whiteCutoff + 34), lum) *
        (1 - smoothstep(18, 48, chroma))
      : 0;

    let nr = adjustTone(r, options.contrast, options.brightness, blackFloor);
    let ng = adjustTone(g, options.contrast, options.brightness, blackFloor);
    let nb = adjustTone(b, options.contrast, options.brightness, blackFloor);

    // Mildly boost saturation on colored inks, stamps, and highlights (+18%)
    if (chroma > 18 && whiteBlend < 0.7) {
      const nLum = 0.299 * nr + 0.587 * ng + 0.114 * nb;
      const satBoost = 1.18;
      nr = clampByte(nLum + (nr - nLum) * satBoost);
      ng = clampByte(nLum + (ng - nLum) * satBoost);
      nb = clampByte(nLum + (nb - nLum) * satBoost);
    }

    d[i] = clampByte(nr + (255 - nr) * whiteBlend);
    d[i + 1] = clampByte(ng + (255 - ng) * whiteBlend);
    d[i + 2] = clampByte(nb + (255 - nb) * whiteBlend);
    d[i + 3] = 255;
  }

  return applyUnsharpMask(dst, options.sharpness);
}

function applyCrispBW(
  src: PixelBuffer,
  options: EnhancementOptions
): PixelBuffer {
  let work = normalizeIllumination(src);
  if (options.denoise) {
    work = applyLightDenoise(work);
  }

  const w = work.width;
  const h = work.height;
  const n = w * h;
  const lum = new Float32Array(n);
  const s = work.data;

  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const rawLum = 0.299 * s[o] + 0.587 * s[o + 1] + 0.114 * s[o + 2];
    lum[i] = Math.max(0, Math.min(255, rawLum + options.brightness * 0.9));
  }

  // Integral images of sum and sumSq (stride w + 1)
  const stride = w + 1;
  const intSum = new Float64Array(stride * (h + 1));
  const intSq = new Float64Array(stride * (h + 1));

  for (let y = 1; y <= h; y++) {
    let rowSum = 0;
    let rowSq = 0;
    const lumRow = (y - 1) * w;
    const curRow = y * stride;
    const prevRow = (y - 1) * stride;
    for (let x = 1; x <= w; x++) {
      const v = lum[lumRow + x - 1];
      rowSum += v;
      rowSq += v * v;
      intSum[curRow + x] = intSum[prevRow + x] + rowSum;
      intSq[curRow + x] = intSq[prevRow + x] + rowSq;
    }
  }

  const radius = Math.max(12, Math.round(Math.min(w, h) * 0.028));
  // Higher whiteness raises k toward stricter white background; higher contrast raises threshold slightly to keep ink bold
  const k = Math.max(
    0.08,
    Math.min(0.45, 0.24 + (options.whiteness - 70) * 0.0014 - options.contrast * 0.0015)
  );
  const contrastShift = options.contrast * 0.35;
  const band = 14;
  const inkLevel = 96 + options.contrast * 0.4;

  const dst = createPixelBuffer(w, h);
  const d = dst.data;

  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    const r0 = y0 * stride;
    const r1 = (y1 + 1) * stride;

    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);

      const sum =
        intSum[r1 + x1 + 1] - intSum[r0 + x1 + 1] - intSum[r1 + x0] + intSum[r0 + x0];
      const sumSq =
        intSq[r1 + x1 + 1] - intSq[r0 + x1 + 1] - intSq[r1 + x0] + intSq[r0 + x0];

      const mean = sum / area;
      const variance = Math.max(0, sumSq / area - mean * mean);
      const std = Math.sqrt(variance);

      const v = lum[y * w + x];
      let outVal: number;

      if (std < 9 && v > 175) {
        // Low-variance bright paper region -> spotless print white
        outVal = 255;
      } else {
        const sauvolaT = mean * (1 + k * (std / 128 - 1)) + contrastShift;
        const t = smoothstep(sauvolaT - band, sauvolaT + band, v);
        // Sauvola alone turns the inside of large solid dark areas grey or white;
        // anything this dark on evenly lit paper is ink.
        const inkT = smoothstep(inkLevel - 16, inkLevel + 16, v);
        outVal = clampByte(Math.min(t, inkT) * 255);
      }

      const di = (y * w + x) * 4;
      d[di] = outVal;
      d[di + 1] = outVal;
      d[di + 2] = outVal;
      d[di + 3] = 255;
    }
  }

  return options.sharpness > 0
    ? applyUnsharpMask(dst, Math.min(45, options.sharpness * 0.5))
    : dst;
}

function applyGrayscalePrint(
  src: PixelBuffer,
  options: EnhancementOptions
): PixelBuffer {
  let work = normalizeIllumination(src);
  if (options.denoise) {
    work = applyLightDenoise(work);
  }

  const dst = createPixelBuffer(work.width, work.height);
  const s = work.data;
  const d = dst.data;

  const whiteCutoff = 248 - options.whiteness * 0.72;
  const blackFloor = 16 + Math.max(0, options.contrast) * 0.35;

  for (let i = 0; i < s.length; i += 4) {
    const lum = 0.299 * s[i] + 0.587 * s[i + 1] + 0.114 * s[i + 2];
    const whiteBlend =
      lum > whiteCutoff
        ? smoothstep(whiteCutoff, Math.min(254, whiteCutoff + 32), lum)
        : 0;
    const toned = adjustTone(lum, options.contrast, options.brightness, blackFloor);
    const val = clampByte(toned + (255 - toned) * whiteBlend);

    d[i] = val;
    d[i + 1] = val;
    d[i + 2] = val;
    d[i + 3] = 255;
  }

  return applyUnsharpMask(dst, options.sharpness);
}

function applyOriginal(
  src: PixelBuffer,
  options: EnhancementOptions
): PixelBuffer {
  if (
    options.contrast === 0 &&
    options.brightness === 0 &&
    options.sharpness === 0
  ) {
    return clonePixelBuffer(src);
  }

  const dst = createPixelBuffer(src.width, src.height);
  const s = src.data;
  const d = dst.data;
  for (let i = 0; i < s.length; i += 4) {
    d[i] = adjustTone(s[i], options.contrast, options.brightness, 0);
    d[i + 1] = adjustTone(s[i + 1], options.contrast, options.brightness, 0);
    d[i + 2] = adjustTone(s[i + 2], options.contrast, options.brightness, 0);
    d[i + 3] = 255;
  }

  return applyUnsharpMask(dst, options.sharpness);
}

/**
 * Enhances a warped document image into clean, structured, print-ready output.
 */
export function enhanceDocument(
  src: PixelBuffer,
  options: EnhancementOptions
): PixelBuffer {
  switch (options.filter) {
    case 'print-clean':
      return applyPrintClean(src, options);
    case 'crisp-bw':
      return applyCrispBW(src, options);
    case 'grayscale-print':
      return applyGrayscalePrint(src, options);
    case 'original':
      return applyOriginal(src, options);
  }
}
