import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Columns2,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import {
  blobToPixelBuffer,
  pixelBufferToBlob,
} from '../lib/imaging/canvasUtils';
import { enhanceDocument } from '../lib/imaging/enhance';
import {
  deskewBuffer,
  rotateBuffer90,
  warpPerspective,
} from '../lib/imaging/perspective';
import {
  DEFAULT_ENHANCEMENT_OPTIONS,
  type CropAspect,
  type EnhancementOptions,
  type FilterMode,
  type PixelBuffer,
  type Quad,
  type RotationAngle,
} from '../lib/imaging/types';

interface EnhanceStudioProps {
  originalBlob: Blob;
  quad: Quad;
  rotation: RotationAngle;
  cropAspect: CropAspect;
  initialDeskew: number;
  initialEnhancement: EnhancementOptions;
  onBackToCrop: () => void;
  onSavePage: (result: {
    deskewAngle: number;
    enhancement: EnhancementOptions;
    previewBlob: Blob;
    width: number;
    height: number;
  }) => void;
}

const FILTER_CARDS: {
  id: FilterMode;
  title: string;
  desc: string;
  badge: string;
}[] = [
  {
    id: 'print-clean',
    title: 'Print Clean',
    desc: 'Strips shadows, whitens paper, preserves stamps & color',
    badge: 'Recommended',
  },
  {
    id: 'crisp-bw',
    title: 'Crisp B&W',
    desc: 'Laser-grade adaptive black ink on pure white paper',
    badge: 'Text & Forms',
  },
  {
    id: 'grayscale-print',
    title: 'Grayscale Print',
    desc: 'Balanced monochrome tones with clean white background',
    badge: 'Eco Ink',
  },
  {
    id: 'original',
    title: 'Original',
    desc: 'Perspective-corrected raw capture with natural tones',
    badge: 'Raw',
  },
];

