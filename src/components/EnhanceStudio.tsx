import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, ChevronDown, Eye, RotateCcw } from 'lucide-react';
import { downscaleBuffer, pixelBufferToBlob } from '../lib/imaging/canvasUtils';
import { enhanceDocument } from '../lib/imaging/enhance';
import { deskewBuffer } from '../lib/imaging/perspective';
import { warpPage } from '../lib/imaging/renderPage';
import {
  DEFAULT_ENHANCEMENT_OPTIONS,
  type CropAspect,
  type EnhancementOptions,
  type FilterMode,
  type PixelBuffer,
  type Quad,
  type RotationAngle,
} from '../lib/imaging/types';
import { Button, Spinner } from './ui';

interface EnhanceStudioProps {
  originalBlob: Blob;
  quad: Quad;
  rotation: RotationAngle;
  cropAspect: CropAspect;
  initialDeskew: number;
  initialEnhancement: EnhancementOptions;
  isEditing: boolean;
  onBackToCrop: () => void;
  onSavePage: (result: {
    deskewAngle: number;
    enhancement: EnhancementOptions;
    previewBlob: Blob;
    width: number;
    height: number;
  }) => void;
}

const LOOKS: { id: FilterMode; title: string; desc: string }[] = [
  { id: 'print-clean', title: 'Clean', desc: 'White paper, sharp text, colour kept' },
  { id: 'crisp-bw', title: 'Black & white', desc: 'Best for text and forms' },
  { id: 'grayscale-print', title: 'Grayscale', desc: 'No colour ink needed' },
  { id: 'original', title: 'Original', desc: 'Straightened photo only' },
];

/** Preview resolution; the final print is re-rendered from the original photo. */
const PREVIEW_MAX_DIMENSION = 1200;

const Slider: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  display?: string;
  onChange: (v: number) => void;
}> = ({ label, value, min, max, step = 1, display, onChange }) => (
  <label className="block">
    <span className="mb-1 flex items-center justify-between text-sm">
      <span className="text-stone-700">{label}</span>
      <span className="tabular-nums text-stone-400">{display ?? value}</span>
    </span>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      className="w-full"
    />
  </label>
);

