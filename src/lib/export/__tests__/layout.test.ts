import { describe, expect, it } from 'vitest';
import { computePrintPlacement, getEffectivePaperDimensionsMm } from '../layout';
import { DEFAULT_PRINT_SETTINGS } from '../../imaging/types';

describe('print layout placement math', () => {
  it('selects portrait A4 for tall scans and landscape A4 for wide scans in auto mode', () => {
    const portrait = getEffectivePaperDimensionsMm(DEFAULT_PRINT_SETTINGS, 1200, 1700);
    expect(portrait.isLandscape).toBe(false);
    expect(portrait.widthMm).toBe(210);
    expect(portrait.heightMm).toBe(297);

    const landscape = getEffectivePaperDimensionsMm(DEFAULT_PRINT_SETTINGS, 1700, 1200);
    expect(landscape.isLandscape).toBe(true);
    expect(landscape.widthMm).toBe(297);
    expect(landscape.heightMm).toBe(210);
  });

  it('respects explicit orientation and margin bounds in fit mode', () => {
    const placement = computePrintPlacement(
      {
        paperSize: 'letter',
        orientation: 'portrait',
        marginMm: 15,
        fitMode: 'fit',
        showPageNumbers: false,
      },
      1000,
      1000
    );

    expect(placement.paperWidthMm).toBe(215.9);
    expect(placement.paperHeightMm).toBe(279.4);
    expect(placement.drawWidthMm).toBeCloseTo(215.9 - 30, 3);
    expect(placement.drawHeightMm).toBeCloseTo(215.9 - 30, 3);
    expect(placement.drawXMm).toBeCloseTo(15, 3);
    expect(placement.drawYMm).toBeGreaterThan(15);
  });

  it('covers the printable box in fill mode', () => {
    const placement = computePrintPlacement(
      {
        paperSize: 'a5',
        orientation: 'portrait',
        marginMm: 0,
        fitMode: 'fill',
        showPageNumbers: true,
      },
      2000,
      1000
    );

    expect(placement.drawHeightMm).toBeCloseTo(210, 3);
    expect(placement.drawWidthMm).toBeCloseTo(420, 3);
    expect(placement.drawXMm).toBeLessThan(0);
  });
});
