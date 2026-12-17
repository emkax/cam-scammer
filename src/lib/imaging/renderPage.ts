import { blobToPixelBuffer, pixelBufferToBlob } from './canvasUtils';
import { enhanceDocument } from './enhance';
import { deskewBuffer, rotateBuffer90, warpPerspective } from './perspective';
import type {
  CropAspect,
  EnhancementOptions,
  Quad,
  RotationAngle,
} from './types';

export interface PageRenderConfig {
  quad: Quad;
  rotation: RotationAngle;
  cropAspect: CropAspect;
  deskewAngle: number;
  enhancement: EnhancementOptions;
}

export interface RenderedPageResult {
  blob: Blob;
  width: number;
  height: number;
}

/**
 * Deterministic full pipeline: load -> rotate -> perspective warp -> deskew -> enhance -> PNG Blob.
 */
export async function renderProcessedPage(
  originalBlob: Blob,
  config: PageRenderConfig,
  maxDimension = 2480
): Promise<RenderedPageResult> {
  const raw = await blobToPixelBuffer(originalBlob, Math.max(maxDimension, 2480));
  const rotated = rotateBuffer90(raw, config.rotation);
  const warped = warpPerspective(rotated, config.quad, {
    aspect: config.cropAspect,
    maxDimension,
  });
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
