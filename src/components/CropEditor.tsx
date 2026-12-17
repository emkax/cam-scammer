import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Maximize2,
  RotateCcw,
  RotateCw,
  ScanSearch,
  X,
} from 'lucide-react';
import {
  blobToPixelBuffer,
  bufferToCanvas,
} from '../lib/imaging/canvasUtils';
import { defaultInsetQuad, detectDocumentQuad } from '../lib/imaging/detectDocument';
import {
  isConvexQuad,
  orderQuad,
  rotateBuffer90,
} from '../lib/imaging/perspective';
import type {
  CropAspect,
  PixelBuffer,
  Point,
  Quad,
  RotationAngle,
} from '../lib/imaging/types';

interface CropEditorProps {
  originalBlob: Blob;
  initialQuad: Quad;
  initialRotation: RotationAngle;
  initialAspect: CropAspect;
  autoDetected: boolean;
  onCancel: () => void;
  onConfirm: (result: {
    quad: Quad;
    rotation: RotationAngle;
    cropAspect: CropAspect;
  }) => void;
}

type DragTarget =
  | { kind: 'corner'; index: number }
  | { kind: 'edge'; index: number; startPt: Point; startQuad: Quad }
  | null;

const ASPECT_OPTIONS: { value: CropAspect; label: string }[] = [
  { value: 'auto', label: 'Auto Fit' },
  { value: 'a4', label: 'A4' },
  { value: 'letter', label: 'Letter' },
  { value: 'legal', label: 'Legal' },
  { value: 'a5', label: 'A5' },
];

function rotatePoint90(
  p: Point,
  width: number,
  height: number,
  dir: 'cw' | 'ccw'
): Point {
  if (dir === 'cw') {
    return { x: height - 1 - p.y, y: p.x };
  }
  return { x: p.y, y: width - 1 - p.x };
}

