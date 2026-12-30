"use client";

import { useEffect, useRef, type ComponentProps } from "react";
import { X } from "lucide-react";
import { DocumentPreview } from "./DocumentPreview";

interface PreviewModalProps extends ComponentProps<typeof DocumentPreview> {
  onClose: () => void;
}

export function PreviewModal({ onClose, ...preview }: PreviewModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      onCancel={onClose}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
      aria-labelledby="document-preview-title"
      className="fixed bottom-auto left-1/2 right-auto top-1/2 !m-0 max-h-[90dvh] w-[min(760px,calc(100%-1.5rem))] max-w-none -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-2xl bg-white p-0 text-[#162B43] shadow-xl backdrop:bg-slate-900/40"
    >
      <header className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2">
        <h2 id="document-preview-title" title={preview.file.name} className="min-w-0 truncate text-sm font-semibold">
          {preview.file.name}
        </h2>
        <button type="button" onClick={onClose} aria-label="Close preview"
          className="flex size-10 shrink-0 items-center justify-center rounded-lg text-[#0054A4] hover:bg-blue-50">
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <DocumentPreview {...preview} />
    </dialog>
  );
}
