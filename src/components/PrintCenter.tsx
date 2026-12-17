import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  Crop,
  Download,
  FileDown,
  ImagePlus,
  Printer,
  SlidersHorizontal,
  Trash2,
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
import { Button, FieldLabel, IconButton, Segmented, Spinner } from './ui';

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
  onDeletePage: (pageId: string) => void;
  onClearAll: () => void;
  onPreparePrintSheets: (sheets: PreparedPrintSheet[]) => void;
  onNotify: (message: string) => void;
  triggerPrintSignal?: number;
}

const MARGIN_OPTIONS = [
  { label: 'None', value: 0 },
  { label: 'Narrow', value: 8 },
  { label: 'Normal', value: 15 },
  { label: 'Wide', value: 25 },
];

const ORIENTATION_OPTIONS: { value: PrintOrientation; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'portrait', label: 'Portrait' },
  { value: 'landscape', label: 'Landscape' },
];

const FIT_OPTIONS: { value: PrintFitMode; label: string }[] = [
  { value: 'fit', label: 'Fit page' },
  { value: 'fill', label: 'Fill paper' },
];

/** Print/PDF resolution: 2480 px is A4 width at 300 dpi. */
const PRINT_MAX_DIMENSION = 2480;

const pct = (part: number, whole: number) => `${(part / whole) * 100}%`;

