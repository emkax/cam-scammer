import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Camera,
  Copy,
  Crop,
  Download,
  FileDown,
  Loader2,
  Printer,
  Sliders,
  Trash2,
  Upload,
} from 'lucide-react';
import { computePrintPlacement } from '../lib/export/layout';
import { downloadBlob, exportPagesToPdf } from '../lib/export/pdfExport';
import { renderProcessedPage } from '../lib/imaging/renderPage';
import {
  PAPER_DIMENSIONS_MM,
  type PaperSize,
  type PrintFitMode,
  type PrintOrientation,
  type PrintSettings,
  type ScannedPage,
} from '../lib/imaging/types';

export interface PreparedPrintSheet {
  id: string;
  url: string;
  paperWidthMm: number;
  paperHeightMm: number;
  drawXMm: number;
  drawYMm: number;
  drawWidthMm: number;
  drawHeightMm: number;
  pageNumberText?: string;
}

interface PrintCenterProps {
  pages: ScannedPage[];
  printSettings: PrintSettings;
  onUpdatePrintSettings: (next: PrintSettings) => void;
  onAddMoreScan: () => void;
  onUploadMore: (files: File[]) => void;
  onEditCrop: (pageId: string) => void;
  onEditEnhance: (pageId: string) => void;
  onReorderPage: (pageId: string, direction: 'up' | 'down') => void;
  onDuplicatePage: (pageId: string) => void;
  onDeletePage: (pageId: string) => void;
  onPreparePrintSheets: (sheets: PreparedPrintSheet[], pageCssSize: string) => void;
  onNotify: (message: string) => void;
  triggerPrintSignal?: number;
}

const MARGIN_PRESETS = [
  { label: 'None (0mm)', value: 0 },
  { label: 'Narrow (8mm)', value: 8 },
  { label: 'Standard (15mm)', value: 15 },
  { label: 'Wide (25mm)', value: 25 },
];

