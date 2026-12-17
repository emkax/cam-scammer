import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Maximize, RotateCcw, RotateCw, ScanSearch } from 'lucide-react';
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
import { WORKING_MAX_DIMENSION } from '../lib/imaging/renderPage';
import type {
  CropAspect,
  PixelBuffer,
  Point,
  Quad,
  RotationAngle,
} from '../lib/imaging/types';
import { Button, IconButton, Spinner } from './ui';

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
  { value: 'auto', label: 'Match the page' },
  { value: 'a4', label: 'A4' },
  { value: 'letter', label: 'US Letter' },
  { value: 'legal', label: 'US Legal' },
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
  const [status, setStatus] = useState<{ ok: boolean; text: string }>(
    autoDetected
      ? { ok: true, text: 'Page edges found. Check the corners, then continue.' }
      : { ok: false, text: "Couldn't find the page edges. Drag the corners onto the page." }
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

  // Load the photo once at the working resolution the crop corners are stored in
  useEffect(() => {
    let active = true;
    setIsLoading(true);
    blobToPixelBuffer(originalBlob, WORKING_MAX_DIMENSION)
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
    ctx.fillStyle = '#292524';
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
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx, 0);
    ctx.lineTo(cx, size);
    ctx.moveTo(0, cy);
    ctx.lineTo(size, cy);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, 5, 0, Math.PI * 2);
    ctx.strokeStyle = '#c9693f';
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
    setStatus(
      res.detected
        ? { ok: true, text: 'Page edges found. Check the corners, then continue.' }
        : { ok: false, text: "Couldn't find the page edges. Drag the corners onto the page." }
    );
  };

  const handleFullFrame = () => {
    setQuad(defaultInsetQuad(imgSize.w, imgSize.h, 0));
    setStatus({ ok: true, text: 'Using the whole photo.' });
  };

  const screenQuad = quad.map(imageToScreen) as Quad;
  const stageW = stageBox.left * 2 + stageBox.width;
  const stageH = stageBox.top * 2 + stageBox.height;

  const maskPath = `M 0 0 H ${stageW} V ${stageH} H 0 Z M ${screenQuad[0].x} ${screenQuad[0].y} L ${screenQuad[1].x} ${screenQuad[1].y} L ${screenQuad[2].x} ${screenQuad[2].y} L ${screenQuad[3].x} ${screenQuad[3].y} Z`;

  // Place loupe on opposite side of active corner
  const loupeOnRight =
    loupeCorner !== null && loupeCorner.x < imgSize.w * 0.5;

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-stone-900">Adjust the corners</h2>
          <p
            role="status"
            className={`mt-1 text-sm ${status.ok ? 'text-stone-500' : 'text-clay-700'}`}
          >
            {status.text}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <IconButton label="Rotate left" onClick={() => handleRotate('ccw')}>
            <RotateCcw className="h-4 w-4" />
          </IconButton>
          <IconButton label="Rotate right" onClick={() => handleRotate('cw')}>
            <RotateCw className="h-4 w-4" />
          </IconButton>
          <Button variant="ghost" size="sm" onClick={handleAutoDetect}>
            <ScanSearch className="h-4 w-4" />
            Find edges
          </Button>
          <Button variant="ghost" size="sm" onClick={handleFullFrame}>
            <Maximize className="h-4 w-4" />
            Whole photo
          </Button>
        </div>
      </div>

      {/* Interactive crop stage */}
      <div
        ref={stageRef}
        className="relative h-[60vh] min-h-[360px] w-full select-none overflow-hidden rounded-3xl bg-stone-200/70"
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
        />

        {!isLoading && (
          <svg
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className="absolute inset-0 h-full w-full touch-none"
          >
            {/* Dim everything outside the page */}
            <path d={maskPath} fill="rgba(41, 37, 36, 0.55)" fillRule="evenodd" />

            <polygon
              points={screenQuad.map((p) => `${p.x},${p.y}`).join(' ')}
              fill="none"
              stroke="#d9845c"
              strokeWidth={2.5}
              strokeLinejoin="round"
            />

            {/* Edge handles: drag a side to move both of its corners */}
            {screenQuad.map((p, i) => {
              const next = screenQuad[(i + 1) % 4];
              const mx = (p.x + next.x) * 0.5;
              const my = (p.y + next.y) * 0.5;
              const angle = (Math.atan2(next.y - p.y, next.x - p.x) * 180) / Math.PI;
              return (
                <g key={`edge-${i}`}>
                  <line
                    x1={p.x}
                    y1={p.y}
                    x2={next.x}
                    y2={next.y}
                    stroke="transparent"
                    strokeWidth={22}
                    className="cursor-move"
                    onPointerDown={(e) => handlePointerDownEdge(i, e)}
                  />
                  <rect
                    x={mx - 12}
                    y={my - 4}
                    width={24}
                    height={8}
                    rx={4}
                    fill="#ffffff"
                    stroke="#c9693f"
                    strokeWidth={1.5}
                    transform={`rotate(${angle} ${mx} ${my})`}
                    className="pointer-events-none"
                  />
                </g>
              );
            })}

            {/* Corner handles */}
            {screenQuad.map((p, i) => (
              <g key={`corner-${i}`}>
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={22}
                  fill="transparent"
                  className="cursor-grab active:cursor-grabbing"
                  onPointerDown={(e) => handlePointerDownCorner(i, e)}
                />
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={10}
                  fill="rgba(255, 255, 255, 0.95)"
                  stroke="#c9693f"
                  strokeWidth={3}
                  className="pointer-events-none"
                />
              </g>
            ))}
          </svg>
        )}

        {/* Magnifier while dragging a corner */}
        {loupeCorner && (
          <div
            className={`pointer-events-none absolute top-4 ${
              loupeOnRight ? 'right-4' : 'left-4'
            } overflow-hidden rounded-full border-4 border-white shadow-xl`}
          >
            <canvas ref={loupeCanvasRef} className="block h-32 w-32" />
          </div>
        )}

        {isLoading && (
          <div className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-stone-500">
            <Spinner className="h-4 w-4" />
            Loading photo…
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="secondary" onClick={onCancel}>
          <ArrowLeft className="h-4 w-4" />
          Back
        </Button>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-stone-600">
            Page shape
            <select
              value={cropAspect}
              onChange={(e) => setCropAspect(e.target.value as CropAspect)}
              className="h-11 rounded-xl border border-stone-200 bg-white px-3 text-sm text-stone-800 shadow-sm outline-none focus:border-clay-400 focus:ring-2 focus:ring-clay-200"
            >
              {ASPECT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <Button
            variant="primary"
            disabled={isLoading}
            onClick={() =>
              onConfirm({
                quad: orderQuad(quad),
                rotation,
                cropAspect,
              })
            }
          >
            Continue
            <ArrowRight className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </div>
  );
};