export const PrintCenter: React.FC<PrintCenterProps> = ({
  pages,
  printSettings,
  onUpdatePrintSettings,
  onAddMoreScan,
  onUploadMore,
  onEditCrop,
  onEditEnhance,
  onReorderPage,
  onDeletePage,
  onClearAll,
  onPreparePrintSheets,
  onNotify,
  triggerPrintSignal = 0,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedPageId, setSelectedPageId] = useState<string>(pages[0]?.id ?? '');
  const [task, setTask] = useState<'print' | 'pdf' | 'image' | null>(null);
  const [progress, setProgress] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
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

  const placements = useMemo(
    () =>
      pages.map((p) => ({
        page: p,
        placement: computePrintPlacement(printSettings, p.width, p.height),
      })),
    [pages, printSettings]
  );

  const busy = task !== null;

  const renderForOutput = (page: ScannedPage) =>
    renderProcessedPage(
      page.originalBlob,
      {
        quad: page.quad,
        rotation: page.rotation,
        cropAspect: page.cropAspect,
        deskewAngle: page.deskewAngle,
        enhancement: page.enhancement,
      },
      PRINT_MAX_DIMENSION
    );

  const handlePrintNow = async () => {
    if (pages.length === 0 || busy) return;
    setTask('print');

    try {
      const sheets: PreparedPrintSheet[] = [];
      for (let i = 0; i < pages.length; i++) {
        setProgress(`Preparing page ${i + 1} of ${pages.length}…`);
        const rendered = await renderForOutput(pages[i]);
        const placement = computePrintPlacement(printSettings, rendered.width, rendered.height);
        sheets.push({
          id: pages[i].id,
          url: URL.createObjectURL(rendered.blob),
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

      onPreparePrintSheets(sheets);

      // Let React mount the sheets, then make sure every image is decoded before printing
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const imgs = Array.from(
        document.querySelectorAll<HTMLImageElement>('#print-sheets-root img')
      );
      await Promise.all(
        imgs.map((img) => (img.decode ? img.decode().catch(() => undefined) : Promise.resolve()))
      );

      setProgress('');
      window.print();
    } catch {
      onNotify("Couldn't prepare the pages for printing.");
    } finally {
      setTask(null);
      setProgress('');
    }
  };

  // Ctrl/Cmd+P from anywhere in the app
  const lastSignalRef = useRef(triggerPrintSignal);
  useEffect(() => {
    if (triggerPrintSignal > 0 && triggerPrintSignal !== lastSignalRef.current) {
      lastSignalRef.current = triggerPrintSignal;
      void handlePrintNow();
    }
  });

  const handleExportPdf = async () => {
    if (pages.length === 0 || busy) return;
    setTask('pdf');
    try {
      const rendered = [];
      for (let i = 0; i < pages.length; i++) {
        setProgress(`Preparing page ${i + 1} of ${pages.length}…`);
        rendered.push(await renderForOutput(pages[i]));
      }
      setProgress('Building PDF…');
      const filename = await exportPagesToPdf(rendered, printSettings);
      onNotify(`Saved ${filename}`);
    } catch {
      onNotify("Couldn't create the PDF.");
    } finally {
      setTask(null);
      setProgress('');
    }
  };

  const handleDownloadImage = async () => {
    const active = pages.find((p) => p.id === selectedPageId) ?? pages[0];
    if (!active || busy) return;
    const index = pages.indexOf(active);
    setTask('image');
    setProgress('Preparing image…');
    try {
      const rendered = await renderForOutput(active);
      downloadBlob(rendered.blob, `scan-page-${index + 1}.png`);
      onNotify(`Saved page ${index + 1} as an image`);
    } catch {
      onNotify("Couldn't save the image.");
    } finally {
      setTask(null);
      setProgress('');
    }
  };

  const fileInput = (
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
  );

  if (pages.length === 0) {
    return (
      <div className="mx-auto max-w-md rounded-3xl border border-stone-200 bg-white px-8 py-12 text-center">
        {fileInput}
        <h2 className="text-lg font-semibold text-stone-900">No pages yet</h2>
        <p className="mt-1.5 text-sm text-stone-500">
          Scan a page with your camera or add photos you already have.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Button variant="primary" onClick={onAddMoreScan}>
            <Camera className="h-4 w-4" />
            Scan a page
          </Button>
          <Button variant="secondary" onClick={() => fileInputRef.current?.click()}>
            <ImagePlus className="h-4 w-4" />
            Add photos
          </Button>
        </div>
      </div>
    );
  }

  const selectedIndex = Math.max(
    0,
    pages.findIndex((p) => p.id === selectedPageId)
  );

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
      {fileInput}

      {/* Pages */}
      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold text-stone-900">Your document</h2>
            <p className="mt-1 text-sm text-stone-500">
              {pages.length} {pages.length === 1 ? 'page' : 'pages'} on{' '}
              {PAPER_DIMENSIONS_MM[printSettings.paperSize].label}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" onClick={onAddMoreScan}>
              <Camera className="h-4 w-4" />
              Scan another page
            </Button>
            <Button variant="ghost" size="sm" onClick={() => fileInputRef.current?.click()}>
              <ImagePlus className="h-4 w-4" />
              Add photos
            </Button>
          </div>
        </div>

        <ol className="grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-3 xl:grid-cols-4">
          {placements.map(({ page, placement }, idx) => {
            const active = page.id === selectedPageId;
            return (
              <li key={page.id} className="flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedPageId(page.id)}
                  aria-label={`Select page ${idx + 1}`}
                  aria-pressed={active}
                  className={`relative block w-full overflow-hidden rounded-md bg-white shadow-sm transition focus-visible:outline-none ${
                    active
                      ? 'ring-2 ring-clay-500 ring-offset-2 ring-offset-paper'
                      : 'ring-1 ring-stone-200 hover:ring-stone-300'
                  }`}
                  style={{
                    aspectRatio: `${placement.paperWidthMm} / ${placement.paperHeightMm}`,
                  }}
                >
                  {previewUrls[page.id] && (
                    <img
                      src={previewUrls[page.id]}
                      alt=""
                      className="absolute"
                      style={{
                        left: pct(placement.drawXMm, placement.paperWidthMm),
                        top: pct(placement.drawYMm, placement.paperHeightMm),
                        width: pct(placement.drawWidthMm, placement.paperWidthMm),
                        height: pct(placement.drawHeightMm, placement.paperHeightMm),
                      }}
                    />
                  )}
                  {printSettings.showPageNumbers && (
                    <span className="pointer-events-none absolute inset-x-0 bottom-[1.2%] text-center text-[7px] text-stone-400">
                      Page {idx + 1} of {pages.length}
                    </span>
                  )}
                </button>
                <div className="flex items-center justify-between gap-1">
                  <span className="pl-0.5 text-sm font-medium text-stone-700">
                    {idx + 1}
                  </span>
                  <div className="-mr-1 flex items-center">
                    <IconButton label="Adjust corners" onClick={() => onEditCrop(page.id)}>
                      <Crop className="h-4 w-4" />
                    </IconButton>
                    <IconButton label="Change look" onClick={() => onEditEnhance(page.id)}>
                      <SlidersHorizontal className="h-4 w-4" />
                    </IconButton>
                    <IconButton
                      label="Move earlier"
                      disabled={idx === 0}
                      onClick={() => onReorderPage(page.id, 'up')}
                      className="hidden sm:inline-flex"
                    >
                      <ArrowLeft className="h-4 w-4" />
                    </IconButton>
                    <IconButton
                      label="Move later"
                      disabled={idx === pages.length - 1}
                      onClick={() => onReorderPage(page.id, 'down')}
                      className="hidden sm:inline-flex"
                    >
                      <ArrowRight className="h-4 w-4" />
                    </IconButton>
                    <IconButton
                      label="Remove page"
                      onClick={() => onDeletePage(page.id)}
                      className="hover:!bg-red-50 hover:!text-red-700"
                    >
                      <Trash2 className="h-4 w-4" />
                    </IconButton>
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      </section>

      {/* Print settings */}
      <aside className="flex flex-col gap-5 self-start rounded-3xl border border-stone-200 bg-white p-5 lg:sticky lg:top-24">
        <div>
          <FieldLabel htmlFor="paper-size">Paper</FieldLabel>
          <select
            id="paper-size"
            value={printSettings.paperSize}
            onChange={(e) =>
              onUpdatePrintSettings({ ...printSettings, paperSize: e.target.value as PaperSize })
            }
            className="h-11 w-full rounded-xl border border-stone-200 bg-white px-3 text-sm text-stone-800 outline-none focus:border-clay-400 focus:ring-2 focus:ring-clay-200"
          >
            {(Object.keys(PAPER_DIMENSIONS_MM) as PaperSize[]).map((size) => (
              <option key={size} value={size}>
                {PAPER_DIMENSIONS_MM[size].label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <FieldLabel>Orientation</FieldLabel>
          <Segmented
            ariaLabel="Orientation"
            value={printSettings.orientation}
            options={ORIENTATION_OPTIONS}
            onChange={(orientation) => onUpdatePrintSettings({ ...printSettings, orientation })}
          />
        </div>

        <div>
          <FieldLabel>Margins</FieldLabel>
          <Segmented
            ariaLabel="Margins"
            value={printSettings.marginMm}
            options={MARGIN_OPTIONS}
            onChange={(marginMm) => onUpdatePrintSettings({ ...printSettings, marginMm })}
          />
        </div>

        <div>
          <FieldLabel>Size on paper</FieldLabel>
          <Segmented
            ariaLabel="Size on paper"
            value={printSettings.fitMode}
            options={FIT_OPTIONS}
            onChange={(fitMode) => onUpdatePrintSettings({ ...printSettings, fitMode })}
          />
          <p className="mt-1.5 text-xs text-stone-400">
            {printSettings.fitMode === 'fit'
              ? 'The whole page is printed. Nothing is cut off.'
              : 'Fills the paper. Edges may be trimmed.'}
          </p>
        </div>

        <label className="flex cursor-pointer items-center justify-between text-sm text-stone-700">
          Page numbers
          <input
            type="checkbox"
            checked={printSettings.showPageNumbers}
            onChange={(e) =>
              onUpdatePrintSettings({ ...printSettings, showPageNumbers: e.target.checked })
            }
            className="h-4 w-4"
          />
        </label>

        <div className="flex flex-col gap-2 border-t border-stone-100 pt-5">
          <Button
            variant="primary"
            size="lg"
            disabled={busy}
            onClick={() => void handlePrintNow()}
          >
            {task === 'print' ? <Spinner className="h-4 w-4" /> : <Printer className="h-4 w-4" />}
            Print
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => void handleExportPdf()}>
            {task === 'pdf' ? <Spinner className="h-4 w-4" /> : <FileDown className="h-4 w-4" />}
            Save as PDF
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void handleDownloadImage()}
          >
            {task === 'image' ? <Spinner className="h-4 w-4" /> : <Download className="h-4 w-4" />}
            Save page {selectedIndex + 1} as image
          </Button>
          <p role="status" className="min-h-5 text-center text-xs text-stone-500">
            {progress}
          </p>
        </div>

        <div className="border-t border-stone-100 pt-4">
          {confirmClear ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm text-stone-600">Remove all pages?</span>
              <div className="flex gap-1">
                <Button variant="ghost" size="sm" onClick={() => setConfirmClear(false)}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  className="!border-red-200 !text-red-700 hover:!bg-red-50"
                  onClick={() => {
                    setConfirmClear(false);
                    onClearAll();
                  }}
                >
                  Remove all
                </Button>
              </div>
            </div>
          ) : (
            <Button
              variant="danger"
              size="sm"
              className="-ml-2"
              onClick={() => setConfirmClear(true)}
            >
              <Trash2 className="h-4 w-4" />
              Start over
            </Button>
          )}
        </div>
      </aside>
    </div>
  );
};