export const PrintCenter: React.FC<PrintCenterProps> = ({
  pages,
  printSettings,
  onUpdatePrintSettings,
  onAddMoreScan,
  onUploadMore,
  onEditCrop,
  onEditEnhance,
  onReorderPage,
  onDuplicatePage,
  onDeletePage,
  onPreparePrintSheets,
  onNotify,
  triggerPrintSignal = 0,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedPageId, setSelectedPageId] = useState<string>(pages[0]?.id ?? '');
  const [zoomScale, setZoomScale] = useState<number>(1.35);
  const [isPrinting, setIsPrinting] = useState(false);
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [printProgress, setPrintProgress] = useState('');

  // Manage object URLs for preview blobs cleanly
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});

  useEffect(() => {
    const nextUrls: Record<string, string> = {};
    for (const p of pages) {
      nextUrls[p.id] = URL.createObjectURL(p.previewBlob);
    }
    setPreviewUrls(nextUrls);
    return () => {
      Object.values(nextUrls).forEach((u) => URL.revokeObjectURL(u));
    };
  }, [pages]);

  useEffect(() => {
    if (pages.length > 0 && !pages.some((p) => p.id === selectedPageId)) {
      setSelectedPageId(pages[0].id);
    }
  }, [pages, selectedPageId]);

  const placements = useMemo(() => {
    return pages.map((p) => ({
      page: p,
      placement: computePrintPlacement(printSettings, p.width, p.height),
    }));
  }, [pages, printSettings]);

  const handlePrintNow = async () => {
    if (pages.length === 0 || isPrinting) return;
    setIsPrinting(true);
    const createdUrls: string[] = [];

    try {
      const sheets: PreparedPrintSheet[] = [];
      for (let i = 0; i < pages.length; i++) {
        const page = pages[i];
        setPrintProgress(`Rendering page ${i + 1} of ${pages.length} at print DPI…`);
        const rendered = await renderProcessedPage(
          page.originalBlob,
          {
            quad: page.quad,
            rotation: page.rotation,
            cropAspect: page.cropAspect,
            deskewAngle: page.deskewAngle,
            enhancement: page.enhancement,
          },
          2480
        );
        const url = URL.createObjectURL(rendered.blob);
        createdUrls.push(url);

        const placement = computePrintPlacement(
          printSettings,
          rendered.width,
          rendered.height
        );

        sheets.push({
          id: page.id,
          url,
          paperWidthMm: placement.paperWidthMm,
          paperHeightMm: placement.paperHeightMm,
          drawXMm: placement.drawXMm,
          drawYMm: placement.drawYMm,
          drawWidthMm: placement.drawWidthMm,
          drawHeightMm: placement.drawHeightMm,
          pageNumberText: printSettings.showPageNumbers
            ? `Page ${i + 1} of ${pages.length}`
            : undefined,
        });
      }

      const first = sheets[0];
      const pageCssSize = `${first.paperWidthMm}mm ${first.paperHeightMm}mm`;
      onPreparePrintSheets(sheets, pageCssSize);

      // Wait two animation frames + decode every print sheet image before calling window.print()
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const imgs = Array.from(
        document.querySelectorAll<HTMLImageElement>('#print-sheets-root img')
      );
      await Promise.all(
        imgs.map((img) =>
          img.decode ? img.decode().catch(() => undefined) : Promise.resolve()
        )
      );

      setPrintProgress('');
      window.print();
    } catch {
      onNotify('Failed to prepare print sheets.');
    } finally {
      setIsPrinting(false);
      setPrintProgress('');
    }
  };

  // Support global Ctrl+P shortcut trigger
  const lastSignalRef = useRef(triggerPrintSignal);
  useEffect(() => {
    if (triggerPrintSignal > 0 && triggerPrintSignal !== lastSignalRef.current) {
      lastSignalRef.current = triggerPrintSignal;
      void handlePrintNow();
    }
  });

  const handleExportPdf = async () => {
    if (pages.length === 0 || isExportingPdf) return;
    setIsExportingPdf(true);
    try {
      const exportables = [];
      for (let i = 0; i < pages.length; i++) {
        const page = pages[i];
        setPrintProgress(`Preparing PDF page ${i + 1} of ${pages.length}…`);
        const rendered = await renderProcessedPage(
          page.originalBlob,
          {
            quad: page.quad,
            rotation: page.rotation,
            cropAspect: page.cropAspect,
            deskewAngle: page.deskewAngle,
            enhancement: page.enhancement,
          },
          2200
        );
        exportables.push(rendered);
      }
      const filename = await exportPagesToPdf(exportables, printSettings);
      onNotify(`Exported ${filename}`);
    } catch {
      onNotify('PDF export failed.');
    } finally {
      setIsExportingPdf(false);
      setPrintProgress('');
    }
  };

  const handleDownloadActivePng = async () => {
    const active = pages.find((p) => p.id === selectedPageId) ?? pages[0];
    if (!active) return;
    setPrintProgress('Rendering high-res PNG…');
    try {
      const rendered = await renderProcessedPage(
        active.originalBlob,
        {
          quad: active.quad,
          rotation: active.rotation,
          cropAspect: active.cropAspect,
          deskewAngle: active.deskewAngle,
          enhancement: active.enhancement,
        },
        2480
      );
      downloadBlob(rendered.blob, `camprint-page-${active.order + 1}.png`);
      onNotify(`Downloaded Page ${active.order + 1} PNG`);
    } finally {
      setPrintProgress('');
    }
  };

  if (pages.length === 0) {
    return (
      <div className="rounded-3xl border border-slate-800 bg-slate-900/70 p-12 text-center space-y-4">
        <p className="text-lg font-semibold text-white">
          Your Print Queue is Empty
        </p>
        <p className="text-sm text-slate-400">
          Scan a document with your camera or upload photos to build a clean, print-ready document.
        </p>
        <button
          type="button"
          onClick={onAddMoreScan}
          className="inline-flex items-center gap-2 rounded-2xl bg-sky-500 px-5 py-3 text-sm font-semibold text-slate-950 hover:bg-sky-400 transition"
        >
          <Camera className="h-4 w-4" />
          Scan First Document
        </button>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
      {/* Left: Page Queue Strip */}
      <div className="xl:col-span-3 flex flex-col gap-3 rounded-3xl border border-slate-800 bg-slate-900/75 p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Pages ({pages.length})
          </h3>
          <div className="flex items-center gap-1.5">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              onChange={(e) => {
                const files = e.target.files ? Array.from(e.target.files) : [];
                if (files.length > 0) onUploadMore(files);
                e.target.value = '';
              }}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title="Upload More Pages"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 transition"
            >
              <Upload className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onAddMoreScan}
              className="inline-flex items-center gap-1 rounded-lg bg-sky-500 px-2.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 transition"
            >
              <Camera className="h-3.5 w-3.5" />
              + Scan
            </button>
          </div>
        </div>

        <div className="flex xl:flex-col gap-2.5 overflow-x-auto xl:overflow-y-auto xl:max-h-[66vh] pr-1">
          {pages.map((page, idx) => {
            const active = page.id === selectedPageId;
            return (
              <div
                key={page.id}
                onClick={() => setSelectedPageId(page.id)}
                className={`group flex-shrink-0 w-56 xl:w-full cursor-pointer rounded-2xl border p-2.5 transition ${
                  active
                    ? 'border-sky-400 bg-sky-500/10'
                    : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                }`}
              >
                <div className="flex gap-3">
                  <div className="relative h-20 w-16 flex-shrink-0 overflow-hidden rounded-lg bg-white">
                    {previewUrls[page.id] && (
                      <img
                        src={previewUrls[page.id]}
                        alt={`Page ${idx + 1}`}
                        className="h-full w-full object-contain"
                      />
                    )}
                    <span className="absolute bottom-1 left-1 rounded bg-slate-950/80 px-1.5 py-0.5 text-[10px] font-bold text-white">
                      {idx + 1}
                    </span>
                  </div>

                  <div className="flex flex-1 flex-col justify-between min-w-0">
                    <div>
                      <p className="text-xs font-semibold text-white truncate">
                        Page {idx + 1}
                      </p>
                      <p className="text-[11px] text-slate-400 capitalize">
                        {page.enhancement.filter.replace('-', ' ')}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-1 pt-1">
                      <button
                        type="button"
                        title="Re-Crop"
                        onClick={(e) => {
                          e.stopPropagation();
                          onEditCrop(page.id);
                        }}
                        className="rounded-md bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700 hover:text-white"
                      >
                        <Crop className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        title="Enhance"
                        onClick={(e) => {
                          e.stopPropagation();
                          onEditEnhance(page.id);
                        }}
                        className="rounded-md bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700 hover:text-white"
                      >
                        <Sliders className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        title="Move Up"
                        disabled={idx === 0}
                        onClick={(e) => {
                          e.stopPropagation();
                          onReorderPage(page.id, 'up');
                        }}
                        className="rounded-md bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700 disabled:opacity-30"
                      >
                        <ArrowUp className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        title="Move Down"
                        disabled={idx === pages.length - 1}
                        onClick={(e) => {
                          e.stopPropagation();
                          onReorderPage(page.id, 'down');
                        }}
                        className="rounded-md bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700 disabled:opacity-30"
                      >
                        <ArrowDown className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        title="Duplicate"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDuplicatePage(page.id);
                        }}
                        className="rounded-md bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700"
                      >
                        <Copy className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        title="Delete"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeletePage(page.id);
                        }}
                        className="rounded-md bg-rose-950/60 p-1.5 text-rose-300 hover:bg-rose-900"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Center: True-Scale Paper Sheet Preview */}
      <div className="xl:col-span-6 flex flex-col gap-3">
        <div className="flex items-center justify-between rounded-2xl border border-slate-800 bg-slate-900/75 px-4 py-2.5">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Live Print Sheet Preview
          </span>
          <div className="flex items-center gap-1.5">
            {[
              { label: 'Compact', value: 1.0 },
              { label: 'Standard', value: 1.35 },
              { label: 'Large', value: 1.75 },
            ].map((z) => (
              <button
                key={z.label}
                type="button"
                onClick={() => setZoomScale(z.value)}
                className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                  zoomScale === z.value
                    ? 'bg-sky-500 text-slate-950 font-semibold'
                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {z.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col items-center gap-6 overflow-auto rounded-3xl border border-slate-800 bg-slate-950/90 p-6 max-h-[68vh]">
          {placements.map(({ page, placement }, idx) => {
            const wPx = placement.paperWidthMm * zoomScale * 1.45;
            const hPx = placement.paperHeightMm * zoomScale * 1.45;
            const scalePx = wPx / placement.paperWidthMm;

            return (
              <div
                key={page.id}
                onClick={() => setSelectedPageId(page.id)}
                style={{ width: wPx, height: hPx }}
                className={`relative flex-shrink-0 overflow-hidden bg-white shadow-2xl transition-all ${
                  selectedPageId === page.id
                    ? 'ring-2 ring-sky-400 ring-offset-4 ring-offset-slate-950'
                    : ''
                }`}
              >
                {/* Printable margin guide */}
                {placement.marginMm > 0 && (
                  <div
                    style={{
                      left: placement.marginMm * scalePx,
                      top: placement.marginMm * scalePx,
                      right: placement.marginMm * scalePx,
                      bottom: placement.marginMm * scalePx,
                    }}
                    className="pointer-events-none absolute border border-dashed border-sky-300/60"
                  />
                )}

                {previewUrls[page.id] && (
                  <img
                    src={previewUrls[page.id]}
                    alt={`Print sheet ${idx + 1}`}
                    style={{
                      position: 'absolute',
                      left: placement.drawXMm * scalePx,
                      top: placement.drawYMm * scalePx,
                      width: placement.drawWidthMm * scalePx,
                      height: placement.drawHeightMm * scalePx,
                    }}
                    className="object-fill"
                  />
                )}

                {printSettings.showPageNumbers && (
                  <div className="pointer-events-none absolute inset-x-0 bottom-1.5 text-center text-[10px] font-medium text-slate-500">
                    Page {idx + 1} of {pages.length}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Right: Print Settings & Actions */}
      <div className="xl:col-span-3 flex flex-col gap-4 rounded-3xl border border-slate-800 bg-slate-900/75 p-5">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          Print Configuration
        </h3>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-300">Paper Size</span>
          <select
            value={printSettings.paperSize}
            onChange={(e) =>
              onUpdatePrintSettings({
                ...printSettings,
                paperSize: e.target.value as PaperSize,
              })
            }
            className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-sky-400"
          >
            {(Object.keys(PAPER_DIMENSIONS_MM) as PaperSize[]).map((size) => (
              <option key={size} value={size}>
                {PAPER_DIMENSIONS_MM[size].label}
              </option>
            ))}
          </select>
        </label>

        <div className="space-y-1.5">
          <span className="text-xs font-medium text-slate-300">Orientation</span>
          <div className="grid grid-cols-3 gap-1.5">
            {(['auto', 'portrait', 'landscape'] as PrintOrientation[]).map((ori) => (
              <button
                key={ori}
                type="button"
                onClick={() =>
                  onUpdatePrintSettings({ ...printSettings, orientation: ori })
                }
                className={`rounded-xl py-2 text-xs font-medium capitalize transition ${
                  printSettings.orientation === ori
                    ? 'bg-sky-500 text-slate-950 font-semibold'
                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {ori}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <span className="text-xs font-medium text-slate-300">Margins</span>
          <div className="grid grid-cols-2 gap-1.5">
            {MARGIN_PRESETS.map((m) => (
              <button
                key={m.value}
                type="button"
                onClick={() =>
                  onUpdatePrintSettings({ ...printSettings, marginMm: m.value })
                }
                className={`rounded-xl py-2 text-xs font-medium transition ${
                  printSettings.marginMm === m.value
                    ? 'bg-sky-500 text-slate-950 font-semibold'
                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <span className="text-xs font-medium text-slate-300">Scaling Mode</span>
          <div className="grid grid-cols-2 gap-1.5">
            {(
              [
                { value: 'fit', label: 'Fit Entire Page' },
                { value: 'fill', label: 'Fill Printable Area' },
              ] as { value: PrintFitMode; label: string }[]
            ).map((mode) => (
              <button
                key={mode.value}
                type="button"
                onClick={() =>
                  onUpdatePrintSettings({ ...printSettings, fitMode: mode.value })
                }
                className={`rounded-xl px-2 py-2 text-xs font-medium transition ${
                  printSettings.fitMode === mode.value
                    ? 'bg-sky-500 text-slate-950 font-semibold'
                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>
        </div>

        <label className="flex items-center justify-between pt-1 cursor-pointer">
          <span className="text-xs text-slate-300">Print Page Numbers</span>
          <input
            type="checkbox"
            checked={printSettings.showPageNumbers}
            onChange={(e) =>
              onUpdatePrintSettings({
                ...printSettings,
                showPageNumbers: e.target.checked,
              })
            }
            className="h-4 w-4 accent-sky-400"
          />
        </label>

        {printProgress && (
          <div className="flex items-center gap-2 rounded-xl border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-xs text-sky-200">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>{printProgress}</span>
          </div>
        )}

        <div className="mt-auto space-y-2.5 border-t border-slate-800 pt-4">
          <button
            type="button"
            disabled={isPrinting || isExportingPdf}
            onClick={() => void handlePrintNow()}
            className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-500 px-5 py-3.5 text-sm font-semibold text-slate-950 shadow-lg shadow-emerald-500/20 hover:bg-emerald-400 disabled:opacity-50 transition"
          >
            <Printer className="h-4 w-4" />
            {isPrinting ? 'Preparing Print…' : 'Print Now'}
          </button>

          <button
            type="button"
            disabled={isPrinting || isExportingPdf}
            onClick={() => void handleExportPdf()}
            className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-sky-500 px-5 py-3 text-sm font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50 transition"
          >
            <FileDown className="h-4 w-4" />
            {isExportingPdf ? 'Building PDF…' : 'Export Print-Ready PDF'}
          </button>

          <button
            type="button"
            disabled={isPrinting || isExportingPdf}
            onClick={() => void handleDownloadActivePng()}
            className="inline-flex w-full items-center justify-center gap-2 rounded-2xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50 transition"
          >
            <Download className="h-3.5 w-3.5" />
            Download Selected Page (PNG)
          </button>
        </div>
      </div>
    </div>
  );
};
