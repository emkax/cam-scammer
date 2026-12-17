import { jsPDF } from 'jspdf';
import type { PrintSettings } from '../imaging/types';
import { computePrintPlacement } from './layout';

export interface ExportablePage {
  blob: Blob;
  width: number;
  height: number;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to read blob as Data URL'));
      }
    };
    reader.onerror = () => reject(new Error('FileReader error'));
    reader.readAsDataURL(blob);
  });
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function timestampFilename(prefix: string, ext: string): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(
    d.getHours()
  )}${pad(d.getMinutes())}`;
  return `${prefix}-${stamp}.${ext}`;
}

/**
 * Generates a print-ready multi-page PDF with exact millimeter paper sizes and margins.
 */
export async function exportPagesToPdf(
  pages: ExportablePage[],
  settings: PrintSettings
): Promise<string> {
  if (pages.length === 0) {
    throw new Error('No pages available to export');
  }

  const firstPlacement = computePrintPlacement(
    settings,
    pages[0].width,
    pages[0].height
  );

  const doc = new jsPDF({
    orientation: firstPlacement.isLandscape ? 'landscape' : 'portrait',
    unit: 'mm',
    format: [firstPlacement.paperWidthMm, firstPlacement.paperHeightMm],
    compress: true,
  });

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const placement = computePrintPlacement(settings, page.width, page.height);

    if (i > 0) {
      doc.addPage(
        [placement.paperWidthMm, placement.paperHeightMm],
        placement.isLandscape ? 'landscape' : 'portrait'
      );
    }

    const dataUrl = await blobToDataUrl(page.blob);
    const imgFormat = page.blob.type.includes('jpeg') ? 'JPEG' : 'PNG';

    doc.addImage(
      dataUrl,
      imgFormat,
      placement.drawXMm,
      placement.drawYMm,
      placement.drawWidthMm,
      placement.drawHeightMm,
      undefined,
      'FAST'
    );

    if (settings.showPageNumbers) {
      doc.setFontSize(8.5);
      doc.setTextColor(100, 116, 139);
      doc.text(
        `Page ${i + 1} of ${pages.length}`,
        placement.paperWidthMm * 0.5,
        placement.paperHeightMm - 4,
        { align: 'center' }
      );
    }
  }

  const filename = timestampFilename('camprint-document', 'pdf');
  doc.save(filename);
  return filename;
}