export const EnhanceStudio: React.FC<EnhanceStudioProps> = ({
  originalBlob,
  quad,
  rotation,
  cropAspect,
  initialDeskew,
  initialEnhancement,
  onBackToCrop,
  onSavePage,
}) => {
  const warpedBaseRef = useRef<PixelBuffer | null>(null);
  const latestBlobRef = useRef<Blob | null>(null);
  const latestDimsRef = useRef<{ width: number; height: number }>({
    width: 1,
    height: 1,
  });

  const [options, setOptions] = useState<EnhancementOptions>(initialEnhancement);
  const [deskewAngle, setDeskewAngle] = useState<number>(initialDeskew);
  const [beforeUrl, setBeforeUrl] = useState<string>('');
  const [afterUrl, setAfterUrl] = useState<string>('');
  const [compareMode, setCompareMode] = useState(false);
  const [splitPct, setSplitPct] = useState(50);
  const [isWarping, setIsWarping] = useState(true);
  const [isEnhancing, setIsEnhancing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  // Step 1: Perform perspective warp once at preview resolution (1200px)
  useEffect(() => {
    let active = true;
    let prevBeforeUrl = '';
    setIsWarping(true);

    blobToPixelBuffer(originalBlob, 2400)
      .then(async (raw) => {
        if (!active) return;
        const rotated = rotateBuffer90(raw, rotation);
        const warped = warpPerspective(rotated, quad, {
          aspect: cropAspect,
          maxDimension: 1200,
        });
        warpedBaseRef.current = warped;
        const beforeBlob = await pixelBufferToBlob(warped, 'image/jpeg', 0.9);
        if (!active) return;
        prevBeforeUrl = URL.createObjectURL(beforeBlob);
        setBeforeUrl(prevBeforeUrl);
        setIsWarping(false);
      })
      .catch(() => {
        if (active) setIsWarping(false);
      });

    return () => {
      active = false;
      if (prevBeforeUrl) URL.revokeObjectURL(prevBeforeUrl);
    };
  }, [cropAspect, originalBlob, quad, rotation]);

  // Step 2: Re-run enhancement + deskew whenever options change
  useEffect(() => {
    if (isWarping || !warpedBaseRef.current) return;
    let active = true;
    let createdUrl = '';
    setIsEnhancing(true);

    const timer = window.setTimeout(async () => {
      const base = warpedBaseRef.current;
      if (!base || !active) return;

      const deskewed =
        Math.abs(deskewAngle) >= 0.05 ? deskewBuffer(base, deskewAngle) : base;
      const enhanced = enhanceDocument(deskewed, options);
      const blob = await pixelBufferToBlob(enhanced, 'image/png');
      if (!active) return;

      latestBlobRef.current = blob;
      latestDimsRef.current = { width: enhanced.width, height: enhanced.height };
      createdUrl = URL.createObjectURL(blob);
      setAfterUrl((old) => {
        if (old) URL.revokeObjectURL(old);
        return createdUrl;
      });
      setIsEnhancing(false);
    }, 55);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [deskewAngle, isWarping, options]);

  // Cleanup afterUrl on unmount
  useEffect(() => {
    return () => {
      setAfterUrl((old) => {
        if (old) URL.revokeObjectURL(old);
        return '';
      });
    };
  }, []);

  const handleSave = async () => {
    if (!latestBlobRef.current) return;
    setIsSaving(true);
    try {
      onSavePage({
        deskewAngle,
        enhancement: options,
        previewBlob: latestBlobRef.current,
        width: latestDimsRef.current.width,
        height: latestDimsRef.current.height,
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleReset = () => {
    setOptions({ ...DEFAULT_ENHANCEMENT_OPTIONS, filter: options.filter });
    setDeskewAngle(0);
  };

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
      {/* Left/Center Preview Stage */}
      <div className="lg:col-span-8 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800 bg-slate-900/75 px-4 py-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onBackToCrop}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 transition"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Re-Crop
            </button>
            <div>
              <h2 className="text-base font-semibold text-white">
                Print Quality Studio
              </h2>
              <p className="text-xs text-slate-400">
                {isWarping
                  ? 'Rectifying perspective…'
                  : isEnhancing
                    ? 'Applying shadow removal & sharpening…'
                    : 'Clean, structured, print-ready document preview'}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={!beforeUrl || !afterUrl}
            onClick={() => setCompareMode((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition ${
              compareMode
                ? 'border-sky-500/60 bg-sky-500/15 text-sky-300'
                : 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
            }`}
          >
            <Columns2 className="h-3.5 w-3.5" />
            {compareMode ? 'Exit Compare' : 'Before / After'}
          </button>
        </div>

        {/* Document Preview Surface */}
        <div className="relative flex min-h-[440px] h-[64vh] items-center justify-center overflow-hidden rounded-3xl border border-slate-800 bg-slate-950 p-4">
          {isWarping || !afterUrl ? (
            <div className="flex flex-col items-center gap-2 text-sm text-slate-400">
              <Sparkles className="h-6 w-6 animate-spin text-sky-400" />
              <span>Processing print enhancement…</span>
            </div>
          ) : compareMode && beforeUrl ? (
            <div className="relative flex h-full w-full items-center justify-center select-none">
              <div className="relative max-h-full max-w-full overflow-hidden rounded-md shadow-2xl">
                <img
                  src={afterUrl}
                  alt="Enhanced print-ready result"
                  className="block max-h-[58vh] w-auto object-contain"
                />
                <div
                  className="absolute inset-y-0 left-0 overflow-hidden"
                  style={{ width: `${splitPct}%` }}
                >
                  <img
                    src={beforeUrl}
                    alt="Raw warped capture"
                    className="block h-full max-h-[58vh] w-auto max-w-none object-contain"
                  />
                </div>
                {/* Divider line */}
                <div
                  className="pointer-events-none absolute inset-y-0 w-0.5 bg-sky-400 shadow-[0_0_12px_rgba(56,189,248,0.9)]"
                  style={{ left: `${splitPct}%` }}
                />
                <span className="pointer-events-none absolute top-3 left-3 rounded-md bg-slate-950/80 px-2 py-1 text-[11px] font-medium text-slate-200">
                  Raw Warped
                </span>
                <span className="pointer-events-none absolute top-3 right-3 rounded-md bg-sky-500/90 px-2 py-1 text-[11px] font-semibold text-slate-950">
                  Print Output
                </span>
              </div>

              <input
                type="range"
                min={0}
                max={100}
                value={splitPct}
                aria-label="Before and after split position"
                onChange={(e) => setSplitPct(Number(e.target.value))}
                className="absolute bottom-3 left-1/2 w-64 -translate-x-1/2 accent-sky-400"
              />
            </div>
          ) : (
            <img
              src={afterUrl}
              alt="Enhanced document"
              className="max-h-[58vh] w-auto rounded-md object-contain shadow-2xl shadow-black/80"
            />
          )}
        </div>
      </div>

      {/* Right Control Panel */}
      <div className="lg:col-span-4 flex flex-col gap-4 rounded-3xl border border-slate-800 bg-slate-900/75 p-5">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-3">
            Print Filter Preset
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2">
            {FILTER_CARDS.map((card) => {
              const active = options.filter === card.id;
              return (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => setOptions((o) => ({ ...o, filter: card.id }))}
                  className={`flex flex-col items-start rounded-2xl border p-3 text-left transition ${
                    active
                      ? 'border-sky-400 bg-sky-500/15'
                      : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-white">
                      {card.title}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        active
                          ? 'bg-sky-400 text-slate-950'
                          : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {card.badge}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-400">{card.desc}</p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Fine Adjustments */}
        <div className="space-y-3 border-t border-slate-800 pt-4">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Fine Tune
            </span>
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-200 transition"
            >
              <RotateCcw className="h-3 w-3" />
              Reset
            </button>
          </div>

          {options.filter !== 'original' && (
            <label className="block space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-slate-300">Paper Whiteness</span>
                <span className="font-mono text-sky-300">{options.whiteness}</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={options.whiteness}
                onChange={(e) =>
                  setOptions((o) => ({ ...o, whiteness: Number(e.target.value) }))
                }
                className="w-full accent-sky-400"
              />
            </label>
          )}

          <label className="block space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-slate-300">Contrast</span>
              <span className="font-mono text-sky-300">{options.contrast}</span>
            </div>
            <input
              type="range"
              min={-50}
              max={50}
              value={options.contrast}
              onChange={(e) =>
                setOptions((o) => ({ ...o, contrast: Number(e.target.value) }))
              }
              className="w-full accent-sky-400"
            />
          </label>

          <label className="block space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-slate-300">Brightness</span>
              <span className="font-mono text-sky-300">{options.brightness}</span>
            </div>
            <input
              type="range"
              min={-50}
              max={50}
              value={options.brightness}
              onChange={(e) =>
                setOptions((o) => ({ ...o, brightness: Number(e.target.value) }))
              }
              className="w-full accent-sky-400"
            />
          </label>

          <label className="block space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-slate-300">Text Sharpness</span>
              <span className="font-mono text-sky-300">{options.sharpness}</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={options.sharpness}
              onChange={(e) =>
                setOptions((o) => ({ ...o, sharpness: Number(e.target.value) }))
              }
              className="w-full accent-sky-400"
            />
          </label>

          <label className="block space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-slate-300">Fine Deskew</span>
              <span className="font-mono text-sky-300">{deskewAngle.toFixed(1)}°</span>
            </div>
            <input
              type="range"
              min={-5}
              max={5}
              step={0.2}
              value={deskewAngle}
              onChange={(e) => setDeskewAngle(Number(e.target.value))}
              className="w-full accent-sky-400"
            />
          </label>

          {options.filter !== 'original' && (
            <label className="flex items-center justify-between pt-1 cursor-pointer">
              <span className="text-xs text-slate-300">Clean Paper Noise</span>
              <input
                type="checkbox"
                checked={options.denoise}
                onChange={(e) =>
                  setOptions((o) => ({ ...o, denoise: e.target.checked }))
                }
                className="h-4 w-4 accent-sky-400"
              />
            </label>
          )}
        </div>

        <button
          type="button"
          disabled={isWarping || !afterUrl || isSaving}
          onClick={() => void handleSave()}
          className="mt-auto inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-500 px-5 py-3 text-sm font-semibold text-slate-950 shadow-lg shadow-emerald-500/20 hover:bg-emerald-400 disabled:opacity-50 transition"
        >
          <Check className="h-4 w-4" />
          {isSaving ? 'Saving…' : 'Save to Print Queue'}
        </button>
      </div>
    </div>
  );
};
