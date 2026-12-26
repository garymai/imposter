import React, { useEffect, useRef, useState } from 'react';
import { X, Undo2, Trash2, Sparkles, AlertCircle, Check } from 'lucide-react';
import { useModalFocusTrap } from '../hooks/useModalFocusTrap';
import PlayerAvatar, {
  AVATARS,
  AVATAR_LABELS,
  AVATAR_HATS,
  DRAW_COLORS,
  MIN_DRAW_WIDTH,
  MAX_DRAW_WIDTH,
  DEFAULT_DRAW_WIDTH,
  AVATAR_CANVAS_SIZE,
  MAX_AVATAR_DRAWING_CHARS,
  normalizeAvatarCustom,
  HatSvg
} from './PlayerAvatar';

const COLOR_LABELS = {
  '#ffffff': 'White',
  '#0f172a': 'Black',
  '#f43f5e': 'Rose',
  '#fb923c': 'Orange',
  '#facc15': 'Yellow',
  '#4ade80': 'Green',
  '#38bdf8': 'Sky Blue',
  '#818cf8': 'Indigo',
  '#e879f9': 'Fuchsia',
  '#92400e': 'Brown'
};

const MAX_EXPORT_DRAWING_CHARS = Math.min(20000, MAX_AVATAR_DRAWING_CHARS);

function scaleWidth(w) {
  return w * (AVATAR_CANVAS_SIZE / 100);
}

function drawDot(ctx, pt, color, width) {
  ctx.beginPath();
  ctx.fillStyle = color;
  ctx.arc(pt[0], pt[1], scaleWidth(width) / 2, 0, Math.PI * 2);
  ctx.fill();
}

function drawSegment(ctx, from, to, color, width) {
  ctx.beginPath();
  ctx.strokeStyle = color;
  ctx.lineWidth = scaleWidth(width);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.moveTo(from[0], from[1]);
  ctx.lineTo(to[0], to[1]);
  ctx.stroke();
}

function drawStroke(ctx, stroke) {
  if (!stroke || !Array.isArray(stroke.points) || stroke.points.length === 0) return;
  if (stroke.points.length === 1) {
    drawDot(ctx, stroke.points[0], stroke.color, stroke.width);
    return;
  }
  ctx.beginPath();
  ctx.strokeStyle = stroke.color;
  ctx.lineWidth = scaleWidth(stroke.width);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.moveTo(stroke.points[0][0], stroke.points[0][1]);
  for (let i = 1; i < stroke.points.length; i += 1) {
    ctx.lineTo(stroke.points[i][0], stroke.points[i][1]);
  }
  ctx.stroke();
}

function exportCanvasDrawing(canvas) {
  if (!canvas) return null;

  for (const q of [0.85, 0.72, 0.55, 0.38]) {
    const webp = canvas.toDataURL('image/webp', q);
    if (!webp.startsWith('data:image/webp;base64,')) {
      break;
    }
    if (webp.length <= MAX_EXPORT_DRAWING_CHARS) {
      return webp;
    }
  }

  const png = canvas.toDataURL('image/png');
  if (png.startsWith('data:image/png;base64,') && png.length <= MAX_EXPORT_DRAWING_CHARS) {
    return png;
  }

  for (const dim of [96, 64]) {
    const offscreen = document.createElement('canvas');
    offscreen.width = dim;
    offscreen.height = dim;
    const octx = offscreen.getContext('2d');
    if (!octx) continue;
    octx.clearRect(0, 0, dim, dim);
    octx.drawImage(canvas, 0, 0, dim, dim);

    const webp = offscreen.toDataURL('image/webp', 0.7);
    if (webp.startsWith('data:image/webp;base64,') && webp.length <= MAX_EXPORT_DRAWING_CHARS) {
      return webp;
    }
    const downPng = offscreen.toDataURL('image/png');
    if (downPng.startsWith('data:image/png;base64,') && downPng.length <= MAX_EXPORT_DRAWING_CHARS) {
      return downPng;
    }
  }

  return null;
}

