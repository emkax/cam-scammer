import type { PixelBuffer } from './types';

export function createPixelBuffer(width: number, height: number): PixelBuffer {
  return {
    width,
    height,
    data: new Uint8ClampedArray(width * height * 4),
  };
}

export function clonePixelBuffer(src: PixelBuffer): PixelBuffer {
  return {
    width: src.width,
    height: src.height,
    data: new Uint8ClampedArray(src.data),
  };
}

/**
 * Bilinearly downscale a PixelBuffer so its longest side is at most maxSide.
 * Returns a clone or original if already within maxSide.
 */
export function downscaleBuffer(
  src: PixelBuffer,
  maxSide: number
): { buffer: PixelBuffer; scale: number } {
  const longest = Math.max(src.width, src.height);
  if (longest <= maxSide || maxSide <= 0) {
    return { buffer: src, scale: 1 };
  }

  const scale = maxSide / longest;
  const dstW = Math.max(1, Math.round(src.width * scale));
  const dstH = Math.max(1, Math.round(src.height * scale));
  const dst = createPixelBuffer(dstW, dstH);

  const srcData = src.data;
  const dstData = dst.data;
  const xRatio = src.width / dstW;
  const yRatio = src.height / dstH;

  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(src.height - 1, (y + 0.5) * yRatio - 0.5);
    const y0 = Math.max(0, Math.floor(sy));
    const y1 = Math.min(src.height - 1, y0 + 1);
    const fy = Math.max(0, sy - y0);
    const invFy = 1 - fy;

    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(src.width - 1, (x + 0.5) * xRatio - 0.5);
      const x0 = Math.max(0, Math.floor(sx));
      const x1 = Math.min(src.width - 1, x0 + 1);
      const fx = Math.max(0, sx - x0);
      const invFx = 1 - fx;

      const i00 = (y0 * src.width + x0) * 4;
      const i10 = (y0 * src.width + x1) * 4;
      const i01 = (y1 * src.width + x0) * 4;
      const i11 = (y1 * src.width + x1) * 4;

      const w00 = invFx * invFy;
      const w10 = fx * invFy;
      const w01 = invFx * fy;
      const w11 = fx * fy;

      const di = (y * dstW + x) * 4;
      dstData[di] = srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11;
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
      dstData[di + 3] =
        srcData[i00 + 3] * w00 +
        srcData[i10 + 3] * w10 +
        srcData[i01 + 3] * w01 +
        srcData[i11 + 3] * w11;
    }
  }

  return { buffer: dst, scale };
}

export function canvasToBuffer(canvas: HTMLCanvasElement): PixelBuffer {
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not acquire 2D canvas context');
  }
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return {
    width: imgData.width,
    height: imgData.height,
    data: imgData.data,
  };
}

export function bufferToCanvas(buf: PixelBuffer): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = buf.width;
  canvas.height = buf.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not acquire 2D canvas context');
  }
  const imgData = ctx.createImageData(buf.width, buf.height);
  imgData.data.set(buf.data);
  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

export function canvasToBlob(
  canvas: HTMLCanvasElement,
  type = 'image/png',
  quality = 0.94
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Failed to encode canvas to Blob'));
          return;
        }
        resolve(blob);
      },
      type,
      quality
    );
  });
}

export function blobToImageElement(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to decode image Blob'));
    };
    img.src = url;
  });
}

/** Size of an image scaled down (never up) so its longest side fits `maxDimension`. */
export function fitWithin(
  width: number,
  height: number,
  maxDimension?: number
): { width: number; height: number } {
  if (!maxDimension || Math.max(width, height) <= maxDimension) {
    return { width, height };
  }
  const scale = maxDimension / Math.max(width, height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export interface DecodedImage {
  buffer: PixelBuffer;
  naturalWidth: number;
  naturalHeight: number;
}

/** Decodes an image Blob, downscaling with high-quality resampling when needed. */
export async function decodeImageBlob(
  blob: Blob,
  maxDimension?: number
): Promise<DecodedImage> {
  const img = await blobToImageElement(blob);
  const naturalWidth = img.naturalWidth || img.width;
  const naturalHeight = img.naturalHeight || img.height;
  const target = fitWithin(naturalWidth, naturalHeight, maxDimension);

  const canvas = document.createElement('canvas');
  canvas.width = target.width;
  canvas.height = target.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not acquire 2D canvas context');
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, target.width, target.height);
  return { buffer: canvasToBuffer(canvas), naturalWidth, naturalHeight };
}

export async function blobToPixelBuffer(
  blob: Blob,
  maxDimension?: number
): Promise<PixelBuffer> {
  return (await decodeImageBlob(blob, maxDimension)).buffer;
}

export async function pixelBufferToBlob(
  buf: PixelBuffer,
  type = 'image/png',
  quality = 0.94
): Promise<Blob> {
  const canvas = bufferToCanvas(buf);
  return canvasToBlob(canvas, type, quality);
}
