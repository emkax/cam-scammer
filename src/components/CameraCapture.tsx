import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CameraOff,
  ChevronRight,
  Flashlight,
  FlashlightOff,
  ImagePlus,
  RefreshCw,
  SwitchCamera,
} from 'lucide-react';
import { canvasToBlob, canvasToBuffer } from '../lib/imaging/canvasUtils';
import { detectDocumentQuad } from '../lib/imaging/detectDocument';
import { createSampleDocumentBlob } from '../lib/imaging/sampleDocument';
import type { Quad } from '../lib/imaging/types';
import { Button, IconButton, Spinner } from './ui';

interface CameraCaptureProps {
  onCaptureBlob: (blob: Blob, sourceLabel: string) => void;
  onUploadFiles: (files: File[]) => void;
  existingPagesCount: number;
  onOpenPrintQueue: () => void;
  busy?: boolean;
}

type ImageCaptureCtor = new (track: MediaStreamTrack) => {
  takePhoto: () => Promise<Blob>;
};

/**
 * Video streams are usually limited to ~2 MP. Where the browser supports it,
 * ask the camera for a full-resolution still instead, which keeps small print
 * legible. Returns null when unsupported, slow, or not actually sharper.
 */
async function takeFullResolutionPhoto(
  track: MediaStreamTrack,
  videoPixels: number
): Promise<Blob | null> {
  const Ctor = (window as unknown as { ImageCapture?: ImageCaptureCtor }).ImageCapture;
  if (!Ctor || typeof createImageBitmap !== 'function') return null;
  try {
    const capture = new Ctor(track);
    const photo = await Promise.race([
      capture.takePhoto(),
      new Promise<never>((_, reject) =>
        window.setTimeout(() => reject(new Error('takePhoto timed out')), 4000)
      ),
    ]);
    if (!photo || photo.size === 0) return null;
    const bitmap = await createImageBitmap(photo);
    const pixels = bitmap.width * bitmap.height;
    bitmap.close();
    return pixels > videoPixels * 1.2 ? photo : null;
  } catch {
    return null;
  }
}

