import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Crop,
  FileText,
  Printer,
  Sliders,
  Trash2,
} from 'lucide-react';
import { CameraCapture } from './components/CameraCapture';
import { CropEditor } from './components/CropEditor';
import { EnhanceStudio } from './components/EnhanceStudio';
import {
  PrintCenter,
  type PreparedPrintSheet,
} from './components/PrintCenter';
import { blobToPixelBuffer } from './lib/imaging/canvasUtils';
import { detectDocumentQuad } from './lib/imaging/detectDocument';
import { renderProcessedPage } from './lib/imaging/renderPage';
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

const STEP_ITEMS: { id: StudioStep; label: string; icon: typeof Camera }[] = [
  { id: 'capture', label: '1. Capture', icon: Camera },
  { id: 'crop', label: '2. Align & Crop', icon: Crop },
  { id: 'enhance', label: '3. Enhance', icon: Sliders },
  { id: 'print', label: '4. Print Queue', icon: Printer },
];

export default function App() {
  const [step, setStep] = useState<StudioStep>('capture');
  const [pages, setPages] = useState<ScannedPage[]>([]);
  const [draft, setDraft] = useState<WorkingDraft | null>(null);
  const [printSettings, setPrintSettings] = useState<PrintSettings>(() =>
    loadPrintSettings(DEFAULT_PRINT_SETTINGS)
  );
  const [toast, setToast] = useState<string>('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [printSheets, setPrintSheets] = useState<PreparedPrintSheet[]>([]);
  const [pageCssSize, setPageCssSize] = useState<string>('210mm 297mm');
  const [triggerPrintSignal, setTriggerPrintSignal] = useState(0);
  const toastTimerRef = useRef<number | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast('');
    }, 3200);
  }, []);

  // Load persisted session from IndexedDB on startup
  useEffect(() => {
    let active = true;
    loadPages().then((loaded) => {
      if (!active || loaded.length === 0) return;
      setPages(loaded);
      notify(`Restored ${loaded.length} scanned page${loaded.length > 1 ? 's' : ''}`);
    });
    return () => {
      active = false;
    };
  }, [notify]);

  const persistPages = useCallback((next: ScannedPage[]) => {
    const normalized = next.map((p, idx) => ({ ...p, order: idx }));
    setPages(normalized);
    void saveAllPages(normalized);
  }, []);

  // Clean up print sheet blob URLs after printing or replacement
  useEffect(() => {
    return () => {
      printSheets.forEach((s) => URL.revokeObjectURL(s.url));
    };
  }, [printSheets]);

  useEffect(() => {
    const onAfterPrint = () => {
      setPrintSheets((prev) => {
        prev.forEach((s) => URL.revokeObjectURL(s.url));
        return [];
      });
    };
    window.addEventListener('afterprint', onAfterPrint);
    return () => window.removeEventListener('afterprint', onAfterPrint);
  }, []);

  // Global Ctrl/Cmd+P shortcut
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
    async (blob: Blob, sourceLabel: string) => {
      const buf = await blobToPixelBuffer(blob, 2400);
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
      notify(
        detection.detected
          ? `${sourceLabel}: document edges auto-detected`
          : `${sourceLabel} loaded — adjust corners if needed`
      );
    },
    [notify]
  );

  const handleUploadFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      const [first, ...rest] = files;
      await openBlobInCrop(first, first.name || 'Uploaded Photo');

      if (rest.length > 0) {
        notify(`Auto-processing ${rest.length} additional page(s)…`);
        const extraPages: ScannedPage[] = [];
        for (const file of rest) {
          const buf = await blobToPixelBuffer(file, 2400);
          const det = detectDocumentQuad(buf);
          const cfg = {
            quad: det.quad,
            rotation: 0 as RotationAngle,
            cropAspect: 'auto' as CropAspect,
            deskewAngle: 0,
            enhancement: { ...DEFAULT_ENHANCEMENT_OPTIONS },
          };
          const rendered = await renderProcessedPage(file, cfg, 1200);
          extraPages.push({
            id: makeId(),
            order: pages.length + extraPages.length,
            createdAt: Date.now(),
            originalBlob: file,
            previewBlob: rendered.blob,
            ...cfg,
            width: rendered.width,
            height: rendered.height,
          });
        }
        persistPages([...pages, ...extraPages]);
        notify(`Added ${extraPages.length} page(s) to Print Queue`);
      }
    },
    [notify, openBlobInCrop, pages, persistPages]
  );

  const handleCropConfirm = (res: {
    quad: Quad;
    rotation: RotationAngle;
    cropAspect: CropAspect;
  }) => {
    if (!draft) return;
    setDraft({
      ...draft,
      quad: res.quad,
      rotation: res.rotation,
      cropAspect: res.cropAspect,
    });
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

    if (draft.id) {
      const updated = pages.map((p) =>
        p.id === draft.id
          ? {
              ...p,
              quad: draft.quad,
              rotation: draft.rotation,
              cropAspect: draft.cropAspect,
              deskewAngle: res.deskewAngle,
              enhancement: res.enhancement,
              previewBlob: res.previewBlob,
              width: res.width,
              height: res.height,
            }
          : p
      );
      persistPages(updated);
      notify('Updated page in Print Queue');
    } else {
      const newPage: ScannedPage = {
        id: makeId(),
        order: pages.length,
        createdAt: Date.now(),
        originalBlob: draft.originalBlob,
        previewBlob: res.previewBlob,
        quad: draft.quad,
        rotation: draft.rotation,
        cropAspect: draft.cropAspect,
        deskewAngle: res.deskewAngle,
        enhancement: res.enhancement,
        width: res.width,
        height: res.height,
      };
      persistPages([...pages, newPage]);
      notify(`Page ${pages.length + 1} added to Print Queue`);
    }

    setDraft(null);
    setStep('print');
  };

  const handleEditCrop = (pageId: string) => {
    const target = pages.find((p) => p.id === pageId);
    if (!target) return;
    setDraft({
      id: target.id,
      originalBlob: target.originalBlob,
      quad: target.quad,
      rotation: target.rotation,
      cropAspect: target.cropAspect,
      deskewAngle: target.deskewAngle,
      enhancement: target.enhancement,
      autoDetected: true,
    });
    setStep('crop');
  };

  const handleEditEnhance = (pageId: string) => {
    const target = pages.find((p) => p.id === pageId);
    if (!target) return;
    setDraft({
      id: target.id,
      originalBlob: target.originalBlob,
      quad: target.quad,
      rotation: target.rotation,
      cropAspect: target.cropAspect,
      deskewAngle: target.deskewAngle,
      enhancement: target.enhancement,
      autoDetected: true,
    });
    setStep('enhance');
  };

  const handleReorderPage = (pageId: string, direction: 'up' | 'down') => {
    const idx = pages.findIndex((p) => p.id === pageId);
    if (idx < 0) return;
    const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= pages.length) return;
    const next = [...pages];
    [next[idx], next[swapIdx]] = [next[swapIdx], next[idx]];
    persistPages(next);
  };

  const handleDuplicatePage = (pageId: string) => {
    const idx = pages.findIndex((p) => p.id === pageId);
    if (idx < 0) return;
    const src = pages[idx];
    const copy: ScannedPage = {
      ...src,
      id: makeId(),
      createdAt: Date.now(),
    };
    const next = [...pages];
    next.splice(idx + 1, 0, copy);
    persistPages(next);
    notify('Duplicated page');
  };

  const handleDeletePage = (pageId: string) => {
    const next = pages.filter((p) => p.id !== pageId);
    persistPages(next);
    notify('Removed page');
  };

  const handleClearSession = () => {
    setPages([]);
    setDraft(null);
    setConfirmClear(false);
    setStep('capture');
    void clearAllPages();
    notify('Cleared scan session');
  };

  return (
    <>
      <div
        id="app-shell"
        className="min-h-screen bg-slate-950 text-slate-100 flex flex-col"
      >
        {/* Top Header */}
        <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-md">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-sky-400 to-indigo-500 text-slate-950 shadow-lg shadow-sky-500/20">
                <Printer className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-base font-bold tracking-tight text-white">
                  CamPrint Studio
                </h1>
                <p className="text-[11px] text-slate-400">
                  Camera Scan → Perspective Clean → Direct Print
                </p>
              </div>
            </div>

            {/* Stepper */}
            <nav className="hidden md:flex items-center gap-1 rounded-2xl border border-slate-800 bg-slate-900/70 p-1">
              {STEP_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = step === item.id;
                const reachable =
                  item.id === 'capture' ||
                  (item.id === 'print' && pages.length > 0) ||
                  ((item.id === 'crop' || item.id === 'enhance') && draft !== null);

                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={!reachable}
                    onClick={() => reachable && setStep(item.id)}
                    className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition ${
                      active
                        ? 'bg-sky-500 text-slate-950 font-semibold'
                        : reachable
                          ? 'text-slate-300 hover:bg-slate-800 hover:text-white'
                          : 'text-slate-600 cursor-not-allowed'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {item.label}
                  </button>
                );
              })}
            </nav>

            <div className="flex items-center gap-2">
              {pages.length > 0 && (
                <button
                  type="button"
                  onClick={() => setStep('print')}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                    step === 'print'
                      ? 'border-emerald-400 bg-emerald-500 text-slate-950'
                      : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                  }`}
                >
                  <FileText className="h-3.5 w-3.5" />
                  Print Queue ({pages.length})
                </button>
              )}

              {pages.length > 0 &&
                (confirmClear ? (
                  <div className="flex items-center gap-1 rounded-xl border border-rose-500/40 bg-rose-950/60 px-2 py-1">
                    <span className="text-[11px] text-rose-200 px-1">Clear all?</span>
                    <button
                      type="button"
                      onClick={handleClearSession}
                      className="rounded-lg bg-rose-500 px-2 py-1 text-[11px] font-semibold text-white hover:bg-rose-400"
                    >
                      Yes
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClear(false)}
                      className="rounded-lg bg-slate-800 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700"
                    >
                      No
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    title="Clear Session"
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-400 hover:border-rose-500/40 hover:text-rose-300 transition"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                ))}
            </div>
          </div>
        </header>

        {/* Main Workspace */}
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-5 sm:px-6">
          {step === 'capture' && (
            <CameraCapture
              onCaptureBlob={(blob, label) => void openBlobInCrop(blob, label)}
              onUploadFiles={(files) => void handleUploadFiles(files)}
              existingPagesCount={pages.length}
              onOpenPrintQueue={() => setStep('print')}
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
                setDraft(null);
                setStep(pages.length > 0 && draft.id ? 'print' : 'capture');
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
              onEditCrop={handleEditCrop}
              onEditEnhance={handleEditEnhance}
              onReorderPage={handleReorderPage}
              onDuplicatePage={handleDuplicatePage}
              onDeletePage={handleDeletePage}
              onPreparePrintSheets={(sheets, size) => {
                setPageCssSize(size);
                setPrintSheets(sheets);
              }}
              onNotify={notify}
              triggerPrintSignal={triggerPrintSignal}
            />
          )}
        </main>

        {/* Toast Notification */}
        {toast && (
          <div className="fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-2xl border border-slate-700 bg-slate-900/95 px-4 py-3 text-xs font-medium text-white shadow-2xl backdrop-blur">
            <CheckCircle2 className="h-4 w-4 text-emerald-400" />
            <span>{toast}</span>
          </div>
        )}
      </div>

      {/* Hidden On-Screen / Full-Page Print Target */}
      <style>{`@media print { @page { size: ${pageCssSize}; margin: 0; } }`}</style>
      <div id="print-sheets-root" aria-hidden="true">
        {printSheets.map((sheet) => (
          <div
            key={sheet.id}
            className="print-sheet"
            style={{
              width: `${sheet.paperWidthMm}mm`,
              height: `${sheet.paperHeightMm}mm`,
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
                  color: '#64748b',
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