export const CropEditor: React.FC<CropEditorProps> = ({
  originalBlob,
  initialQuad,
  initialRotation,
  initialAspect,
  autoDetected,
  onCancel,
  onConfirm,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rawBufRef = useRef<PixelBuffer | null>(null);
  const rotatedBufRef = useRef<PixelBuffer | null>(null);

  const [quad, setQuad] = useState<Quad>(initialQuad);
  const [rotation, setRotation] = useState<RotationAngle>(initialRotation);
  const [cropAspect, setCropAspect] = useState<CropAspect>(initialAspect);
  const [imgSize, setImgSize] = useState<{ w: number; h: number }>({ w: 1, h: 1 });
  const [stageBox, setStageBox] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  }>({ left: 0, top: 0, width: 1, height: 1 });
  const [dragTarget, setDragTarget] = useState<DragTarget>(null);
  const [loupeCorner, setLoupeCorner] = useState<Point | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [statusBadge, setStatusBadge] = useState<string>(
    autoDetected ? 'Auto-detected document edges' : 'Adjust corners to fit document'
  );

  const measureStage = useCallback((bufW: number, bufH: number) => {
    const stage = stageRef.current;
    if (!stage || bufW <= 0 || bufH <= 0) return;
    const rect = stage.getBoundingClientRect();
    const pad = 16;
    const availW = Math.max(100, rect.width - pad * 2);
    const availH = Math.max(100, rect.height - pad * 2);
    const scale = Math.min(availW / bufW, availH / bufH);
    const drawW = bufW * scale;
    const drawH = bufH * scale;
    setStageBox({
      left: (rect.width - drawW) * 0.5,
      top: (rect.height - drawH) * 0.5,
      width: drawW,
      height: drawH,
    });
  }, []);

  const renderRotatedBuffer = useCallback(
    (raw: PixelBuffer, rot: RotationAngle) => {
      const rotated = rotateBuffer90(raw, rot);
      rotatedBufRef.current = rotated;
      setImgSize({ w: rotated.width, h: rotated.height });

      const canvas = displayCanvasRef.current;
      if (canvas) {
        const tmp = bufferToCanvas(rotated);
        canvas.width = rotated.width;
        canvas.height = rotated.height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(tmp, 0, 0);
        }
      }
      measureStage(rotated.width, rotated.height);
    },
    [measureStage]
  );

  // Load original blob once at full resolution (up to 2400px for crisp editing)
  useEffect(() => {
    let active = true;
    setIsLoading(true);
    blobToPixelBuffer(originalBlob, 2400)
      .then((buf) => {
        if (!active) return;
        rawBufRef.current = buf;
        renderRotatedBuffer(buf, initialRotation);
        setIsLoading(false);
      })
      .catch(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [initialRotation, originalBlob, renderRotatedBuffer]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const observer = new ResizeObserver(() => {
      const rotBuf = rotatedBufRef.current;
      if (rotBuf) measureStage(rotBuf.width, rotBuf.height);
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [measureStage]);

  // Draw 2.5x magnifier loupe when dragging a corner
  useEffect(() => {
    if (!loupeCorner || !loupeCanvasRef.current || !displayCanvasRef.current) return;
    const loupe = loupeCanvasRef.current;
    const ctx = loupe.getContext('2d');
    if (!ctx) return;

    const size = 128;
    loupe.width = size;
    loupe.height = size;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, size, size);

    const srcCanvas = displayCanvasRef.current;
    const zoom = 2.5;
    const sampleRadius = size / (2 * zoom);
    const sx = Math.max(0, Math.min(srcCanvas.width - sampleRadius * 2, loupeCorner.x - sampleRadius));
    const sy = Math.max(0, Math.min(srcCanvas.height - sampleRadius * 2, loupeCorner.y - sampleRadius));

    ctx.drawImage(
      srcCanvas,
      sx,
      sy,
      sampleRadius * 2,
      sampleRadius * 2,
      0,
      0,
      size,
      size
    );

    // Crosshair
    const cx = ((loupeCorner.x - sx) / (sampleRadius * 2)) * size;
    const cy = ((loupeCorner.y - sy) / (sampleRadius * 2)) * size;
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx, 0);
    ctx.lineTo(cx, size);
    ctx.moveTo(0, cy);
    ctx.lineTo(size, cy);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, 5, 0, Math.PI * 2);
    ctx.strokeStyle = '#f43f5e';
    ctx.lineWidth = 2;
    ctx.stroke();
  }, [loupeCorner]);

  const imageToScreen = (p: Point): Point => ({
    x: stageBox.left + (p.x / imgSize.w) * stageBox.width,
    y: stageBox.top + (p.y / imgSize.h) * stageBox.height,
  });

  const screenToImage = (clientX: number, clientY: number): Point => {
    const stage = stageRef.current;
    if (!stage) return { x: 0, y: 0 };
    const rect = stage.getBoundingClientRect();
    const sx = clientX - rect.left - stageBox.left;
    const sy = clientY - rect.top - stageBox.top;
    return {
      x: Math.max(0, Math.min(imgSize.w - 1, (sx / stageBox.width) * imgSize.w)),
      y: Math.max(0, Math.min(imgSize.h - 1, (sy / stageBox.height) * imgSize.h)),
    };
  };

  const handlePointerDownCorner = (
    index: number,
    e: React.PointerEvent<SVGCircleElement>
  ) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragTarget({ kind: 'corner', index });
    setLoupeCorner(quad[index]);
  };

  const handlePointerDownEdge = (
    index: number,
    e: React.PointerEvent<SVGLineElement>
  ) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const startPt = screenToImage(e.clientX, e.clientY);
    setDragTarget({
      kind: 'edge',
      index,
      startPt,
      startQuad: quad.map((p) => ({ ...p })) as Quad,
    });
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragTarget) return;
    const cur = screenToImage(e.clientX, e.clientY);

    if (dragTarget.kind === 'corner') {
      const next = quad.map((p, i) => (i === dragTarget.index ? cur : p)) as Quad;
      if (isConvexQuad(next)) {
        setQuad(next);
        setLoupeCorner(cur);
      }
    } else if (dragTarget.kind === 'edge') {
      const dx = cur.x - dragTarget.startPt.x;
      const dy = cur.y - dragTarget.startPt.y;
      const i1 = dragTarget.index;
      const i2 = (dragTarget.index + 1) % 4;
      const next = dragTarget.startQuad.map((p, idx) => {
        if (idx !== i1 && idx !== i2) return p;
        return {
          x: Math.max(0, Math.min(imgSize.w - 1, p.x + dx)),
          y: Math.max(0, Math.min(imgSize.h - 1, p.y + dy)),
        };
      }) as Quad;
      if (isConvexQuad(next)) {
        setQuad(next);
      }
    }
  };

  const handlePointerUp = () => {
    setDragTarget(null);
    setLoupeCorner(null);
  };

  const handleRotate = (dir: 'cw' | 'ccw') => {
    const raw = rawBufRef.current;
    const curBuf = rotatedBufRef.current;
    if (!raw || !curBuf) return;

    const delta = dir === 'cw' ? 90 : 270;
    const nextRot = ((rotation + delta) % 360) as RotationAngle;
    const rotatedPts = quad.map((p) =>
      rotatePoint90(p, curBuf.width, curBuf.height, dir)
    );
    setRotation(nextRot);
    setQuad(orderQuad(rotatedPts));
    renderRotatedBuffer(raw, nextRot);
  };

  const handleAutoDetect = () => {
    const curBuf = rotatedBufRef.current;
    if (!curBuf) return;
    const res = detectDocumentQuad(curBuf);
    setQuad(res.quad);
    setStatusBadge(
      res.detected
        ? `Auto-detected (${Math.round(res.confidence * 100)}% confidence)`
        : 'Could not lock edges clearly — set to safe frame'
    );
  };

  const handleFullFrame = () => {
    setQuad(defaultInsetQuad(imgSize.w, imgSize.h, 0));
    setStatusBadge('Full frame selected');
  };

  const screenQuad = quad.map(imageToScreen) as Quad;
  const stageW = stageBox.left * 2 + stageBox.width;
  const stageH = stageBox.top * 2 + stageBox.height;

  const maskPath = `M 0 0 H ${stageW} V ${stageH} H 0 Z M ${screenQuad[0].x} ${screenQuad[0].y} L ${screenQuad[1].x} ${screenQuad[1].y} L ${screenQuad[2].x} ${screenQuad[2].y} L ${screenQuad[3].x} ${screenQuad[3].y} Z`;

  // Place loupe on opposite side of active corner
  const loupeOnRight =
    loupeCorner !== null && loupeCorner.x < imgSize.w * 0.5;

  return (
    <div className="flex flex-col gap-4">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/75 px-4 py-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 transition"
          >
            <X className="h-3.5 w-3.5" />
            Back
          </button>
          <div>
            <h2 className="text-base font-semibold text-white">
              Align & Crop Document Corners
            </h2>
            <p className="text-xs text-sky-300">{statusBadge}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleAutoDetect}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 transition"
          >
            <ScanSearch className="h-3.5 w-3.5 text-sky-400" />
            Auto-Detect
          </button>
          <button
            type="button"
            onClick={handleFullFrame}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 transition"
          >
            <Maximize2 className="h-3.5 w-3.5" />
            Full Frame
          </button>
          <button
            type="button"
            onClick={() => handleRotate('ccw')}
            title="Rotate 90° Left"
            className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-800 px-2.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 transition"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            90°
          </button>
          <button
            type="button"
            onClick={() => handleRotate('cw')}
            title="Rotate 90° Right"
            className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-800 px-2.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 transition"
          >
            <RotateCw className="h-3.5 w-3.5" />
            90°
          </button>
        </div>
      </div>

      {/* Interactive Crop Canvas Stage */}
      <div
        ref={stageRef}
        className="relative h-[58vh] min-h-[380px] w-full select-none overflow-hidden rounded-3xl border border-slate-800 bg-slate-950"
      >
        <canvas
          ref={displayCanvasRef}
          style={{
            position: 'absolute',
            left: stageBox.left,
            top: stageBox.top,
            width: stageBox.width,
            height: stageBox.height,
          }}
          className="rounded-sm shadow-2xl"
        />

        {!isLoading && (
          <svg
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className="absolute inset-0 h-full w-full touch-none"
          >
            {/* Darkened outside overlay */}
            <path d={maskPath} fill="rgba(2, 6, 23, 0.62)" fillRule="evenodd" />

            {/* Quad border */}
            <polygon
              points={screenQuad.map((p) => `${p.x},${p.y}`).join(' ')}
              fill="none"
              stroke="#38bdf8"
              strokeWidth={2.5}
              strokeLinejoin="round"
            />

            {/* Edge midpoint drag handles */}
            {screenQuad.map((p, i) => {
              const next = screenQuad[(i + 1) % 4];
              const mx = (p.x + next.x) * 0.5;
              const my = (p.y + next.y) * 0.5;
              return (
                <g key={`edge-${i}`}>
                  <line
                    x1={p.x}
                    y1={p.y}
                    x2={next.x}
                    y2={next.y}
                    stroke="transparent"
                    strokeWidth={18}
                    className="cursor-move"
                    onPointerDown={(e) => handlePointerDownEdge(i, e)}
                  />
                  <circle
                    cx={mx}
                    cy={my}
                    r={5.5}
                    fill="#0f172a"
                    stroke="#38bdf8"
                    strokeWidth={2}
                    className="pointer-events-none"
                  />
                </g>
              );
            })}

            {/* 4 Corner Handles */}
            {screenQuad.map((p, i) => (
              <g key={`corner-${i}`}>
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={18}
                  fill="rgba(56, 189, 248, 0.14)"
                  className="cursor-grab active:cursor-grabbing"
                  onPointerDown={(e) => handlePointerDownCorner(i, e)}
                />
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={8}
                  fill="#38bdf8"
                  stroke="#ffffff"
                  strokeWidth={2.5}
                  className="pointer-events-none"
                />
              </g>
            ))}
          </svg>
        )}

        {/* 2.5x Magnifier Loupe */}
        {loupeCorner && (
          <div
            className={`pointer-events-none absolute top-4 ${
              loupeOnRight ? 'right-4' : 'left-4'
            } overflow-hidden rounded-full border-2 border-sky-400 shadow-2xl shadow-black/70`}
          >
            <canvas ref={loupeCanvasRef} className="block h-32 w-32" />
          </div>
        )}

        {isLoading && (
          <div className="absolute inset-0 flex items-center justify-center bg-slate-950/80 text-sm text-slate-300">
            Loading high-resolution frame…
          </div>
        )}
      </div>

      {/* Bottom Aspect & Confirm Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900/80 px-5 py-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium uppercase tracking-wider text-slate-400 mr-1">
            Target Ratio:
          </span>
          {ASPECT_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => setCropAspect(opt.value)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                cropAspect === opt.value
                  ? 'bg-sky-500 text-slate-950 font-semibold'
                  : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          disabled={isLoading}
          onClick={() =>
            onConfirm({
              quad: orderQuad(quad),
              rotation,
              cropAspect,
            })
          }
          className="inline-flex items-center gap-2 rounded-2xl bg-sky-500 px-6 py-3 text-sm font-semibold text-slate-950 shadow-lg shadow-sky-500/25 hover:bg-sky-400 disabled:opacity-50 transition"
        >
          Warp & Enhance
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
};
