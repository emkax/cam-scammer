import { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, ScanLine } from 'lucide-react';
import { CameraCapture } from './components/CameraCapture';
import { CropEditor } from './components/CropEditor';
import { EnhanceStudio } from './components/EnhanceStudio';
import { PrintCenter, type PreparedPrintSheet } from './components/PrintCenter';
import { Button } from './components/ui';
import { blobToPixelBuffer } from './lib/imaging/canvasUtils';
import { detectDocumentQuad } from './lib/imaging/detectDocument';
import { renderProcessedPage, WORKING_MAX_DIMENSION } from './lib/imaging/renderPage';
import {
  DEFAULT_ENHANCEMENT_OPTIONS,
  DEFAULT_PRINT_SETTINGS,
  type CropAspect,
  type EnhancementOptions,
  type PrintSettings,
  type Quad,
  type RotationAngle,
  type ScannedPage,
} from './lib/imaging/types';
import {
  clearAllPages,
  loadPages,
  loadPrintSettings,
  saveAllPages,
  savePrintSettings,
} from './lib/storage/sessionStore';

type StudioStep = 'capture' | 'crop' | 'enhance' | 'print';

interface WorkingDraft {
  id: string | null;
  originalBlob: Blob;
  quad: Quad;
  rotation: RotationAngle;
  cropAspect: CropAspect;
  deskewAngle: number;
  enhancement: EnhancementOptions;
  autoDetected: boolean;
}

