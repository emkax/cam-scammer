import { decodeImageBlob, fitWithin, pixelBufferToBlob } from './canvasUtils';
import { enhanceDocument } from './enhance';
import { deskewBuffer, rotateBuffer90, warpPerspective } from './perspective';
import type {
  CropAspect,
  EnhancementOptions,
  PixelBuffer,
  Quad,
  RotationAngle,
} from './types';

/**
 * Crop corners are always stored in the coordinates of the photo scaled to fit
 * this size (after rotation). Every stage that decodes the photo at a different
 * resolution rescales the corners from this reference space.
 */
export const WORKING_MAX_DIMENSION = 2400;

/** Upper bound on how much of the original photo is decoded for final output. */
const SOURCE_MAX_DIMENSION = 3600;

export interface PageGeometry {
  quad: Quad;
  rotation: RotationAngle;
  cropAspect: CropAspect;
}

export interface PageRenderConfig extends PageGeometry {
  deskewAngle: number;
  enhancement: EnhancementOptions;
}

export interface RenderedPageResult {
  blob: Blob;
  width: number;
  height: number;
}

/** Maps a quad between two resolutions of the same image (pixel-centre convention). */
export function scaleQuad(
  quad: Quad,
  fromWidth: number,
  fromHeight: number,
  toWidth: number,
  toHeight: number
): Quad {
  const sx = toWidth / fromWidth;
  const sy = toHeight / fromHeight;
  if (sx === 1 && sy === 1) return quad;
  return quad.map((p) => ({
    x: (p.x + 0.5) * sx - 0.5,
    y: (p.y + 0.5) * sy - 0.5,
  })) as Quad;
}

/**
 * Decodes the original photo at a resolution suited to `maxDimension`, applies
 * the page rotation and flattens the cropped sheet.
 */
export async function warpPage(
  originalBlob: Blob,
  geometry: PageGeometry,
  maxDimension: number
): Promise<PixelBuffer> {
  const sourceMax = Math.min(
    SOURCE_MAX_DIMENSION,
    Math.max(WORKING_MAX_DIMENSION, Math.ceil(maxDimension * 1.5))
  );
  const { buffer: raw, naturalWidth, naturalHeight } = await decodeImageBlob(
    originalBlob,
    sourceMax
  );
  const working = fitWithin(naturalWidth, naturalHeight, WORKING_MAX_DIMENSION);
  const rotated = geometry.rotation === 0 ? raw : rotateBuffer90(raw, geometry.rotation);
  const swap = geometry.rotation === 90 || geometry.rotation === 270;
  const quad = scaleQuad(
    geometry.quad,
    swap ? working.height : working.width,
    swap ? working.width : working.height,
    rotated.width,
    rotated.height
  );
  return warpPerspective(rotated, quad, {
    aspect: geometry.cropAspect,
    maxDimension,
  });
}

/**
 * Deterministic full pipeline: load -> rotate -> perspective warp -> deskew -> enhance -> PNG Blob.
 */
export async function renderProcessedPage(
  originalBlob: Blob,
  config: PageRenderConfig,
  maxDimension = 2480
): Promise<RenderedPageResult> {
  const warped = await warpPage(originalBlob, config, maxDimension);
  const deskewed =
    Math.abs(config.deskewAngle) >= 0.05
      ? deskewBuffer(warped, config.deskewAngle)
      : warped;
  const enhanced = enhanceDocument(deskewed, config.enhancement);
  const blob = await pixelBufferToBlob(enhanced, 'image/png');

  return {
    blob,
    width: enhanced.width,
    height: enhanced.height,
  };
}
