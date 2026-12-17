import {
  PAPER_DIMENSIONS_MM,
  type PrintSettings,
} from '../imaging/types';

export interface PaperDimensionsMm {
  widthMm: number;
  heightMm: number;
  isLandscape: boolean;
}

export interface PrintPlacementMm {
  paperWidthMm: number;
  paperHeightMm: number;
  isLandscape: boolean;
  marginMm: number;
  drawXMm: number;
  drawYMm: number;
  drawWidthMm: number;
  drawHeightMm: number;
  contentAreaWidthMm: number;
  contentAreaHeightMm: number;
}

export function getEffectivePaperDimensionsMm(
  settings: PrintSettings,
  imageWidthPx: number,
  imageHeightPx: number
): PaperDimensionsMm {
  const base = PAPER_DIMENSIONS_MM[settings.paperSize];
  let isLandscape = false;
  if (settings.orientation === 'landscape') {
    isLandscape = true;
  } else if (settings.orientation === 'portrait') {
    isLandscape = false;
  } else {
    isLandscape = imageWidthPx > imageHeightPx * 1.04;
  }

  return isLandscape
    ? { widthMm: base.heightMm, heightMm: base.widthMm, isLandscape: true }
    : { widthMm: base.widthMm, heightMm: base.heightMm, isLandscape: false };
}

export function computePrintPlacement(
  settings: PrintSettings,
  imageWidthPx: number,
  imageHeightPx: number
): PrintPlacementMm {
  const paper = getEffectivePaperDimensionsMm(settings, imageWidthPx, imageHeightPx);
  const safeMargin = Math.max(
    0,
    Math.min(settings.marginMm, Math.min(paper.widthMm, paper.heightMm) * 0.4)
  );

  const contentAreaWidthMm = Math.max(1, paper.widthMm - safeMargin * 2);
  const contentAreaHeightMm = Math.max(1, paper.heightMm - safeMargin * 2);

  const imgAspect = Math.max(1, imageWidthPx) / Math.max(1, imageHeightPx);
  const boxAspect = contentAreaWidthMm / contentAreaHeightMm;

  let drawWidthMm: number;
  let drawHeightMm: number;

  if (settings.fitMode === 'fill') {
    if (imgAspect > boxAspect) {
      drawHeightMm = contentAreaHeightMm;
      drawWidthMm = drawHeightMm * imgAspect;
    } else {
      drawWidthMm = contentAreaWidthMm;
      drawHeightMm = drawWidthMm / imgAspect;
    }
  } else {
    if (imgAspect > boxAspect) {
      drawWidthMm = contentAreaWidthMm;
      drawHeightMm = drawWidthMm / imgAspect;
    } else {
      drawHeightMm = contentAreaHeightMm;
      drawWidthMm = drawHeightMm * imgAspect;
    }
  }

  const drawXMm = safeMargin + (contentAreaWidthMm - drawWidthMm) * 0.5;
  const drawYMm = safeMargin + (contentAreaHeightMm - drawHeightMm) * 0.5;

  return {
    paperWidthMm: paper.widthMm,
    paperHeightMm: paper.heightMm,
    isLandscape: paper.isLandscape,
    marginMm: safeMargin,
    drawXMm,
    drawYMm,
    drawWidthMm,
    drawHeightMm,
    contentAreaWidthMm,
    contentAreaHeightMm,
  };
}
