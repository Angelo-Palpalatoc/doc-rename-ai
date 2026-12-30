"use client";

import { DocumentPreview } from "./DocumentPreview";
import { reviewReasons } from "@/lib/review";
import type { DocumentItem } from "@/lib/types";

export interface BatchRow {
  item: DocumentItem;
  name: string;
  canApprove: boolean;
  skipped: boolean;
}

interface Props {
  rows: BatchRow[];
  busy: boolean;
  onAdd: () => void;
  onApprove: (id: string) => void;
  onEdit: (id: string, name: string) => void;
  onSkip: (id: string) => void;
  onRestoreSkipped: () => void;
  onClearSkipped: () => void;
  onClearBatch: () => void;
  onRetry: (item: DocumentItem) => void;
}

function reviewMessage(item: DocumentItem) {
  if (item.status === "error") return "Couldn’t read this file";
  if (item.status === "analyzing") return "Reading file…";
  if (item.isDuplicate && !item.reviewApprovedAt) return "This document appears more than once";
  const [reason] = reviewReasons(item);
  switch (reason) {
    case "Low OCR quality": return "Some text was hard to read";
    case "Multiple matches": return "More than one company name found";
    case "Missing name": return "Enter a company name";
    case "Uncertain match": return "Check the suggested name";
    default: return "";
  }
}

