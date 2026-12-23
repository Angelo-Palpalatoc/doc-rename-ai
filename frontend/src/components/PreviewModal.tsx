"use client";

import { useEffect, useRef, useState } from "react";
import { renderPdfPreview } from "@/lib/ocr/pdf-extract";
import type { EvidenceGrounding } from "@/lib/types";

interface PreviewModalProps {
  file: File;
  previewUrl: string;
  grounding?: EvidenceGrounding[];
  evidenceLabel?: string | null;
  onClose: () => void;
}

const control = "inline-flex min-h-11 min-w-11 items-center justify-center px-3 text-sm hover:bg-white/10 focus-visible:outline focus-visible:outline-2";

export function PreviewModal({
  file, previewUrl, grounding = [], evidenceLabel, onClose,
}: PreviewModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [zoom, setZoom] = useState(100);
  const [mode, setMode] = useState<"highlight" | "full" | "failed">("highlight");
  const [loaded, setLoaded] = useState(false);
  const isImage = file.type.startsWith("image/") || /\.(png|jpe?g)$/i.test(file.name);
  const page = isImage ? 1 : grounding[0]?.page;
  const boxes = grounding.filter(box => box.page === page);
  const canHighlight = !isImage && boxes.length > 0;
  const highlighted = canHighlight && mode === "highlight";

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    if (!highlighted || !canvas.current) return;
    const controller = new AbortController();
    renderPdfPreview(file, page, canvas.current, controller.signal).then(
      () => { if (!controller.signal.aborted) setLoaded(true); },
      () => { if (!controller.signal.aborted) setMode("failed"); },
    );
    return () => controller.abort();
  }, [file, page, highlighted]);

  return (
    <dialog
      ref={dialog}
      onCancel={onClose}
      aria-label={`Preview ${file.name}`}
      className="fixed inset-0 h-[100dvh] max-h-none w-full max-w-none flex-col bg-neutral-900 p-0 text-white open:flex"
    >
      <div className="flex items-center gap-1 border-b border-white/20 px-3 py-1">
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">{file.name}</span>
        {!isImage && (
          <a href={previewUrl} target="_blank" rel="noopener noreferrer" className={control}>
            Open PDF
          </a>
        )}
        <button type="button" onClick={onClose} className={control}>Close</button>
      </div>
      {boxes.length > 0 && (
        <div className="flex max-h-[25dvh] flex-wrap items-center gap-x-3 overflow-auto border-b border-white/20 px-3 py-1 text-sm">
          {canHighlight && (
            <button
              type="button"
              className={`${control} border border-white/40`}
              onClick={() => {
                setLoaded(false);
                setMode(highlighted ? "full" : "highlight");
              }}
            >
              {highlighted ? "Full PDF" : "Highlighted page"}
            </button>
          )}
          <p role="status" className="min-w-0 flex-1 break-words tabular-nums">
            {mode === "failed" ? "Couldn’t render highlights. Showing the full PDF."
              : highlighted && !loaded ? `Loading page ${page}…`
              : mode === "full" ? "Full PDF"
              : `Page ${page} · ${evidenceLabel || "Matched text"}`}
          </p>
        </div>
      )}
      <div className="flex min-h-0 flex-1 overflow-auto p-3">
        {isImage || highlighted ? (
          <div
            className="relative m-auto inline-block shrink-0"
            style={{ width: `${zoom}%` }}
          >
            {isImage ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={previewUrl} alt={file.name} className="block h-auto w-full" />
            ) : (
              <canvas ref={canvas} aria-label={`${file.name}, page ${page}`} className="block h-auto w-full" />
            )}
            {(isImage || loaded) && boxes.map(({ x, y, width, height }, index) => (
              <span
                key={index}
                aria-hidden="true"
                className="pointer-events-none absolute border border-amber-700 bg-amber-400/25"
                style={{
                  left: `${x * 100}%`, top: `${y * 100}%`,
                  width: `${width * 100}%`, height: `${height * 100}%`,
                }}
              />
            ))}
          </div>
        ) : (
          <iframe src={previewUrl} title={file.name} className="mx-auto h-full w-full max-w-5xl bg-white" />
        )}
      </div>
      {(isImage || highlighted) && (
        <div className="flex justify-evenly border-t border-white/20 pb-[env(safe-area-inset-bottom)] tabular-nums">
          <button type="button" onClick={() => setZoom(Math.max(50, zoom - 25))} className={control}>Zoom out</button>
          <button type="button" onClick={() => setZoom(100)} className={control}>Reset ({zoom}%)</button>
          <button type="button" onClick={() => setZoom(Math.min(300, zoom + 25))} className={control}>Zoom in</button>
        </div>
      )}
    </dialog>
  );
}
