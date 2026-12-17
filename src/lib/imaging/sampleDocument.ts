import { canvasToBlob } from './canvasUtils';
import { solveHomography, applyHomography } from './perspective';
import type { Quad } from './types';

/**
 * Renders a realistic synthetic camera capture of a tilted invoice/report
 * on a dark wood desk with uneven lighting and a diagonal cast shadow.
 */
export function renderSampleDocumentToCanvas(canvas: HTMLCanvasElement): void {
  const W = 1200;
  const H = 1550;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // 1. Dark wooden desk background
  const deskGrad = ctx.createLinearGradient(0, 0, W, H);
  deskGrad.addColorStop(0, '#3a291e');
  deskGrad.addColorStop(0.5, '#2b1e16');
  deskGrad.addColorStop(1, '#1c130d');
  ctx.fillStyle = deskGrad;
  ctx.fillRect(0, 0, W, H);

  ctx.strokeStyle = 'rgba(20, 12, 8, 0.35)';
  ctx.lineWidth = 3;
  for (let y = 12; y < H; y += 22) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.bezierCurveTo(W * 0.35, y + ((y % 44) - 22) * 0.4, W * 0.7, y - 6, W, y + 4);
    ctx.stroke();
  }

  // 2. Render flat crisp invoice onto offscreen canvas
  const docW = 840;
  const docH = 1188;
  const docCanvas = document.createElement('canvas');
  docCanvas.width = docW;
  docCanvas.height = docH;
  const dctx = docCanvas.getContext('2d');
  if (!dctx) return;

  // Off-white warm paper base
  dctx.fillStyle = '#f3efe6';
  dctx.fillRect(0, 0, docW, docH);

  // Header bar
  dctx.fillStyle = '#0f172a';
  dctx.fillRect(56, 56, docW - 112, 88);
  dctx.fillStyle = '#ffffff';
  dctx.font = 'bold 34px system-ui, sans-serif';
  dctx.fillText('NORTHSTAR LOGISTICS — INVOICE #4092', 82, 110);

  // Accent badge
  dctx.fillStyle = '#dc2626';
  dctx.fillRect(docW - 210, 174, 154, 40);
  dctx.fillStyle = '#ffffff';
  dctx.font = 'bold 18px system-ui, sans-serif';
  dctx.fillText('PAID IN FULL', docW - 190, 200);

  // Metadata lines
  dctx.fillStyle = '#1e293b';
  dctx.font = 'bold 20px system-ui, sans-serif';
  dctx.fillText('BILL TO: Horizon Print & Packaging Ltd.', 56, 198);
  dctx.fillStyle = '#334155';
  dctx.font = '18px system-ui, sans-serif';
  dctx.fillText('Date: December 17, 2026   |   Account: HL-99284-A', 56, 232);
  dctx.fillText('Address: 420 Harbor Avenue, Suite 310, Seattle, WA 98101', 56, 260);

  // Table header
  dctx.fillStyle = '#e2e8f0';
  dctx.fillRect(56, 305, docW - 112, 44);
  dctx.strokeStyle = '#475569';
  dctx.lineWidth = 2;
  dctx.strokeRect(56, 305, docW - 112, 430);

  dctx.fillStyle = '#0f172a';
  dctx.font = 'bold 18px system-ui, sans-serif';
  dctx.fillText('ITEM DESCRIPTION', 74, 333);
  dctx.fillText('QTY', 500, 333);
  dctx.fillText('RATE', 590, 333);
  dctx.fillText('AMOUNT', 690, 333);

  const rows = [
    ['Archival Cotton Paper 120gsm (Reams)', '24', '$18.50', '$444.00'],
    ['Precision Offset Ink Cartridge Set', '6', '$64.00', '$384.00'],
    ['Laser Toner High-Yield Black (XL)', '4', '$89.00', '$356.00'],
    ['Heavyweight Binding Covers (Box/100)', '10', '$22.00', '$220.00'],
    ['Express Courier Freight Handling', '1', '$45.00', '$45.00'],
    ['Calibration & Print Quality Audit', '1', '$120.00', '$120.00'],
  ];

  dctx.font = '18px system-ui, sans-serif';
  rows.forEach((row, idx) => {
    const y = 392 + idx * 54;
    dctx.strokeStyle = '#cbd5e1';
    dctx.beginPath();
    dctx.moveTo(56, y - 34);
    dctx.lineTo(docW - 56, y - 34);
    dctx.stroke();

    dctx.fillStyle = '#1e293b';
    dctx.fillText(row[0], 74, y);
    dctx.fillText(row[1], 505, y);
    dctx.fillText(row[2], 590, y);
    dctx.fillText(row[3], 690, y);
  });

  // Totals block
  dctx.fillStyle = '#0f172a';
  dctx.font = 'bold 24px system-ui, sans-serif';
  dctx.fillText('TOTAL DUE: $1,569.00', docW - 325, 795);

  // Paragraph notes
  dctx.fillStyle = '#334155';
  dctx.font = '17px system-ui, sans-serif';
  const notes = [
    'Terms & Verification Notes:',
    'All items were inspected prior to dispatch and conform to ISO 9706 archival print standards.',
    'Keep this document flat and retain for your fiscal year 2026 accounting records.',
    'Questions? Contact billing@northstar-logistics.example or call +1 (206) 555-0194.',
  ];
  notes.forEach((line, i) => {
    dctx.fillText(line, 56, 865 + i * 30);
  });

  // Blue official circular stamp
  dctx.save();
  dctx.translate(645, 1020);
  dctx.rotate(-0.18);
  dctx.strokeStyle = '#1d4ed8';
  dctx.lineWidth = 5;
  dctx.beginPath();
  dctx.arc(0, 0, 72, 0, Math.PI * 2);
  dctx.stroke();
  dctx.lineWidth = 2;
  dctx.beginPath();
  dctx.arc(0, 0, 62, 0, Math.PI * 2);
  dctx.stroke();
  dctx.fillStyle = '#1d4ed8';
  dctx.font = 'bold 17px system-ui, sans-serif';
  dctx.textAlign = 'center';
  dctx.fillText('VERIFIED', 0, -6);
  dctx.fillText('ORIGINAL', 0, 18);
  dctx.restore();

  // Signature line
  dctx.strokeStyle = '#1e293b';
  dctx.lineWidth = 2;
  dctx.beginPath();
  dctx.moveTo(56, 1070);
  dctx.lineTo(340, 1070);
  dctx.stroke();
  dctx.fillStyle = '#475569';
  dctx.font = '15px system-ui, sans-serif';
  dctx.fillText('Authorized Signature — Operations Desk', 56, 1094);

  // 3. Perspective-warp the flat document onto the tilted desk quad
  // Pinhole projection of the A4 sheet (focal length 0.8 x image height, page tilted
  // ~9 degrees), so the sample behaves like a real photo when its shape is recovered.
  const targetQuad: Quad = [
    { x: 165.9, y: 149 },
    { x: 986.5, y: 131.5 },
    { x: 1079.3, y: 1372.8 },
    { x: 123.3, y: 1391.4 },
  ];

  // Drop shadow behind paper
  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.52)';
  ctx.beginPath();
  ctx.moveTo(targetQuad[0].x + 14, targetQuad[0].y + 18);
  ctx.lineTo(targetQuad[1].x + 14, targetQuad[1].y + 18);
  ctx.lineTo(targetQuad[2].x + 14, targetQuad[2].y + 18);
  ctx.lineTo(targetQuad[3].x + 14, targetQuad[3].y + 18);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  const srcData = dctx.getImageData(0, 0, docW, docH).data;
  const outImg = ctx.getImageData(0, 0, W, H);
  const outData = outImg.data;

  const srcQuad: Quad = [
    { x: 0, y: 0 },
    { x: docW - 1, y: 0 },
    { x: docW - 1, y: docH - 1 },
    { x: 0, y: docH - 1 },
  ];
  const Hinv = solveHomography(targetQuad, srcQuad);

  const minX = Math.floor(Math.min(targetQuad[0].x, targetQuad[3].x));
  const maxX = Math.ceil(Math.max(targetQuad[1].x, targetQuad[2].x));
  const minY = Math.floor(Math.min(targetQuad[0].y, targetQuad[1].y));
  const maxY = Math.ceil(Math.max(targetQuad[2].y, targetQuad[3].y));

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const sp = applyHomography(Hinv, x, y);
      if (sp.x < 0 || sp.x >= docW - 1 || sp.y < 0 || sp.y >= docH - 1) continue;

      const x0 = Math.floor(sp.x);
      const y0 = Math.floor(sp.y);
      const fx = sp.x - x0;
      const fy = sp.y - y0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const i00 = (y0 * docW + x0) * 4;
      const i10 = (y0 * docW + x0 + 1) * 4;
      const i01 = ((y0 + 1) * docW + x0) * 4;
      const i11 = ((y0 + 1) * docW + x0 + 1) * 4;

      let r = srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11;
      let g = srcData[i00 + 1] * w00 + srcData[i10 + 1] * w10 + srcData[i01 + 1] * w01 + srcData[i11 + 1] * w11;
      let b = srcData[i00 + 2] * w00 + srcData[i10 + 2] * w10 + srcData[i01 + 2] * w01 + srcData[i11 + 2] * w11;

      // Diagonal hand/desk shadow across lower-right half of the sheet
      const shadowCoord = (x / W) * 0.65 + (y / H) * 0.75;
      if (shadowCoord > 0.78) {
        const strength = Math.min(1, (shadowCoord - 0.78) / 0.14);
        const factor = 1 - 0.42 * strength;
        r *= factor;
        g *= factor * 0.98;
        b *= factor * 0.95;
      }

      // Warm lighting falloff + slight deterministic camera noise
      const noise = (((x * 73856093) ^ (y * 19349663)) & 7) - 3;
      const oi = (y * W + x) * 4;
      outData[oi] = Math.max(0, Math.min(255, r + noise));
      outData[oi + 1] = Math.max(0, Math.min(255, g + noise));
      outData[oi + 2] = Math.max(0, Math.min(255, b + noise));
      outData[oi + 3] = 255;
    }
  }

  ctx.putImageData(outImg, 0, 0);
}

export async function createSampleDocumentBlob(): Promise<Blob> {
  const canvas = document.createElement('canvas');
  renderSampleDocumentToCanvas(canvas);
  return canvasToBlob(canvas, 'image/jpeg', 0.92);
}