export const EnhanceStudio: React.FC<EnhanceStudioProps> = ({
  originalBlob,
  quad,
  rotation,
  cropAspect,
  initialDeskew,
  initialEnhancement,
  isEditing,
  onBackToCrop,
  onSavePage,
}) => {
  const warpedBaseRef = useRef<PixelBuffer | null>(null);
  const latestBlobRef = useRef<Blob | null>(null);
  const latestDimsRef = useRef<{ width: number; height: number }>({ width: 1, height: 1 });

  const [options, setOptions] = useState<EnhancementOptions>(initialEnhancement);
  const [deskewAngle, setDeskewAngle] = useState<number>(initialDeskew);
  const [beforeUrl, setBeforeUrl] = useState<string>('');
  const [afterUrl, setAfterUrl] = useState<string>('');
  const [thumbUrls, setThumbUrls] = useState<Partial<Record<FilterMode, string>>>({});
  const [showOriginal, setShowOriginal] = useState(false);
  const [showFineTune, setShowFineTune] = useState(false);
  const [isWarping, setIsWarping] = useState(true);
  const [isEnhancing, setIsEnhancing] = useState(false);
  const [warpError, setWarpError] = useState(false);

  // Step 1: flatten the page once at preview resolution, plus small previews of each look
  useEffect(() => {
    let active = true;
    const created: string[] = [];
    setIsWarping(true);
    setWarpError(false);

    warpPage(originalBlob, { quad, rotation, cropAspect }, PREVIEW_MAX_DIMENSION)
      .then(async (warped) => {
        if (!active) return;
        warpedBaseRef.current = warped;
        const beforeBlob = await pixelBufferToBlob(warped, 'image/jpeg', 0.9);
        if (!active) return;
        const before = URL.createObjectURL(beforeBlob);
        created.push(before);
        setBeforeUrl(before);
        setIsWarping(false);

        const { buffer: small } = downscaleBuffer(warped, 260);
        const thumbs: Partial<Record<FilterMode, string>> = {};
        for (const look of LOOKS) {
          const out = enhanceDocument(small, { ...DEFAULT_ENHANCEMENT_OPTIONS, filter: look.id });
          const blob = await pixelBufferToBlob(out, 'image/jpeg', 0.85);
          if (!active) return;
          const url = URL.createObjectURL(blob);
          created.push(url);
          thumbs[look.id] = url;
        }
        setThumbUrls(thumbs);
      })
      .catch(() => {
        if (active) {
          setIsWarping(false);
          setWarpError(true);
        }
      });

    return () => {
      active = false;
      created.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [cropAspect, originalBlob, quad, rotation]);

  // Step 2: re-run cleanup and straightening whenever the settings change
  useEffect(() => {
    if (isWarping || !warpedBaseRef.current) return;
    let active = true;
    setIsEnhancing(true);

    const timer = window.setTimeout(async () => {
      const base = warpedBaseRef.current;
      if (!base || !active) return;

      const deskewed = Math.abs(deskewAngle) >= 0.05 ? deskewBuffer(base, deskewAngle) : base;
      const enhanced = enhanceDocument(deskewed, options);
      const blob = await pixelBufferToBlob(enhanced, 'image/png');
      if (!active) return;

      latestBlobRef.current = blob;
      latestDimsRef.current = { width: enhanced.width, height: enhanced.height };
      const url = URL.createObjectURL(blob);
      setAfterUrl((old) => {
        if (old) URL.revokeObjectURL(old);
        return url;
      });
      setIsEnhancing(false);
    }, 60);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [deskewAngle, isWarping, options]);

  // Release the last preview on unmount
  const afterUrlRef = useRef('');
  afterUrlRef.current = afterUrl;
  useEffect(() => () => {
    if (afterUrlRef.current) URL.revokeObjectURL(afterUrlRef.current);
  }, []);

  const handleSave = () => {
    if (!latestBlobRef.current) return;
    onSavePage({
      deskewAngle,
      enhancement: options,
      previewBlob: latestBlobRef.current,
      width: latestDimsRef.current.width,
      height: latestDimsRef.current.height,
    });
  };

  const handleReset = () => {
    setOptions({ ...DEFAULT_ENHANCEMENT_OPTIONS, filter: options.filter });
    setDeskewAngle(0);
  };

  const set = <K extends keyof EnhancementOptions>(key: K, value: EnhancementOptions[K]) =>
    setOptions((o) => ({ ...o, [key]: value }));

  const shownUrl = showOriginal && beforeUrl ? beforeUrl : afterUrl;
  const ready = !isWarping && Boolean(afterUrl);
  const isOriginal = options.filter === 'original';

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
      {/* Preview */}
      <div className="flex flex-col gap-3">
        <div>
          <h2 className="text-xl font-semibold text-stone-900">Choose a look</h2>
          <p className="mt-1 text-sm text-stone-500">
            {isWarping
              ? 'Straightening the page…'
              : isEnhancing
                ? 'Updating preview…'
                : 'This is how the page will print.'}
          </p>
        </div>

        <div className="relative flex h-[62vh] min-h-[380px] items-center justify-center overflow-hidden rounded-3xl bg-stone-200/70 p-4 sm:p-6">
          {warpError ? (
            <p className="max-w-xs text-center text-sm text-stone-600">
              This crop couldn't be processed. Go back and adjust the corners.
            </p>
          ) : !ready ? (
            <div className="flex flex-col items-center gap-3 text-sm text-stone-500">
              <Spinner className="h-6 w-6 text-clay-500" />
              Preparing preview…
            </div>
          ) : (
            <>
              <img
                src={shownUrl}
                alt={showOriginal ? 'Page before cleanup' : 'Cleaned-up page'}
                className="max-h-full max-w-full rounded-sm bg-white object-contain shadow-lg shadow-stone-900/15"
              />
              {showOriginal && (
                <span className="pointer-events-none absolute left-1/2 top-4 -translate-x-1/2 rounded-full bg-stone-900/70 px-3 py-1 text-xs text-white">
                  Before cleanup
                </span>
              )}
              {isEnhancing && (
                <span className="absolute right-4 top-4 text-stone-500">
                  <Spinner className="h-4 w-4" />
                </span>
              )}
            </>
          )}
        </div>

        <div className="flex justify-center">
          <Button
            variant="ghost"
            size="sm"
            disabled={!ready}
            onPointerDown={() => setShowOriginal(true)}
            onPointerUp={() => setShowOriginal(false)}
            onPointerLeave={() => setShowOriginal(false)}
            onPointerCancel={() => setShowOriginal(false)}
            onKeyDown={(e) => {
              if (e.key === ' ' || e.key === 'Enter') setShowOriginal(true);
            }}
            onKeyUp={() => setShowOriginal(false)}
            onContextMenu={(e) => e.preventDefault()}
            className="select-none"
          >
            <Eye className="h-4 w-4" />
            Hold to compare with the photo
          </Button>
        </div>
      </div>

      {/* Controls */}
      <div className="flex flex-col gap-5 lg:pt-[3.75rem]">
        <div className="grid grid-cols-2 gap-3" role="radiogroup" aria-label="Look">
          {LOOKS.map((look) => {
            const active = options.filter === look.id;
            return (
              <button
                key={look.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => set('filter', look.id)}
                className={`group flex flex-col overflow-hidden rounded-2xl border bg-white text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-clay-500/60 ${
                  active
                    ? 'border-clay-500 ring-2 ring-clay-200'
                    : 'border-stone-200 hover:border-stone-300'
                }`}
              >
                <div className="flex h-24 items-center justify-center bg-stone-100 p-2">
                  {thumbUrls[look.id] ? (
                    <img
                      src={thumbUrls[look.id]}
                      alt=""
                      className="max-h-full max-w-full object-contain shadow-sm"
                    />
                  ) : (
                    <span className="h-16 w-12 rounded-sm bg-stone-200" />
                  )}
                </div>
                <div className="px-3 py-2">
                  <span className="flex items-center gap-1.5 text-sm font-medium text-stone-900">
                    {look.title}
                    {active && <Check className="h-3.5 w-3.5 text-clay-600" />}
                  </span>
                  <span className="block text-xs leading-snug text-stone-500">{look.desc}</span>
                </div>
              </button>
            );
          })}
        </div>

        <div className="rounded-2xl border border-stone-200 bg-white">
          <button
            type="button"
            onClick={() => setShowFineTune((v) => !v)}
            aria-expanded={showFineTune}
            className="flex w-full items-center justify-between px-4 py-3 text-sm font-medium text-stone-800"
          >
            Fine-tune
            <ChevronDown
              className={`h-4 w-4 text-stone-400 transition-transform ${showFineTune ? 'rotate-180' : ''}`}
            />
          </button>
          {showFineTune && (
            <div className="space-y-4 border-t border-stone-100 px-4 pb-4 pt-3">
              <Slider
                label="Brightness"
                value={options.brightness}
                min={-50}
                max={50}
                onChange={(v) => set('brightness', v)}
              />
              <Slider
                label="Contrast"
                value={options.contrast}
                min={-50}
                max={50}
                onChange={(v) => set('contrast', v)}
              />
              {!isOriginal && (
                <Slider
                  label="Paper whiteness"
                  value={options.whiteness}
                  min={0}
                  max={100}
                  onChange={(v) => set('whiteness', v)}
                />
              )}
              <Slider
                label="Sharpness"
                value={options.sharpness}
                min={0}
                max={100}
                onChange={(v) => set('sharpness', v)}
              />
              <Slider
                label="Straighten"
                value={deskewAngle}
                min={-5}
                max={5}
                step={0.1}
                display={`${deskewAngle.toFixed(1)}°`}
                onChange={setDeskewAngle}
              />
              {!isOriginal && (
                <label className="flex cursor-pointer items-center justify-between text-sm text-stone-700">
                  Reduce grain
                  <input
                    type="checkbox"
                    checked={options.denoise}
                    onChange={(e) => set('denoise', e.target.checked)}
                    className="h-4 w-4"
                  />
                </label>
              )}
              <Button variant="ghost" size="sm" onClick={handleReset} className="-ml-2">
                <RotateCcw className="h-3.5 w-3.5" />
                Reset adjustments
              </Button>
            </div>
          )}
        </div>

        <div className="mt-auto flex flex-col gap-2">
          <Button
            variant="primary"
            size="lg"
            disabled={!ready || isEnhancing}
            onClick={handleSave}
          >
            <Check className="h-4 w-4" />
            {isEditing ? 'Save changes' : 'Add to document'}
          </Button>
          <Button variant="ghost" onClick={onBackToCrop}>
            <ArrowLeft className="h-4 w-4" />
            Back to corners
          </Button>
        </div>
      </div>
    </div>
  );
};