export const CameraCapture: React.FC<CameraCaptureProps> = ({
  onCaptureBlob,
  onUploadFiles,
  existingPagesCount,
  onOpenPrintQueue,
  busy = false,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const smoothedQuadRef = useRef<Quad | null>(null);

  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [cameraState, setCameraState] = useState<
    'starting' | 'ready' | 'unavailable' | 'denied'
  >('starting');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [liveQuad, setLiveQuad] = useState<Quad | null>(null);
  const [videoDims, setVideoDims] = useState<{ w: number; h: number }>({
    w: 1280,
    h: 960,
  });
  const [isFlashing, setIsFlashing] = useState(false);
  const [isCapturing, setIsCapturing] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isGeneratingSample, setIsGeneratingSample] = useState(false);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setTorchOn(false);
    setTorchSupported(false);
  }, []);

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      setDevices(all.filter((d) => d.kind === 'videoinput'));
    } catch {
      // Ignore device enumeration errors
    }
  }, []);

  const startCamera = useCallback(
    async (deviceId?: string) => {
      stopStream();
      setCameraState('starting');
      setLiveQuad(null);
      smoothedQuadRef.current = null;

      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraState('unavailable');
        return;
      }

      const preferredConstraints: MediaStreamConstraints = {
        audio: false,
        video: deviceId
          ? {
              deviceId: { exact: deviceId },
              width: { ideal: 3840 },
              height: { ideal: 2880 },
            }
          : {
              facingMode: { ideal: 'environment' },
              width: { ideal: 3840 },
              height: { ideal: 2880 },
            },
      };

      let stream: MediaStream | null = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia(preferredConstraints);
      } catch (err) {
        // Fall back to a generic camera request if the ideal constraints fail
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
        } catch (fallbackErr) {
          const e = fallbackErr instanceof DOMException ? fallbackErr : err;
          setCameraState(
            e instanceof DOMException &&
              (e.name === 'NotAllowedError' || e.name === 'PermissionDeniedError')
              ? 'denied'
              : 'unavailable'
          );
          return;
        }
      }

      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      if (track) {
        const settings = track.getSettings();
        if (settings.deviceId) {
          setSelectedDeviceId(settings.deviceId);
        }
        try {
          const caps = track.getCapabilities?.() as
            | (MediaTrackCapabilities & { torch?: boolean })
            | undefined;
          setTorchSupported(Boolean(caps?.torch));
        } catch {
          setTorchSupported(false);
        }
      }

      await refreshDevices();

      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        try {
          await video.play();
        } catch {
          // Autoplay might resolve on loadedmetadata
        }
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          setVideoDims({ w: video.videoWidth, h: video.videoHeight });
        }
      }
      setCameraState('ready');
    },
    [refreshDevices, stopStream]
  );

  useEffect(() => {
    void startCamera();
    return () => {
      stopStream();
    };
  }, [startCamera, stopStream]);

  // Live page outline (~3 times per second)
  useEffect(() => {
    if (cameraState !== 'ready') {
      setLiveQuad(null);
      smoothedQuadRef.current = null;
      return;
    }

    let cancelled = false;
    const timer = window.setInterval(() => {
      if (cancelled) return;
      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0) return;

      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (vw !== videoDims.w || vh !== videoDims.h) {
        setVideoDims({ w: vw, h: vh });
      }

      const scale = Math.min(1, 360 / Math.max(vw, vh));
      const sw = Math.max(32, Math.round(vw * scale));
      const sh = Math.max(32, Math.round(vh * scale));

      let canvas = previewCanvasRef.current;
      if (!canvas) {
        canvas = document.createElement('canvas');
        previewCanvasRef.current = canvas;
      }
      if (canvas.width !== sw || canvas.height !== sh) {
        canvas.width = sw;
        canvas.height = sh;
      }
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;

      ctx.drawImage(video, 0, 0, sw, sh);
      const result = detectDocumentQuad(canvasToBuffer(canvas));

      if (!result.detected) {
        smoothedQuadRef.current = null;
        setLiveQuad(null);
        return;
      }

      const sx = vw / sw;
      const sy = vh / sh;
      const rawQuad = result.quad.map((p) => ({
        x: (p.x + 0.5) * sx - 0.5,
        y: (p.y + 0.5) * sy - 0.5,
      })) as Quad;

      const prev = smoothedQuadRef.current;
      const alpha = 0.4;
      const next = prev
        ? (prev.map((p, i) => ({
            x: p.x * (1 - alpha) + rawQuad[i].x * alpha,
            y: p.y * (1 - alpha) + rawQuad[i].y * alpha,
          })) as Quad)
        : rawQuad;
      smoothedQuadRef.current = next;
      setLiveQuad(next);
    }, 320);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [cameraState, videoDims.h, videoDims.w]);

  const handleToggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  };

  const handleCapture = useCallback(async () => {
    const video = videoRef.current;
    if (!video || cameraState !== 'ready' || video.videoWidth === 0 || isCapturing) return;

    setIsCapturing(true);
    setIsFlashing(true);
    window.setTimeout(() => setIsFlashing(false), 160);

    try {
      // Grab the current frame first so the shot matches what the user framed
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const frameBlob = await canvasToBlob(canvas, 'image/jpeg', 0.95);

      const track = streamRef.current?.getVideoTracks()[0];
      const still = track
        ? await takeFullResolutionPhoto(track, canvas.width * canvas.height)
        : null;
      onCaptureBlob(still ?? frameBlob, 'Photo');
    } finally {
      setIsCapturing(false);
    }
  }, [cameraState, isCapturing, onCaptureBlob]);

  // Space bar takes a photo when the camera is live
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && cameraState === 'ready') {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON') {
          return;
        }
        e.preventDefault();
        void handleCapture();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cameraState, handleCapture]);

  const handleTrySample = async () => {
    setIsGeneratingSample(true);
    try {
      const blob = await createSampleDocumentBlob();
      onCaptureBlob(blob, 'Sample page');
    } finally {
      setIsGeneratingSample(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const files = Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith('image/'));
    if (files.length > 0) {
      onUploadFiles(files);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    if (files.length > 0) {
      onUploadFiles(files);
    }
    e.target.value = '';
  };

  const handleCycleCamera = () => {
    if (devices.length < 2) return;
    const idx = devices.findIndex((d) => d.deviceId === selectedDeviceId);
    const next = devices[(idx + 1) % devices.length];
    if (next) {
      void startCamera(next.deviceId);
    }
  };

  const ready = cameraState === 'ready';
  const working = busy || isCapturing;
  const strokeW = Math.max(3, videoDims.w * 0.004);

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-5">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={handleFileChange}
        className="hidden"
      />

      <div>
        <h2 className="text-xl font-semibold text-stone-900">Scan a page</h2>
        <p className="mt-1 text-sm text-stone-500">
          Lay the page on a darker surface, hold your phone flat above it, and keep all four
          corners in view.
        </p>
      </div>

      {/* Camera viewport (also a drop target for photos) */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        className={`relative flex min-h-[340px] items-center justify-center overflow-hidden rounded-3xl shadow-sm transition ${
          ready ? 'bg-stone-900' : 'border border-dashed border-stone-300 bg-white'
        } ${isDragging ? 'ring-4 ring-clay-200' : ''}`}
      >
        <video
          ref={videoRef}
          playsInline
          muted
          onLoadedMetadata={() => {
            const v = videoRef.current;
            if (v && v.videoWidth > 0) {
              setVideoDims({ w: v.videoWidth, h: v.videoHeight });
            }
          }}
          className={`max-h-[64vh] w-full object-contain ${ready ? 'block' : 'hidden'}`}
        />

        {ready && liveQuad && (
          <svg
            viewBox={`0 0 ${videoDims.w} ${videoDims.h}`}
            preserveAspectRatio="xMidYMid meet"
            className="pointer-events-none absolute inset-0 h-full w-full"
            aria-hidden="true"
          >
            <polygon
              points={liveQuad.map((p) => `${p.x},${p.y}`).join(' ')}
              fill="rgba(217, 132, 92, 0.18)"
              stroke="#e9a27f"
              strokeWidth={strokeW}
              strokeLinejoin="round"
            />
          </svg>
        )}

        {isFlashing && <div className="pointer-events-none absolute inset-0 bg-white/80" />}

        {ready && (
          <>
            <div
              role="status"
              className="pointer-events-none absolute left-1/2 top-4 -translate-x-1/2 rounded-full bg-black/50 px-3.5 py-1.5 text-sm text-white backdrop-blur"
            >
              {liveQuad ? 'Page found. Hold still and take the photo' : 'Looking for the page…'}
            </div>
            <div className="absolute right-3 top-3 flex flex-col gap-2">
              {devices.length > 1 && (
                <IconButton tone="dark" label="Switch camera" onClick={handleCycleCamera}>
                  <SwitchCamera className="h-4 w-4" />
                </IconButton>
              )}
              {torchSupported && (
                <IconButton
                  tone="dark"
                  label={torchOn ? 'Turn light off' : 'Turn light on'}
                  onClick={() => void handleToggleTorch()}
                  className={torchOn ? '!bg-amber-400 !text-stone-900' : ''}
                >
                  {torchOn ? (
                    <Flashlight className="h-4 w-4" />
                  ) : (
                    <FlashlightOff className="h-4 w-4" />
                  )}
                </IconButton>
              )}
            </div>
          </>
        )}

        {cameraState === 'starting' && (
          <div className="flex flex-col items-center gap-3 px-6 py-12 text-stone-500">
            <Spinner className="h-6 w-6 text-clay-500" />
            <p className="text-sm">Starting the camera…</p>
          </div>
        )}

        {(cameraState === 'denied' || cameraState === 'unavailable') && (
          <div className="mx-auto max-w-sm px-6 py-12 text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-stone-100 text-stone-500">
              <CameraOff className="h-6 w-6" />
            </div>
            <h3 className="text-base font-semibold text-stone-900">
              {cameraState === 'denied' ? 'Camera access is blocked' : 'No camera available'}
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-stone-500">
              {cameraState === 'denied'
                ? 'Allow camera access from the icon in your address bar, or add photos you already took.'
                : 'You can still add photos of your pages, or drop them here.'}
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              <Button variant="primary" onClick={() => fileInputRef.current?.click()}>
                <ImagePlus className="h-4 w-4" />
                Add photos
              </Button>
              <Button
                variant="secondary"
                onClick={() => void startCamera(selectedDeviceId || undefined)}
              >
                <RefreshCw className="h-4 w-4" />
                Try again
              </Button>
            </div>
          </div>
        )}

        {isDragging && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-paper/90">
            <p className="text-base font-medium text-stone-800">Drop photos to add them</p>
          </div>
        )}

        {busy && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-stone-900/60 text-white backdrop-blur-sm">
            <Spinner className="h-6 w-6" />
            <p className="text-sm">Finding the page edges…</p>
          </div>
        )}
      </div>

      {/* Controls */}
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3">
        <div className="flex flex-wrap items-center gap-1">
          <Button variant="ghost" size="sm" onClick={() => fileInputRef.current?.click()}>
            <ImagePlus className="h-4 w-4" />
            Add photos
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={isGeneratingSample || working}
            onClick={() => void handleTrySample()}
            className="hidden sm:inline-flex"
          >
            {isGeneratingSample ? 'Making sample…' : 'Try a sample'}
          </Button>
        </div>

        <button
          type="button"
          disabled={!ready || working}
          onClick={() => void handleCapture()}
          aria-label="Take photo"
          title="Take photo (Space)"
          className="group flex h-[72px] w-[72px] items-center justify-center rounded-full bg-white shadow-md ring-1 ring-stone-200 transition hover:shadow-lg focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-clay-200 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <span className="flex h-14 w-14 items-center justify-center rounded-full bg-clay-600 text-white transition group-hover:bg-clay-700 group-active:scale-95">
            {working && <Spinner className="h-5 w-5" />}
          </span>
        </button>

        <div className="flex justify-end">
          {existingPagesCount > 0 && (
            <Button variant="secondary" size="sm" onClick={onOpenPrintQueue}>
              {existingPagesCount} {existingPagesCount === 1 ? 'page' : 'pages'}
              <ChevronRight className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      <p className="text-center text-xs text-stone-400 sm:hidden">
        No document handy?{' '}
        <button
          type="button"
          className="underline underline-offset-2"
          disabled={isGeneratingSample || working}
          onClick={() => void handleTrySample()}
        >
          Try a sample
        </button>
      </p>
    </div>
  );
};