export default function AvatarCustomizerModal({
  isOpen,
  onClose,
  onSave,
  initialAvatar = '🦊',
  initialCustom = null,
  isSaving = false,
  saveDisabled = false,
  error = null,
  returnFocusRef
}) {
  const [draftAvatar, setDraftAvatar] = useState(initialAvatar || '🦊');
  const [draftHat, setDraftHat] = useState(() => normalizeAvatarCustom(initialCustom)?.hat || null);
  const [baseDrawing, setBaseDrawing] = useState(
    () => normalizeAvatarCustom(initialCustom)?.drawing || null
  );
  const [sessionStrokeCount, setSessionStrokeCount] = useState(0);
  const [isExporting, setIsExporting] = useState(false);
  const [brushColor, setBrushColor] = useState(DRAW_COLORS[2]);
  const [brushWidth, setBrushWidth] = useState(DEFAULT_DRAW_WIDTH);
  const [localError, setLocalError] = useState(null);

  const canvasRef = useRef(null);
  const drawCanvasRef = useRef(null);
  const avatarBoxRef = useRef(null);
  const drawingRef = useRef(false);
  const activePointerIdRef = useRef(null);
  const wasOpenRef = useRef(false);
  const strokesRef = useRef([]);
  const baseDrawingRef = useRef(baseDrawing);
  const baseImageRef = useRef(null);
  const baseImagePromiseRef = useRef(null);
  const loadGenRef = useRef(0);
  const openGenRef = useRef(0);

  const redrawCanvas = () => {
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, AVATAR_CANVAS_SIZE, AVATAR_CANVAS_SIZE);
    if (baseImageRef.current) {
      ctx.drawImage(baseImageRef.current, 0, 0, AVATAR_CANVAS_SIZE, AVATAR_CANVAS_SIZE);
    }
    for (const stroke of strokesRef.current) {
      drawStroke(ctx, stroke);
    }
  };

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = isOpen;
    if (!isOpen || wasOpen) return;

    openGenRef.current += 1;
    loadGenRef.current += 1;
    const gen = loadGenRef.current;

    const normalized = normalizeAvatarCustom(initialCustom);
    const nextBaseDrawing = normalized?.drawing || null;

    setDraftAvatar(initialAvatar || '🦊');
    setDraftHat(normalized?.hat || null);
    baseDrawingRef.current = nextBaseDrawing;
    setBaseDrawing(nextBaseDrawing);
    strokesRef.current = [];
    setSessionStrokeCount(0);
    setIsExporting(false);
    setLocalError(null);
    drawingRef.current = false;
    activePointerIdRef.current = null;
    baseImageRef.current = null;
    baseImagePromiseRef.current = null;

    const canvas = drawCanvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, AVATAR_CANVAS_SIZE, AVATAR_CANVAS_SIZE);
      }
    }

    if (nextBaseDrawing && typeof Image !== 'undefined') {
      const img = new Image();
      const loadPromise = new Promise((resolve) => {
        img.onload = () => {
          if (loadGenRef.current !== gen) {
            resolve(null);
            return;
          }
          baseImageRef.current = img;
          redrawCanvas();
          resolve(img);
        };
        img.onerror = () => {
          if (loadGenRef.current !== gen) {
            resolve(null);
            return;
          }
          baseImageRef.current = null;
          redrawCanvas();
          resolve(null);
        };
      });
      baseImagePromiseRef.current = loadPromise;
      img.src = nextBaseDrawing;
    }
  }, [isOpen, initialAvatar, initialCustom]);

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return undefined;
    const clearDrawing = (e) => {
      if (
        e?.type !== 'blur' &&
        activePointerIdRef.current !== null &&
        e?.pointerId !== undefined &&
        e.pointerId !== activePointerIdRef.current
      ) {
        return;
      }
      drawingRef.current = false;
      activePointerIdRef.current = null;
    };
    window.addEventListener('pointerup', clearDrawing);
    window.addEventListener('pointercancel', clearDrawing);
    window.addEventListener('blur', clearDrawing);
    return () => {
      window.removeEventListener('pointerup', clearDrawing);
      window.removeEventListener('pointercancel', clearDrawing);
      window.removeEventListener('blur', clearDrawing);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isOpen]);

  const busy = isSaving || isExporting;
  const dialogRef = useModalFocusTrap(isOpen, busy ? undefined : onClose, returnFocusRef);

  if (!isOpen) return null;

  const hasDrawing = Boolean(baseDrawing) || sessionStrokeCount > 0;
  const hatOnlyCustom = draftHat ? { hat: draftHat, drawing: null } : null;

  const getPoint = (e) => {
    const el = avatarBoxRef.current || canvasRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const x = Math.max(
      0,
      Math.min(AVATAR_CANVAS_SIZE, ((e.clientX - rect.left) / rect.width) * AVATAR_CANVAS_SIZE)
    );
    const y = Math.max(
      0,
      Math.min(AVATAR_CANVAS_SIZE, ((e.clientY - rect.top) / rect.height) * AVATAR_CANVAS_SIZE)
    );
    return [x, y];
  };

  const handlePointerDown = (e) => {
    if (busy) return;
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
    const pt = getPoint(e);
    if (!pt) return;
    drawingRef.current = true;
    activePointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore pointer capture errors on synthetic events
    }
    const stroke = { color: brushColor, width: brushWidth, points: [pt] };
    strokesRef.current.push(stroke);
    const ctx = drawCanvasRef.current?.getContext('2d');
    if (ctx) {
      drawDot(ctx, pt, stroke.color, stroke.width);
    }
    setSessionStrokeCount(strokesRef.current.length);
    setLocalError(null);
  };

  const handlePointerEnd = (e) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    drawingRef.current = false;
    activePointerIdRef.current = null;
    try {
      e.currentTarget?.releasePointerCapture?.(e.pointerId);
    } catch {
      // Ignore release errors
    }
  };

  const handlePointerMove = (e) => {
    if (!drawingRef.current || activePointerIdRef.current !== e.pointerId) return;
    if (e.pointerType === 'mouse' && e.buttons === 0) {
      handlePointerEnd(e);
      return;
    }
    const pt = getPoint(e);
    if (!pt) return;
    const strokes = strokesRef.current;
    if (strokes.length === 0) return;
    const last = strokes[strokes.length - 1];
    const lastPt = last.points[last.points.length - 1];
    if (lastPt && Math.hypot(pt[0] - lastPt[0], pt[1] - lastPt[1]) < 0.5) return;
    last.points.push(pt);
    const ctx = drawCanvasRef.current?.getContext('2d');
    if (ctx) {
      drawSegment(ctx, lastPt, pt, last.color, last.width);
    }
  };

  const handleUndo = () => {
    if (busy || strokesRef.current.length === 0) return;
    strokesRef.current.pop();
    setSessionStrokeCount(strokesRef.current.length);
    setLocalError(null);
    redrawCanvas();
  };

  const handleClear = () => {
    if (busy) return;
    loadGenRef.current += 1;
    baseImageRef.current = null;
    baseImagePromiseRef.current = null;
    baseDrawingRef.current = null;
    setBaseDrawing(null);
    strokesRef.current = [];
    setSessionStrokeCount(0);
    setLocalError(null);
    redrawCanvas();
  };

  const handleSave = async () => {
    if (isSaving || saveDisabled || isExporting) return;
    const gen = openGenRef.current;
    let drawing = baseDrawingRef.current;

    if (strokesRef.current.length > 0) {
      if (baseDrawingRef.current && !baseImageRef.current && baseImagePromiseRef.current) {
        setIsExporting(true);
        await baseImagePromiseRef.current;
        setIsExporting(false);
        if (openGenRef.current !== gen) return;
      }
      redrawCanvas();
      drawing = exportCanvasDrawing(drawCanvasRef.current);
      if (!drawing) {
        setLocalError('Could not compress drawing under the size limit — clear and try again.');
        return;
      }
    }

    const cleaned = normalizeAvatarCustom(
      draftHat || drawing ? { hat: draftHat, drawing } : null
    );
    if (typeof onSave === 'function') {
      onSave(draftAvatar, cleaned);
    }
  };

  const displayError = error || localError;

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 [@media(max-height:500px)]:p-2 bg-slate-950/85 backdrop-blur-md"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="avatar-customizer-title"
        tabIndex={-1}
        className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-lg min-w-0 shadow-2xl overflow-y-auto [@media(min-width:640px)_and_(min-height:501px)]:overflow-clip flex flex-col max-h-[92dvh] [@media(max-height:500px)]:max-h-[95dvh] focus:outline-none"
      >
        {/* Header */}
        <div className="flex-shrink-0 px-3 py-2.5 sm:px-5 sm:py-4 [@media(max-height:500px)]:px-3 [@media(max-height:500px)]:py-1.5 border-b border-slate-800 flex items-center justify-between gap-1.5 sm:gap-2 min-w-0">
          <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1">
            <div className="hidden sm:flex w-9 h-9 flex-shrink-0 rounded-xl bg-rose-500/15 border border-rose-500/30 items-center justify-center text-rose-400">
              <Sparkles className="w-5 h-5" aria-hidden="true" />
            </div>
            <h2
              id="avatar-customizer-title"
              className="min-w-0 flex-1 text-base sm:text-lg font-extrabold text-white leading-tight break-words"
            >
              Customize Avatar
            </h2>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close customize avatar modal"
            className="flex-shrink-0 p-1.5 sm:p-2 text-slate-400 hover:text-white rounded-full bg-slate-800/60 hover:bg-slate-800 transition disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
          >
            <X className="w-4 h-4 sm:w-5 sm:h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="p-2.5 sm:p-4 space-y-3 overflow-y-visible [@media(min-width:640px)_and_(min-height:501px)]:overflow-y-auto [@media(min-width:640px)_and_(min-height:501px)]:flex-1 [@media(min-width:640px)_and_(min-height:501px)]:min-h-0">
          {/* Drawing Stage */}
          <div className="flex flex-col items-center gap-1.5">
            <div
              ref={canvasRef}
              data-testid="avatar-draw-stage"
              role="application"
              aria-label="Draw on your avatar preview"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerEnd}
              onPointerCancel={handlePointerEnd}
              onLostPointerCapture={handlePointerEnd}
              className="relative mt-1 w-full max-w-[9.5rem] sm:max-w-[11rem] aspect-square mx-auto rounded-2xl bg-slate-800/80 border-2 border-indigo-400/50 touch-none select-none cursor-crosshair flex items-center justify-center p-2 shadow-inner"
            >
              <div ref={avatarBoxRef} data-testid="avatar-draw-inner" className="relative w-full h-full">
                <PlayerAvatar
                  avatar={draftAvatar}
                  avatarCustom={hatOnlyCustom}
                  size="2xl"
                  className="!w-full !h-full !text-[min(6.25rem,35vw)] sm:!text-[min(6.75rem,35vw)]"
                />
                <canvas
                  ref={drawCanvasRef}
                  width={AVATAR_CANVAS_SIZE}
                  height={AVATAR_CANVAS_SIZE}
                  data-testid="avatar-draw-canvas"
                  aria-hidden="true"
                  className="absolute inset-0 w-full h-full pointer-events-none"
                />
              </div>
            </div>
            <p className="text-[11px] text-slate-400 text-center">
              Drag directly on your avatar to draw · Unlimited strokes
            </p>
          </div>

          {/* Drawing Toolbar */}
          <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-2.5 sm:p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-center gap-1 sm:gap-1.5" role="group" aria-label="Brush colors">
              {DRAW_COLORS.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  aria-label={`Color ${COLOR_LABELS[hex] || hex}`}
                  aria-pressed={brushColor === hex}
                  onClick={() => setBrushColor(hex)}
                  style={{ backgroundColor: hex }}
                  className={`w-6 h-6 sm:w-7 sm:h-7 rounded-full border-2 flex-shrink-0 transition ${
                    brushColor === hex
                      ? 'border-white scale-110 ring-2 ring-indigo-400'
                      : 'border-slate-700 hover:scale-105'
                  }`}
                />
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-1 min-w-[7rem] max-w-full">
                <label
                  htmlFor="avatar-brush-size"
                  className="text-xs font-semibold text-slate-300 flex-shrink-0"
                >
                  Size
                </label>
                <input
                  id="avatar-brush-size"
                  type="range"
                  min={MIN_DRAW_WIDTH}
                  max={MAX_DRAW_WIDTH}
                  step={1}
                  value={brushWidth}
                  aria-valuetext={`Brush size ${brushWidth}`}
                  onChange={(e) => setBrushWidth(Number(e.target.value))}
                  className="flex-1 min-w-0 w-full accent-indigo-400 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 rounded"
                />
                <span
                  aria-hidden="true"
                  className="w-7 h-7 rounded-lg bg-slate-900 border border-slate-700 flex items-center justify-center flex-shrink-0"
                >
                  <span
                    style={{
                      width: `${Math.max(3, Math.round((brushWidth / MAX_DRAW_WIDTH) * 18))}px`,
                      height: `${Math.max(3, Math.round((brushWidth / MAX_DRAW_WIDTH) * 18))}px`,
                      backgroundColor: brushColor
                    }}
                    className={`rounded-full block ${
                      brushColor === '#0f172a' ? 'ring-1 ring-slate-400/60' : ''
                    }`}
                  />
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 max-w-full">
                <button
                  type="button"
                  disabled={sessionStrokeCount === 0 || busy}
                  onClick={handleUndo}
                  className="max-w-full h-8 px-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed border border-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-1 transition"
                >
                  <Undo2 className="w-3.5 h-3.5 flex-shrink-0" aria-hidden="true" />
                  <span>Undo</span>
                </button>
                <button
                  type="button"
                  disabled={!hasDrawing || busy}
                  onClick={handleClear}
                  className="max-w-full h-8 px-2.5 rounded-lg bg-slate-900 hover:bg-rose-950/60 disabled:opacity-40 disabled:cursor-not-allowed border border-slate-700 hover:border-rose-500/40 text-slate-200 hover:text-rose-200 text-xs font-semibold inline-flex items-center gap-1 transition"
                >
                  <Trash2 className="w-3.5 h-3.5 flex-shrink-0" aria-hidden="true" />
                  <span>Clear</span>
                </button>
              </div>
            </div>
          </div>

          {/* Base Emoji Picker */}
          <div>
            <span id="customizer-emoji-label" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1">
              Base Emoji
            </span>
            <div
              role="group"
              aria-labelledby="customizer-emoji-label"
              className="grid grid-cols-[repeat(auto-fill,minmax(2.5rem,1fr))] gap-1 sm:gap-1.5 p-1.5 sm:p-2 bg-slate-950/60 rounded-2xl border border-slate-800"
            >
              {AVATARS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  aria-label={`Select ${AVATAR_LABELS[emoji] || emoji} emoji`}
                  aria-pressed={draftAvatar === emoji}
                  onClick={() => setDraftAvatar(emoji)}
                  className={`h-9 sm:h-10 flex items-center justify-center text-2xl rounded-xl border transition ${
                    draftAvatar === emoji
                      ? 'bg-rose-500/20 border-rose-500/60 scale-105'
                      : 'border-transparent hover:bg-slate-800/70'
                  }`}
                >
                  <span aria-hidden="true">{emoji}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Hat / Accessory Picker */}
          <div>
            <span id="customizer-hat-label" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1">
              Hat / Accessory
            </span>
            <div
              role="group"
              aria-labelledby="customizer-hat-label"
              className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,4.5rem),1fr))] gap-1.5 p-1.5 sm:p-2 bg-slate-950/60 rounded-2xl border border-slate-800"
            >
              {AVATAR_HATS.map((item) => {
                const selected = draftHat === item.id;
                return (
                  <button
                    key={item.id || 'none'}
                    type="button"
                    aria-pressed={selected}
                    aria-label={`${item.label} accessory`}
                    onClick={() => setDraftHat(item.id)}
                    className={`min-w-0 p-1.5 rounded-xl border flex flex-col items-center justify-center gap-1 transition ${
                      selected
                        ? 'bg-indigo-500/20 border-indigo-400 text-white'
                        : 'bg-slate-900/60 border-slate-800 text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <span aria-hidden="true" className="w-8 h-8 flex items-center justify-center overflow-visible">
                      {item.id ? (
                        <svg viewBox="0 -14 100 90" className="w-8 h-8 overflow-visible">
                          <HatSvg hat={item.id} />
                        </svg>
                      ) : (
                        <span className="text-sm text-slate-400 font-bold">—</span>
                      )}
                    </span>
                    <span className="text-[10px] font-semibold leading-tight text-center break-words max-w-full">
                      {item.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {saveDisabled && (
            <div role="status" aria-live="polite" className="flex items-center gap-2 p-2.5 bg-amber-500/10 border border-amber-500/30 rounded-xl text-amber-200 text-xs">
              <AlertCircle className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">Reconnecting — saving is disabled until you&apos;re back online.</span>
            </div>
          )}

          {displayError && (
            <div role="alert" aria-live="assertive" className="flex items-center gap-2 p-2.5 bg-rose-500/10 border border-rose-500/30 rounded-xl text-rose-200 text-xs">
              <AlertCircle className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{displayError}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex-shrink-0 px-3 py-3 sm:px-5 sm:py-4 border-t border-slate-800 flex flex-wrap items-center justify-end gap-2 bg-slate-900/95">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="min-w-0 max-w-full px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-700 text-slate-200 text-sm font-bold text-center leading-tight transition"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || saveDisabled}
            onClick={handleSave}
            className="min-w-0 max-w-full px-4 py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 disabled:opacity-50 disabled:cursor-not-allowed text-slate-950 text-sm font-black inline-flex flex-wrap items-center justify-center gap-1.5 text-center leading-tight shadow-lg shadow-emerald-500/20 transition"
          >
            <Check className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
            <span>{busy ? 'Saving...' : 'Save Avatar'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