export function BatchReview({
  rows,
  busy,
  onAdd,
  onApprove,
  onEdit,
  onSkip,
  onRestoreSkipped,
  onClearSkipped,
  onClearBatch,
  onRetry,
}: Props) {
  const pending = rows.filter(({ item, skipped }) => !item.reviewApprovedAt && !skipped);
  const approvedCount = rows.filter(({ item, skipped }) => !!item.reviewApprovedAt && !skipped).length;
  const skippedCount = rows.filter(({ skipped }) => skipped).length;
  const readCount = rows.filter(({ item }) => item.status !== "analyzing").length;
  const doneCount = approvedCount + skippedCount;

  // Prefer the first ready/error file in queue so users can start reviewing while remaining files scan.
  const active = pending.find(({ item }) => item.status !== "analyzing") ?? pending[0] ?? null;

  const progressPct = rows.length > 0 ? Math.round((doneCount / rows.length) * 100) : 0;

  return (
    <section className="space-y-3">
      {/* Compact top status & add files bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600" role="status">
          <span className="rounded-full border border-slate-200 bg-white px-2.5 py-1 font-medium tabular-nums text-[#162B43]">
            {approvedCount} saved{skippedCount > 0 ? ` · ${skippedCount} skipped` : ""}
          </span>
          {busy && (
            <span className="tabular-nums text-[#0054A4]">
              Reading {readCount} of {rows.length} files…
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClearBatch}
            className="min-h-9 rounded-lg px-2.5 text-xs font-medium text-slate-500 hover:bg-slate-200/70 hover:text-slate-800 disabled:opacity-40"
          >
            Clear batch
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onAdd}
            className="min-h-9 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-[#162B43] hover:bg-slate-50 disabled:opacity-40"
          >
            + Add files
          </button>
        </div>
      </div>

      {/* Progress rail */}
      {active && (
        <div className="flex items-center gap-3">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-200">
            <div
              className="h-full rounded-full bg-[#0054A4] transition-all duration-200 ease-out"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <span className="shrink-0 text-xs font-semibold tabular-nums text-slate-700">
            File {Math.min(doneCount + 1, rows.length)} of {rows.length}
          </span>
        </div>
      )}

      {/* Completion state */}
      {!active ? (
        <div className="rounded-xl border border-slate-200 bg-white px-6 py-10 text-center">
          <h2 className="text-lg font-semibold text-[#162B43]">All documents reviewed</h2>
          <p className="mt-1 text-sm text-slate-600">
            {approvedCount} {approvedCount === 1 ? "file" : "files"} downloaded
            {skippedCount > 0 ? ` · ${skippedCount} skipped` : ""}.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            {skippedCount > 0 && (
              <>
                <button
                  type="button"
                  onClick={onRestoreSkipped}
                  className="min-h-10 rounded-full bg-[#0054A4] px-5 text-sm font-semibold text-white hover:bg-[#00468a]"
                >
                  Review {skippedCount} skipped
                </button>
                <button
                  type="button"
                  onClick={onClearSkipped}
                  className="min-h-10 rounded-full px-4 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                >
                  Clear skipped
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onAdd}
              className="min-h-10 rounded-full border border-slate-300 bg-white px-5 text-sm font-semibold text-[#162B43] hover:bg-slate-50"
            >
              Choose more files
            </button>
          </div>
        </div>
      ) : (
        /* Split-screen 1-by-1 review workspace */
        <div className="grid items-stretch gap-3.5 md:grid-cols-[minmax(0,1.35fr)_minmax(270px,1fr)]">
          {/* Left: Document Preview (focused on suggested name source) */}
          {active.item.previewUrl ? (
            <DocumentPreview
              key={`preview-${active.item.id}`}
              file={active.item.file}
              previewUrl={active.item.previewUrl}
              grounding={active.item.analysis?.evidence_grounding}
              evidenceLabel={active.item.analysis?.evidence}
            />
          ) : (
            <div className="flex h-[360px] items-center justify-center rounded-xl border border-slate-200 bg-white text-sm text-slate-500 md:h-[460px]">
              Preview unavailable
            </div>
          )}

          {/* Right: Suggested Name Input + Approve & Save + subtle Skip */}
          <form
            key={`form-${active.item.id}`}
            onSubmit={event => {
              event.preventDefault();
              if (!active.canApprove) return;
              onApprove(active.item.id);
            }}
            className="flex flex-col justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4"
          >
            <div className="space-y-4">
              {/* Status indicator */}
              {active.item.status === "analyzing" ? (
                <p role="status" className="text-sm font-medium text-[#0054A4]">
                  Reading document…
                </p>
              ) : (() => {
                const message = reviewMessage(active.item);
                if (message) {
                  return (
                    <span className="inline-flex items-center rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-900">
                      {message}
                    </span>
                  );
                }
                const pct = active.item.analysis?.confidence != null
                  ? Math.round(active.item.analysis.confidence * 100)
                  : null;
                return (
                  <span className="inline-flex items-center rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-800">
                    {pct !== null ? `High confidence (${pct}%)` : "Ready to save"}
                  </span>
                );
              })()}

              {active.item.status === "ready" && active.item.analysis && (
                <>
                  <div>
                    <label
                      htmlFor="batch-company-input"
                      className="mb-1.5 block text-xs font-semibold text-slate-700"
                    >
                      Suggested company name
                    </label>
                    <input
                      id="batch-company-input"
                      type="text"
                      autoComplete="off"
                      value={active.item.editedName}
                      onChange={event => onEdit(active.item.id, event.currentTarget.value)}
                      placeholder="Enter company name"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-medium text-[#162B43] focus:border-[#0054A4] focus:outline-none focus:ring-2 focus:ring-[#0054A4]/20"
                    />
                  </div>

                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
                    <p className="text-[11px] text-slate-500">Will download as</p>
                    <p className="mt-0.5 break-all font-mono text-xs text-[#162B43]">
                      {active.name || "Enter a company name"}
                    </p>
                  </div>
                </>
              )}

              {active.item.status === "error" && (
                <p className="text-sm text-slate-600">
                  We couldn’t extract text from this file. You can retry reading it or skip it for now.
                </p>
              )}
            </div>

            <div className="space-y-2.5">
              {active.item.status === "error" ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onRetry(active.item)}
                  className="min-h-11 w-full rounded-full bg-[#0054A4] px-4 text-sm font-semibold text-white hover:bg-[#00468a] disabled:opacity-40"
                >
                  Try again
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!active.canApprove}
                  className="min-h-11 w-full rounded-full bg-[#0054A4] px-4 text-sm font-semibold text-white hover:bg-[#00468a] disabled:opacity-40"
                >
                  Approve &amp; Save
                </button>
              )}

              <div className="flex justify-end pt-0.5">
                <button
                  type="button"
                  onClick={() => onSkip(active.item.id)}
                  className="rounded-md px-2 py-1 text-xs font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                >
                  Skip file
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Subtle footer hint + skipped recovery */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
        <span>Scroll over preview to zoom · Drag to pan · Double-click to re-center</span>
        {active && skippedCount > 0 && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onRestoreSkipped}
              className="rounded-md px-2 py-1 font-semibold text-[#0054A4] hover:bg-blue-50"
            >
              Review skipped ({skippedCount})
            </button>
            <button
              type="button"
              onClick={onClearSkipped}
              className="rounded-md px-2 py-1 font-medium text-slate-500 hover:bg-slate-200/70 hover:text-slate-800"
            >
              Clear skipped
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