function makeId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `page-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** CSS @page name for a sheet size, so mixed portrait/landscape jobs print on the right paper. */
function pageNameFor(widthMm: number, heightMm: number): string {
  const fmt = (n: number) => n.toFixed(1).replace('.', '_');
  return `sheet-${fmt(widthMm)}x${fmt(heightMm)}`;
}

const STEPS: { id: StudioStep; label: string }[] = [
  { id: 'capture', label: 'Scan' },
  { id: 'crop', label: 'Crop' },
  { id: 'enhance', label: 'Look' },
  { id: 'print', label: 'Print' },
];

export default function App() {
  const [step, setStep] = useState<StudioStep>('capture');
  const [pages, setPages] = useState<ScannedPage[]>([]);
  const pagesRef = useRef<ScannedPage[]>([]);
  const [draft, setDraft] = useState<WorkingDraft | null>(null);
  const [printSettings, setPrintSettings] = useState<PrintSettings>(() =>
    loadPrintSettings(DEFAULT_PRINT_SETTINGS)
  );
  const [toast, setToast] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [printSheets, setPrintSheets] = useState<PreparedPrintSheet[]>([]);
  const [triggerPrintSignal, setTriggerPrintSignal] = useState(0);
  const toastTimerRef = useRef<number | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToast(''), 3200);
  }, []);

  /** Single place that updates, re-numbers and persists the page list. */
  const commitPages = useCallback((next: ScannedPage[]) => {
    const normalized = next.map((p, idx) => ({ ...p, order: idx }));
    pagesRef.current = normalized;
    setPages(normalized);
    void saveAllPages(normalized);
  }, []);

  // Restore the saved session on startup
  useEffect(() => {
    let active = true;
    loadPages().then((loaded) => {
      if (!active || loaded.length === 0 || pagesRef.current.length > 0) return;
      pagesRef.current = loaded;
      setPages(loaded);
      notify(`Welcome back. ${loaded.length} ${loaded.length === 1 ? 'page' : 'pages'} restored`);
    });
    return () => {
      active = false;
    };
  }, [notify]);

  // Release print sheet images after printing or when replaced
  useEffect(() => {
    return () => {
      printSheets.forEach((s) => URL.revokeObjectURL(s.url));
    };
  }, [printSheets]);

  useEffect(() => {
    const onAfterPrint = () => setPrintSheets([]);
    window.addEventListener('afterprint', onAfterPrint);
    return () => window.removeEventListener('afterprint', onAfterPrint);
  }, []);

  // Ctrl/Cmd+P prints the document from anywhere
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p' && pages.length > 0) {
        e.preventDefault();
        setStep('print');
        window.setTimeout(() => setTriggerPrintSignal((n) => n + 1), 80);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pages.length]);

  const openBlobInCrop = useCallback(
    async (blob: Blob) => {
      setBusy(true);
      try {
        const buf = await blobToPixelBuffer(blob, WORKING_MAX_DIMENSION);
        const detection = detectDocumentQuad(buf);
        setDraft({
          id: null,
          originalBlob: blob,
          quad: detection.quad,
          rotation: 0,
          cropAspect: 'auto',
          deskewAngle: 0,
          enhancement: { ...DEFAULT_ENHANCEMENT_OPTIONS },
          autoDetected: detection.detected,
        });
        setStep('crop');
      } catch {
        notify("That image couldn't be opened. Try a JPEG or PNG.");
      } finally {
        setBusy(false);
      }
    },
    [notify]
  );

  const handleUploadFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      if (files.length === 1) {
        await openBlobInCrop(files[0]);
        return;
      }

      // Several photos: process them in order and add them straight to the document
      setBusy(true);
      let added = 0;
      let failed = 0;
      try {
        for (const file of files) {
          notify(`Adding page ${added + failed + 1} of ${files.length}…`);
          try {
            const buf = await blobToPixelBuffer(file, WORKING_MAX_DIMENSION);
            const det = detectDocumentQuad(buf);
            const cfg = {
              quad: det.quad,
              rotation: 0 as RotationAngle,
              cropAspect: 'auto' as CropAspect,
              deskewAngle: 0,
              enhancement: { ...DEFAULT_ENHANCEMENT_OPTIONS },
            };
            const rendered = await renderProcessedPage(file, cfg, 1200);
            commitPages([
              ...pagesRef.current,
              {
                id: makeId(),
                order: pagesRef.current.length,
                createdAt: Date.now(),
                originalBlob: file,
                previewBlob: rendered.blob,
                ...cfg,
                width: rendered.width,
                height: rendered.height,
              },
            ]);
            added++;
          } catch {
            failed++;
          }
        }
      } finally {
        setBusy(false);
      }
      setDraft(null);
      setStep('print');
      notify(
        failed > 0
          ? `Added ${added} ${added === 1 ? 'page' : 'pages'}. ${failed} couldn't be opened`
          : `Added ${added} pages. Select a page to adjust it`
      );
    },
    [commitPages, notify, openBlobInCrop]
  );

  const handleCropConfirm = (res: { quad: Quad; rotation: RotationAngle; cropAspect: CropAspect }) => {
    if (!draft) return;
    setDraft({ ...draft, ...res });
    setStep('enhance');
  };

  const handleSaveEnhancedPage = (res: {
    deskewAngle: number;
    enhancement: EnhancementOptions;
    previewBlob: Blob;
    width: number;
    height: number;
  }) => {
    if (!draft) return;
    const current = pagesRef.current;

    if (draft.id && current.some((p) => p.id === draft.id)) {
      commitPages(
        current.map((p) =>
          p.id === draft.id
            ? {
                ...p,
                quad: draft.quad,
                rotation: draft.rotation,
                cropAspect: draft.cropAspect,
                ...res,
              }
            : p
        )
      );
      notify('Page updated');
    } else {
      commitPages([
        ...current,
        {
          id: makeId(),
          order: current.length,
          createdAt: Date.now(),
          originalBlob: draft.originalBlob,
          quad: draft.quad,
          rotation: draft.rotation,
          cropAspect: draft.cropAspect,
          ...res,
        },
      ]);
      notify(`Page ${current.length + 1} added`);
    }

    setDraft(null);
    setStep('print');
  };

  const editPage = (pageId: string, target: 'crop' | 'enhance') => {
    const page = pagesRef.current.find((p) => p.id === pageId);
    if (!page) return;
    setDraft({
      id: page.id,
      originalBlob: page.originalBlob,
      quad: page.quad,
      rotation: page.rotation,
      cropAspect: page.cropAspect,
      deskewAngle: page.deskewAngle,
      enhancement: page.enhancement,
      autoDetected: true,
    });
    setStep(target);
  };

  const handleReorderPage = (pageId: string, direction: 'up' | 'down') => {
    const current = pagesRef.current;
    const idx = current.findIndex((p) => p.id === pageId);
    const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (idx < 0 || swapIdx < 0 || swapIdx >= current.length) return;
    const next = [...current];
    [next[idx], next[swapIdx]] = [next[swapIdx], next[idx]];
    commitPages(next);
  };

  const handleDeletePage = (pageId: string) => {
    commitPages(pagesRef.current.filter((p) => p.id !== pageId));
    notify('Page removed');
  };

  const handleClearSession = () => {
    pagesRef.current = [];
    setPages([]);
    setDraft(null);
    setStep('capture');
    void clearAllPages();
    notify('All pages removed');
  };

  const isReachable = (id: StudioStep) =>
    id === 'capture' ||
    (id === 'print' && pages.length > 0) ||
    ((id === 'crop' || id === 'enhance') && draft !== null);

  const sheetSizes = Array.from(
    new Map(
      printSheets.map((s) => [pageNameFor(s.paperWidthMm, s.paperHeightMm), s] as const)
    ).entries()
  );
  const firstSheet = printSheets[0];

  return (
    <>
      <div id="app-shell" className="flex min-h-screen flex-col bg-paper text-stone-800">
        <header className="sticky top-0 z-30 border-b border-stone-200/70 bg-paper/90 backdrop-blur">
          <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
            <div className="flex items-center gap-2.5">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-clay-600 text-white">
                <ScanLine className="h-4 w-4" />
              </span>
              <h1 className="text-base font-semibold tracking-tight text-stone-900">CamPrint</h1>
            </div>

            <nav aria-label="Steps" className="hidden items-center gap-1 sm:flex">
              {STEPS.map((item, i) => {
                const active = step === item.id;
                const reachable = isReachable(item.id);
                return (
                  <div key={item.id} className="flex items-center gap-1">
                    {i > 0 && <span className="h-px w-5 bg-stone-300" aria-hidden="true" />}
                    <button
                      type="button"
                      disabled={!reachable}
                      aria-current={active ? 'step' : undefined}
                      onClick={() => setStep(item.id)}
                      className={`flex items-center gap-2 rounded-full px-2.5 py-1 text-sm transition-colors ${
                        active
                          ? 'bg-white font-medium text-stone-900 shadow-sm ring-1 ring-stone-200'
                          : reachable
                            ? 'text-stone-600 hover:text-stone-900'
                            : 'cursor-default text-stone-400'
                      }`}
                    >
                      <span
                        className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-semibold ${
                          active ? 'bg-clay-600 text-white' : 'bg-stone-200 text-stone-600'
                        }`}
                      >
                        {i + 1}
                      </span>
                      {item.label}
                    </button>
                  </div>
                );
              })}
            </nav>

            <div className="flex min-w-[5rem] justify-end">
              {pages.length > 0 && step !== 'print' && (
                <Button variant="secondary" size="sm" onClick={() => setStep('print')}>
                  <FileText className="h-4 w-4" />
                  <span>
                    {pages.length}
                    <span className="hidden sm:inline"> {pages.length === 1 ? 'page' : 'pages'}</span>
                  </span>
                </Button>
              )}
            </div>
          </div>
          <p className="px-4 pb-2 text-center text-xs text-stone-500 sm:hidden">
            Step {STEPS.findIndex((s) => s.id === step) + 1} of 4 ·{' '}
            {STEPS.find((s) => s.id === step)?.label}
          </p>
        </header>

        <main className="w-full flex-1 px-4 py-6 sm:px-6 sm:py-8">
          {step === 'capture' && (
            <CameraCapture
              onCaptureBlob={(blob) => void openBlobInCrop(blob)}
              onUploadFiles={(files) => void handleUploadFiles(files)}
              existingPagesCount={pages.length}
              onOpenPrintQueue={() => setStep('print')}
              busy={busy}
            />
          )}

          {step === 'crop' && draft && (
            <CropEditor
              originalBlob={draft.originalBlob}
              initialQuad={draft.quad}
              initialRotation={draft.rotation}
              initialAspect={draft.cropAspect}
              autoDetected={draft.autoDetected}
              onCancel={() => {
                const wasEditing = draft.id !== null;
                setDraft(null);
                setStep(wasEditing && pages.length > 0 ? 'print' : 'capture');
              }}
              onConfirm={handleCropConfirm}
            />
          )}

          {step === 'enhance' && draft && (
            <EnhanceStudio
              originalBlob={draft.originalBlob}
              quad={draft.quad}
              rotation={draft.rotation}
              cropAspect={draft.cropAspect}
              initialDeskew={draft.deskewAngle}
              initialEnhancement={draft.enhancement}
              isEditing={draft.id !== null}
              onBackToCrop={() => setStep('crop')}
              onSavePage={handleSaveEnhancedPage}
            />
          )}

          {step === 'print' && (
            <PrintCenter
              pages={pages}
              printSettings={printSettings}
              onUpdatePrintSettings={(next) => {
                setPrintSettings(next);
                savePrintSettings(next);
              }}
              onAddMoreScan={() => setStep('capture')}
              onUploadMore={(files) => void handleUploadFiles(files)}
              onEditCrop={(id) => editPage(id, 'crop')}
              onEditEnhance={(id) => editPage(id, 'enhance')}
              onReorderPage={handleReorderPage}
              onDeletePage={handleDeletePage}
              onClearAll={handleClearSession}
              onPreparePrintSheets={setPrintSheets}
              onNotify={notify}
              triggerPrintSignal={triggerPrintSignal}
            />
          )}
        </main>

        {toast && (
          <div
            role="status"
            className="fixed inset-x-0 bottom-6 z-50 flex justify-center px-4"
          >
            <div className="rounded-full bg-stone-900 px-4 py-2.5 text-sm text-white shadow-lg">
              {toast}
            </div>
          </div>
        )}

        {step === 'print' && busy && (
          <div className="fixed inset-0 z-40 flex items-center justify-center bg-paper/70 backdrop-blur-sm">
            <p className="rounded-full bg-white px-4 py-2 text-sm text-stone-700 shadow">
              Adding pages…
            </p>
          </div>
        )}
      </div>

      {/* Off-screen print target: one sheet per page at exact paper size */}
      <style>{`@media print {
  @page { size: ${firstSheet ? `${firstSheet.paperWidthMm}mm ${firstSheet.paperHeightMm}mm` : 'auto'}; margin: 0; }
${sheetSizes
  .map(([name, s]) => `  @page ${name} { size: ${s.paperWidthMm}mm ${s.paperHeightMm}mm; margin: 0; }`)
  .join('\n')}
}`}</style>
      <div id="print-sheets-root" aria-hidden="true">
        {printSheets.map((sheet) => (
          <div
            key={sheet.id}
            className="print-sheet"
            style={{
              width: `${sheet.paperWidthMm}mm`,
              height: `${sheet.paperHeightMm}mm`,
              page: pageNameFor(sheet.paperWidthMm, sheet.paperHeightMm),
            }}
          >
            <img
              src={sheet.url}
              alt=""
              style={{
                position: 'absolute',
                left: `${sheet.drawXMm}mm`,
                top: `${sheet.drawYMm}mm`,
                width: `${sheet.drawWidthMm}mm`,
                height: `${sheet.drawHeightMm}mm`,
                display: 'block',
              }}
            />
            {sheet.pageNumberText && (
              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  right: 0,
                  bottom: '3mm',
                  textAlign: 'center',
                  fontSize: '8.5pt',
                  color: '#78716c',
                  fontFamily: 'system-ui, sans-serif',
                }}
              >
                {sheet.pageNumberText}
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  );
}
