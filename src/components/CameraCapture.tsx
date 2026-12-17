import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  FileText,
  Flashlight,
  RefreshCw,
  ScanLine,
  Sparkles,
  Upload,
} from 'lucide-react';
import { canvasToBlob, canvasToBuffer } from '../lib/imaging/canvasUtils';
import { detectDocumentQuad } from '../lib/imaging/detectDocument';
import { createSampleDocumentBlob } from '../lib/imaging/sampleDocument';
import type { Quad } from '../lib/imaging/types';

interface CameraCaptureProps {
  onCaptureBlob: (blob: Blob, sourceLabel: string) => void;
  onUploadFiles: (files: File[]) => void;
  existingPagesCount: number;
  onOpenPrintQueue: () => void;
}

export const CameraCapture: React.FC<CameraCaptureProps> = ({
  onCaptureBlob,
  onUploadFiles,
  existingPagesCount,
  onOpenPrintQueue,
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
  const [cameraError, setCameraError] = useState<string>('');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [liveEdgeEnabled, setLiveEdgeEnabled] = useState(true);
  const [liveQuad, setLiveQuad] = useState<Quad | null>(null);
  const [videoDims, setVideoDims] = useState<{ w: number; h: number }>({
    w: 1280,
    h: 960,
  });
  const [isFlashing, setIsFlashing] = useState(false);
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
      const cams = all.filter((d) => d.kind === 'videoinput');
      setDevices(cams);
    } catch {
      // Ignore device enumeration errors
    }
  }, []);

  const startCamera = useCallback(
    async (deviceId?: string) => {
      stopStream();
      setCameraState('starting');
      setCameraError('');
      setLiveQuad(null);
      smoothedQuadRef.current = null;

      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraState('unavailable');
        setCameraError(
          'Camera API is unavailable in this browser context. You can upload photos or test with the sample document below.'
        );
        return;
      }

      const preferredConstraints: MediaStreamConstraints = {
        audio: false,
        video: deviceId
          ? {
              deviceId: { exact: deviceId },
              width: { ideal: 2560 },
              height: { ideal: 1920 },
            }
          : {
              facingMode: { ideal: 'environment' },
              width: { ideal: 2560 },
              height: { ideal: 1920 },
            },
      };

      let stream: MediaStream | null = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia(preferredConstraints);
      } catch (err) {
        // Fallback to generic camera request if ideal constraints fail
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: true,
          });
        } catch (fallbackErr) {
          const e = fallbackErr instanceof DOMException ? fallbackErr : err;
          if (
            e instanceof DOMException &&
            (e.name === 'NotAllowedError' || e.name === 'PermissionDeniedError')
          ) {
            setCameraState('denied');
            setCameraError(
              'Camera permission was denied. Allow camera access in your browser address bar, or upload an image file instead.'
            );
          } else {
            setCameraState('unavailable');
            setCameraError(
              'No active camera was found on this device. Upload photos or click "Try Sample Document" to test the full pipeline.'
            );
          }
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

  // Periodic live document outline detector (~350ms)
  useEffect(() => {
    if (cameraState !== 'ready' || !liveEdgeEnabled) {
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

      const targetMax = 320;
      const scale = Math.min(1, targetMax / Math.max(vw, vh));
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
      const buf = canvasToBuffer(canvas);
      const result = detectDocumentQuad(buf);

      if (!result.detected) {
        smoothedQuadRef.current = null;
        setLiveQuad(null);
        return;
      }

      const inv = 1 / scale;
      const rawQuad: Quad = [
        { x: result.quad[0].x * inv, y: result.quad[0].y * inv },
        { x: result.quad[1].x * inv, y: result.quad[1].y * inv },
        { x: result.quad[2].x * inv, y: result.quad[2].y * inv },
        { x: result.quad[3].x * inv, y: result.quad[3].y * inv },
      ];

      const prev = smoothedQuadRef.current;
      if (!prev) {
        smoothedQuadRef.current = rawQuad;
        setLiveQuad(rawQuad);
      } else {
        const alpha = 0.35;
        const ema: Quad = [
          {
            x: prev[0].x * (1 - alpha) + rawQuad[0].x * alpha,
            y: prev[0].y * (1 - alpha) + rawQuad[0].y * alpha,
          },
          {
            x: prev[1].x * (1 - alpha) + rawQuad[1].x * alpha,
            y: prev[1].y * (1 - alpha) + rawQuad[1].y * alpha,
          },
          {
            x: prev[2].x * (1 - alpha) + rawQuad[2].x * alpha,
            y: prev[2].y * (1 - alpha) + rawQuad[2].y * alpha,
          },
          {
            x: prev[3].x * (1 - alpha) + rawQuad[3].x * alpha,
            y: prev[3].y * (1 - alpha) + rawQuad[3].y * alpha,
          },
        ];
        smoothedQuadRef.current = ema;
        setLiveQuad(ema);
      }
    }, 350);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [cameraState, liveEdgeEnabled, videoDims.h, videoDims.w]);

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
    if (!video || cameraState !== 'ready' || video.videoWidth === 0) return;

    setIsFlashing(true);
    window.setTimeout(() => setIsFlashing(false), 180);

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await canvasToBlob(canvas, 'image/jpeg', 0.94);
    onCaptureBlob(blob, 'Camera Capture');
  }, [cameraState, onCaptureBlob]);

  // Spacebar capture shortcut when camera is ready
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
      onCaptureBlob(blob, 'Sample Invoice');
    } finally {
      setIsGeneratingSample(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const files = Array.from(e.dataTransfer.files).filter((f) =>
      f.type.startsWith('image/')
    );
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

  return (
    <div className="flex flex-col gap-5">
      {/* Top toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/70 px-4 py-3">
        <div>
          <h2 className="text-base font-semibold text-white">
            Capture or Import Document
          </h2>
          <p className="text-xs text-slate-400">
            Point your camera flat over a document, or upload photos for perspective correction & print enhancement.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {devices.length > 1 && (
            <button
              type="button"
              onClick={handleCycleCamera}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 transition"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Switch Camera ({devices.length})
            </button>
          )}

          {torchSupported && (
            <button
              type="button"
              onClick={handleToggleTorch}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition ${
                torchOn
                  ? 'border-amber-400/60 bg-amber-500/20 text-amber-200'
                  : 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
              }`}
            >
              <Flashlight className="h-3.5 w-3.5" />
              {torchOn ? 'Flash On' : 'Flash'}
            </button>
          )}

          {cameraState === 'ready' && (
            <button
              type="button"
              onClick={() => setLiveEdgeEnabled((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition ${
                liveEdgeEnabled
                  ? 'border-sky-500/60 bg-sky-500/15 text-sky-300'
                  : 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              <ScanLine className="h-3.5 w-3.5" />
              Auto-Edge {liveEdgeEnabled ? 'On' : 'Off'}
            </button>
          )}

          {existingPagesCount > 0 && (
            <button
              type="button"
              onClick={onOpenPrintQueue}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 transition"
            >
              <FileText className="h-3.5 w-3.5" />
              Print Queue ({existingPagesCount})
            </button>
          )}
        </div>
      </div>

      {/* Camera / Dropzone Viewport */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        className={`relative overflow-hidden rounded-3xl border-2 transition ${
          isDragging
            ? 'border-sky-400 bg-sky-950/30'
            : 'border-slate-800 bg-slate-950'
        } min-h-[420px] sm:min-h-[500px] flex items-center justify-center`}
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
          className={`h-full max-h-[62vh] w-full object-contain ${
            cameraState === 'ready' ? 'block' : 'hidden'
          }`}
        />

        {/* Framing corner guides + Live Edge Quad SVG */}
        {cameraState === 'ready' && (
          <svg
            viewBox={`0 0 ${videoDims.w} ${videoDims.h}`}
            preserveAspectRatio="xMidYMid meet"
            className="pointer-events-none absolute inset-0 h-full w-full"
          >
            {/* Subtle framing reticle */}
            <rect
              x={videoDims.w * 0.08}
              y={videoDims.h * 0.08}
              width={videoDims.w * 0.84}
              height={videoDims.h * 0.84}
              fill="none"
              stroke="rgba(255,255,255,0.18)"
              strokeWidth={Math.max(2, videoDims.w * 0.002)}
              strokeDasharray="16 14"
              rx={16}
            />

            {liveQuad && (
              <polygon
                points={liveQuad.map((p) => `${p.x},${p.y}`).join(' ')}
                fill="rgba(56, 189, 248, 0.16)"
                stroke="#38bdf8"
                strokeWidth={Math.max(4, videoDims.w * 0.005)}
                strokeLinejoin="round"
              />
            )}
          </svg>
        )}

        {/* Shutter Flash */}
        {isFlashing && (
          <div className="pointer-events-none absolute inset-0 bg-white/80 transition-opacity" />
        )}

        {/* Starting / Unavailable / Denied State */}
        {cameraState !== 'ready' && (
          <div className="mx-auto max-w-md px-6 py-12 text-center space-y-4">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900 text-slate-300">
              {cameraState === 'starting' ? (
                <Camera className="h-8 w-8 animate-pulse text-sky-400" />
              ) : (
                <CameraOff className="h-8 w-8 text-slate-400" />
              )}
            </div>
            <div className="space-y-1.5">
              <h3 className="text-lg font-semibold text-white">
                {cameraState === 'starting'
                  ? 'Starting Camera…'
                  : cameraState === 'denied'
                    ? 'Camera Access Blocked'
                    : 'No Live Camera Detected'}
              </h3>
              <p className="text-sm text-slate-400 leading-relaxed">
                {cameraError ||
                  'Waiting for camera stream. You can also drag & drop a photo here.'}
              </p>
            </div>

            {cameraState !== 'starting' && (
              <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => void startCamera(selectedDeviceId || undefined)}
                  className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-700 transition"
                >
                  <RefreshCw className="h-4 w-4" />
                  Retry Camera
                </button>
              </div>
            )}
          </div>
        )}

        {/* Live Detection Badge */}
        {cameraState === 'ready' && (
          <div className="pointer-events-none absolute top-4 left-4 flex items-center gap-2 rounded-full border border-white/15 bg-slate-950/75 px-3 py-1.5 text-xs font-medium text-slate-200 backdrop-blur">
            <span
              className={`h-2 w-2 rounded-full ${
                liveQuad ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'
              }`}
            />
            {liveQuad
              ? 'Document locked — press Capture'
              : 'Align document inside frame'}
          </div>
        )}

        {isDragging && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-sky-950/75 backdrop-blur-sm">
            <div className="rounded-2xl border border-sky-400/50 bg-slate-900/90 px-6 py-4 text-center">
              <Upload className="mx-auto mb-2 h-7 w-7 text-sky-400" />
              <p className="text-sm font-semibold text-white">
                Drop document photo(s) to scan
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900/80 px-5 py-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            onChange={handleFileChange}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm font-medium text-slate-100 hover:bg-slate-700 transition"
          >
            <Upload className="h-4 w-4 text-sky-400" />
            Upload Photo(s)
          </button>

          <button
            type="button"
            disabled={isGeneratingSample}
            onClick={() => void handleTrySample()}
            className="inline-flex items-center gap-2 rounded-xl border border-indigo-500/40 bg-indigo-500/15 px-4 py-2.5 text-sm font-medium text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-50 transition"
          >
            <Sparkles className="h-4 w-4 text-indigo-300" />
            {isGeneratingSample ? 'Creating Sample…' : 'Try Sample Document'}
          </button>
        </div>

        <button
          type="button"
          disabled={cameraState !== 'ready'}
          onClick={() => void handleCapture()}
          className="inline-flex items-center gap-2.5 rounded-2xl bg-sky-500 px-6 py-3 text-sm font-semibold text-slate-950 shadow-lg shadow-sky-500/25 hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-40 transition"
        >
          <Camera className="h-5 w-5" />
          Capture Document
          <kbd className="hidden sm:inline-block rounded bg-sky-600/40 px-1.5 py-0.5 text-[11px] font-mono text-slate-950">
            Space
          </kbd>
        </button>
      </div>
    </div>
  );
};
