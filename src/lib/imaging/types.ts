export interface PixelBuffer {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface Point {
  x: number;
  y: number;
}

/** Ordered corners: [Top-Left, Top-Right, Bottom-Right, Bottom-Left] */
export type Quad = [Point, Point, Point, Point];

export type RotationAngle = 0 | 90 | 180 | 270;

export type FilterMode =
  | 'print-clean'
  | 'crisp-bw'
  | 'grayscale-print'
  | 'original';

export interface EnhancementOptions {
  filter: FilterMode;
  /** 0 to 100: pushes paper background toward pure white */
  whiteness: number;
  /** -50 to 50 */
  contrast: number;
  /** -50 to 50 */
  brightness: number;
  /** 0 to 100 */
  sharpness: number;
  /** Light noise cleanup before sharpening/thresholding */
  denoise: boolean;
}

export type PaperSize = 'a4' | 'letter' | 'legal' | 'a5';

export type CropAspect = 'auto' | PaperSize;

export type PrintOrientation = 'auto' | 'portrait' | 'landscape';

export type PrintFitMode = 'fit' | 'fill';

export interface PrintSettings {
  paperSize: PaperSize;
  orientation: PrintOrientation;
  /** Margin in millimeters: 0, 8, 15, 25 */
  marginMm: number;
  fitMode: PrintFitMode;
  showPageNumbers: boolean;
}

export interface ScannedPage {
  id: string;
  order: number;
  createdAt: number;
  originalBlob: Blob;
  previewBlob: Blob;
  quad: Quad;
  rotation: RotationAngle;
  cropAspect: CropAspect;
  deskewAngle: number;
  enhancement: EnhancementOptions;
  width: number;
  height: number;
}

export interface DetectionResult {
  quad: Quad;
  detected: boolean;
  confidence: number;
}

export const PAPER_DIMENSIONS_MM: Record<
  PaperSize,
  { label: string; widthMm: number; heightMm: number }
> = {
  a4: { label: 'A4 (210 × 297 mm)', widthMm: 210, heightMm: 297 },
  letter: { label: 'US Letter (8.5 × 11 in)', widthMm: 215.9, heightMm: 279.4 },
  legal: { label: 'US Legal (8.5 × 14 in)', widthMm: 215.9, heightMm: 355.6 },
  a5: { label: 'A5 (148 × 210 mm)', widthMm: 148, heightMm: 210 },
};

export const DEFAULT_ENHANCEMENT_OPTIONS: EnhancementOptions = {
  filter: 'print-clean',
  whiteness: 72,
  contrast: 18,
  brightness: 4,
  sharpness: 45,
  denoise: true,
};

export const DEFAULT_PRINT_SETTINGS: PrintSettings = {
  paperSize: 'a4',
  orientation: 'auto',
  marginMm: 8,
  fitMode: 'fit',
  showPageNumbers: false,
};
