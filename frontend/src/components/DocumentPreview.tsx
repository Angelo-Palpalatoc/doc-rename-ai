"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { renderPdfPreview } from "@/lib/ocr/pdf-extract";
import type { EvidenceGrounding } from "@/lib/types";

interface PreviewProps {
  file: File;
  previewUrl: string;
  grounding?: EvidenceGrounding[];
  evidenceLabel?: string | null;
}

interface ViewTransform {
  zoom: number;
  x: number;
  y: number;
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;

function evidenceBounds(boxes: EvidenceGrounding[]) {
  if (!boxes.length) return null;
  const left = Math.min(...boxes.map(box => box.x));
  const top = Math.min(...boxes.map(box => box.y));
  const right = Math.max(...boxes.map(box => box.x + box.width));
  const bottom = Math.max(...boxes.map(box => box.y + box.height));
  return {
    cx: (left + right) / 2,
    cy: (top + bottom) / 2,
    width: Math.max(0.15, right - left),
    height: Math.max(0.05, bottom - top),
  };
}

function initialTransform(
  viewportWidth: number,
  viewportHeight: number,
  docWidth: number,
  docHeight: number,
  boxes: EvidenceGrounding[],
): ViewTransform {
  const fitZoom = Math.min(viewportWidth / docWidth, viewportHeight / docHeight) * 0.94;
  const bounds = evidenceBounds(boxes);
  if (!bounds) {
    const zoom = Math.max(MIN_ZOOM, Math.min(1.5, fitZoom));
    return {
      zoom,
      x: (viewportWidth - docWidth * zoom) / 2,
      y: Math.max(12, (viewportHeight - docHeight * zoom) / 2),
    };
  }

  // Zoom in so the highlighted company name region is readable with surrounding context.
  const targetWidthZoom = (viewportWidth * 0.78) / Math.max(docWidth * bounds.width, docWidth * 0.42);
  const targetHeightZoom = (viewportHeight * 0.55) / Math.max(docHeight * bounds.height, docHeight * 0.14);
  const zoom = Math.max(fitZoom * 1.15, Math.min(2.4, Math.min(targetWidthZoom, targetHeightZoom)));

  return {
    zoom,
    x: viewportWidth / 2 - docWidth * bounds.cx * zoom,
    y: viewportHeight * 0.44 - docHeight * bounds.cy * zoom,
  };
}

export function DocumentPreview({ file, previewUrl, grounding = [] }: PreviewProps) {
  const isImage = file.type.startsWith("image/") || /\.(png|jpe?g)$/i.test(file.name);
  const pages = Array.from(new Set(grounding.map(box => box.page)));
  const [selectedPage, setSelectedPage] = useState<number | null>(null);
  const page = isImage ? 1 : selectedPage && pages.includes(selectedPage) ? selectedPage : pages[0] ?? 1;
  const boxes = grounding.filter(box => box.page === page);

  return (
    <section aria-label="Document preview" className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
        <span className="min-w-0 truncate font-semibold text-[#162B43]" title={file.name}>
          {file.name}
        </span>
        <div className="flex shrink-0 items-center gap-3">
          {!isImage && pages.length > 1 && (
            <label className="flex items-center gap-1">
              <span>Page</span>
              <select
                value={page}
                className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-xs text-[#162B43]"
                onChange={event => setSelectedPage(Number(event.currentTarget.value))}
              >
                {pages.map(number => <option key={number} value={number}>{number}</option>)}
              </select>
            </label>
          )}
          <span className="hidden text-[11px] text-slate-500 sm:inline">Scroll to zoom</span>
          {!isImage && (
            <a
              href={previewUrl}
              target="_blank"
              rel="noreferrer"
              className="whitespace-nowrap font-medium text-[#0054A4] hover:underline"
            >
              Open PDF
            </a>
          )}
        </div>
      </div>

      <PreviewViewport
        key={`${file.name}-${page}`}
        file={file}
        previewUrl={previewUrl}
        page={page}
        isImage={isImage}
        boxes={boxes}
      />
    </section>
  );
}

function PreviewViewport({ file, previewUrl, page, isImage, boxes }: {
  file: File;
  previewUrl: string;
  page: number;
  isImage: boolean;
  boxes: EvidenceGrounding[];
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [transform, setTransform] = useState<ViewTransform>({ zoom: 1, x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [zoomToast, setZoomToast] = useState<string | null>(null);

  const dragOriginRef = useRef<{ pointerX: number; pointerY: number; startX: number; startY: number } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showZoomToast = useCallback((zoomValue: number) => {
    setZoomToast(`${Math.round(zoomValue * 100)}%`);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setZoomToast(null), 900);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const recenter = useCallback((docSize: { width: number; height: number }) => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const vw = viewport.clientWidth || 480;
    const vh = viewport.clientHeight || 420;
    setTransform(initialTransform(vw, vh, docSize.width, docSize.height, boxes));
  }, [boxes]);

  useEffect(() => {
    const target = canvasRef.current;
    if (isImage || !target) return;
    const controller = new AbortController();
    renderPdfPreview(file, page, target, controller.signal).then(
      () => {
        if (!controller.signal.aborted) {
          const nextSize = { width: target.width, height: target.height };
          setSize(nextSize);
          recenter(nextSize);
        }
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [file, page, isImage, recenter]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = viewport.getBoundingClientRect();
      const cursorX = event.clientX - rect.left;
      const cursorY = event.clientY - rect.top;
      const factor = event.deltaY < 0 ? 1.12 : 0.89;

      setTransform(prev => {
        const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, prev.zoom * factor));
        const ratio = nextZoom / prev.zoom;
        showZoomToast(nextZoom);
        return {
          zoom: nextZoom,
          x: cursorX - (cursorX - prev.x) * ratio,
          y: cursorY - (cursorY - prev.y) * ratio,
        };
      });
    };

    viewport.addEventListener("wheel", handleWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", handleWheel);
  }, [showZoomToast]);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !size) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragOriginRef.current = {
      pointerX: event.clientX,
      pointerY: event.clientY,
      startX: transform.x,
      startY: transform.y,
    };
    setDragging(true);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin) return;
    setTransform(prev => ({
      ...prev,
      x: origin.startX + (event.clientX - origin.pointerX),
      y: origin.startY + (event.clientY - origin.pointerY),
    }));
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragOriginRef.current) return;
    dragOriginRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  return (
    <div
      ref={viewportRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onDoubleClick={() => {
        if (!size) return;
        recenter(size);
        showZoomToast(initialTransform(
          viewportRef.current?.clientWidth || 480,
          viewportRef.current?.clientHeight || 420,
          size.width,
          size.height,
          boxes,
        ).zoom);
      }}
      className={`relative h-[360px] select-none overflow-hidden overscroll-contain bg-slate-200/80 touch-none md:h-[460px] ${
        dragging ? "cursor-grabbing" : "cursor-grab"
      }`}
    >
      {!size && (
        <div className="flex h-full items-center justify-center p-4">
          <p role="status" className="text-sm text-slate-600">
            {failed ? "Preview unavailable." : "Loading preview…"}
          </p>
        </div>
      )}

      <div
        hidden={!size}
        className="absolute left-0 top-0 origin-top-left bg-white shadow-sm"
        style={{
          width: size ? `${size.width}px` : undefined,
          height: size ? `${size.height}px` : undefined,
          transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.zoom})`,
        }}
      >
        {isImage ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={previewUrl}
            alt={file.name}
            draggable={false}
            className="block h-full w-full"
            onLoad={event => {
              const nextSize = {
                width: event.currentTarget.naturalWidth,
                height: event.currentTarget.naturalHeight,
              };
              setSize(nextSize);
              recenter(nextSize);
            }}
            onError={() => setFailed(true)}
          />
        ) : (
          <canvas
            ref={canvasRef}
            aria-label={`Page ${page} of ${file.name}`}
            className="block h-full w-full"
          />
        )}

        {!!size && boxes.map(({ x, y, width, height }, index) => (
          <span
            key={index}
            aria-hidden="true"
            data-source-outline=""
            className="pointer-events-none absolute rounded-[2px] bg-red-500/10 outline outline-2 outline-red-600"
            style={{
              left: `${x * 100}%`,
              top: `${y * 100}%`,
              width: `${width * 100}%`,
              height: `${height * 100}%`,
            }}
          />
        ))}
      </div>

      {zoomToast && (
        <div
          aria-live="polite"
          className="pointer-events-none absolute bottom-2.5 right-2.5 rounded-md bg-slate-900/80 px-2 py-0.5 text-[11px] font-medium tabular-nums text-white"
        >
          {zoomToast}
        </div>
      )}
    </div>
  );
}
