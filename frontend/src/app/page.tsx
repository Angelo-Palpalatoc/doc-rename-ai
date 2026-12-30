"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AppLogo,
  AttachmentIcon,
  HouseIcon,
} from "@/components/AuthenticIcons";
import { Camera, LockKeyhole, Upload } from "lucide-react";
import { BatchReview } from "@/components/BatchReview";
import { PreviewModal } from "@/components/PreviewModal";
import {
  analyzeDocument,
  fetchHealth,
  uploadCompanyList,
} from "@/lib/api";
import { clearCompanies, confirmedCompany, loadCompanies, rememberCompany } from "@/lib/company-memory";
import { reviewReasons } from "@/lib/review";
import { allocateFilename } from "@/lib/rules";
import { filenameFormats, formattedStem, type FilenameFormat } from "@/lib/filename-format";
import { clearModelCache } from "@/lib/model-loader";
import type { DocumentItem, HealthResponse } from "@/lib/types";

type AppScreen = "HOME" | "SINGLE" | "BATCH";

interface HistoryEntry {
  id: string;
  target: string;
  source: string;
  timestamp: string;
  sha256: string;
}

function makeId(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `doc-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function makeDocument(file: File): DocumentItem {
  return {
    id: makeId(), file, previewUrl: URL.createObjectURL(file), status: "analyzing",
    editedName: "", approved: false, isDuplicate: false,
  };
}

function isSupported(file: File) {
  return /\.(pdf|png|jpe?g)$/i.test(file.name);
}

function exportItem(item: DocumentItem, format: FilenameFormat) {
  return {
    targetName: formattedStem(item.editedName, item.analysis?.document_date, format),
    documentDate: item.isDuplicate || format !== "company" ? null : item.analysis?.document_date,
  };
}

function saveProposal(item: DocumentItem | null | undefined, history: HistoryEntry[], format: FilenameFormat) {
  if (!item?.analysis) return { filename: "", error: "" };
  try {
    const { targetName, documentDate } = exportItem(item, format);
    const filename = allocateFilename(
      targetName, item.analysis.extension, history.map(entry => entry.target),
      history.some(entry => entry.sha256 === item.analysis?.sha256) ? null : documentDate,
    );
    return { filename, error: "" };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return { filename: "", error: error.message };
  }
}

function CompanyConfirmation({ suggestion }: { suggestion?: string | null }) {
  return (
    <div className="space-y-2 text-sm text-[#162B43]">
      <label className="block">
        Company name to remember
        <input name="company" defaultValue={suggestion ?? ""} maxLength={180}
          className="mt-1 w-full rounded-lg border p-2" />
      </label>
      <label>
        <input type="checkbox" name="confirmed" /> Remember this company name in this browser
      </label>
    </div>
  );
}

function ReviewStatus({ item }: { item: DocumentItem }) {
  if (item.status !== "ready" || !item.analysis) return null;
  const reasons = reviewReasons(item);
  return reasons.length ? <p className="mb-2 text-sm text-amber-800">Check the company name before saving.</p> : null;
}

export default function HomePage() {
  const [screen, setScreen] = useState<AppScreen>("HOME");
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [useLlmFallback, setUseLlmFallback] = useState(false);

  const [verified, setVerified] = useState<string[]>([]);
  const [memoryError, setMemoryError] = useState<string | null>(null);

  const updateMemory = (action: () => string[], failure: string) => {
    try {
      setVerified(action());
      setMemoryError(null);
    } catch {
      setMemoryError(failure);
    }
  };

  const remember = (form: HTMLFormElement) => {
    const name = confirmedCompany(new FormData(form));
    if (!name) return;
    updateMemory(
      () => rememberCompany(name),
      "Could not remember this name. Check browser storage or clear saved names."
    );
  };

  // Optional company registry
  const [companies, setCompanies] = useState<string[]>([]);
  const [companyFilename, setCompanyFilename] = useState<string | null>(null);
  const [manageListOpen, setManageListOpen] = useState(false);

  // Single Document state
  const [singleItem, setSingleItem] = useState<DocumentItem | null>(null);
  const [singleProgress, setSingleProgress] = useState<number | null>(null);
  const [singleSavedName, setSingleSavedName] = useState<string | null>(null);
  const [singleConfirmOpen, setSingleConfirmOpen] = useState(false);
  const [singleEvidenceOpen, setSingleEvidenceOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  // Batch Files state
  const [batchItems, setBatchItems] = useState<DocumentItem[]>([]);
  const [skippedIds, setSkippedIds] = useState<string[]>([]);
  const [format, setFormat] = useState<FilenameFormat>("company");
  const [dragging, setDragging] = useState(false);

  // Shared dialogs, history, snackbar, viewer
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [viewerItem, setViewerItem] = useState<DocumentItem | null>(null);
  const [snackbarMessage, setSnackbarMessage] = useState<string | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const companyListInputRef = useRef<HTMLInputElement>(null);
  const singleNameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    updateMemory(loadCompanies, "Could not read saved names. Check browser storage or clear saved names.");
    fetchHealth().then(setHealth).catch(() => setHealth(null));
    try {
      const saved = localStorage.getItem("docrename-filename-format");
      if (filenameFormats.some(option => option.value === saved)) setFormat(saved as FilenameFormat);
    } catch {
      // The current session still works when browser storage is unavailable.
    }
  }, []);

  useEffect(() => {
    if (!snackbarMessage) return;
    const timer = window.setTimeout(() => setSnackbarMessage(null), 3000);
    return () => window.clearTimeout(timer);
  }, [snackbarMessage]);

  const savedHashes = useMemo(
    () => new Set(history.map((h) => h.sha256)),
    [history]
  );

  const analyzeSingle = async (item: DocumentItem) => {
    setInlineError(null);
    setSingleSavedName(null);
    setSingleProgress(5);
    setSingleItem({ ...item, status: "analyzing", analysis: undefined });
    try {
      const analysis = await analyzeDocument(item.file, companies, useLlmFallback, setSingleProgress, verified);
      setSingleItem({
        ...item, status: "ready", analysis, editedName: analysis.suggested_name ?? "",
        isDuplicate: savedHashes.has(analysis.sha256),
      });
    } catch {
      setInlineError("Couldn’t read this file. Try again or choose a different document.");
      setSingleItem({ ...item, status: "error", analysis: undefined });
    }
  };

  const handleAnalyzeSingle = () => {
    if (singleItem) void analyzeSingle(singleItem);
  };

  const handleSelectSingleFile = (file: File) => {
    if (working) return;
    if (!isSupported(file)) {
      setInlineError("Choose a PDF, JPG or PNG file.");
      return;
    }
    setSingleConfirmOpen(false);
    setMoreMenuOpen(false);
    if (singleItem?.previewUrl) URL.revokeObjectURL(singleItem.previewUrl);
    setScreen("SINGLE");
    void analyzeSingle(makeDocument(file));
  };

  const triggerDownload = (file: File, filename: string) => {
    const url = URL.createObjectURL(file);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleConfirmSingleSave = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!singleItem || !singleItem.analysis) return;
    const target = singleProposal;
    if (!target) return;

    triggerDownload(singleItem.file, target);
    remember(event.currentTarget);
    setHistory((prev) => [
      {
        id: makeId(),
        target,
        source: singleItem.file.name,
        timestamp: new Date().toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        }),
        sha256: singleItem.analysis!.sha256,
      },
      ...prev,
    ]);
    setSingleConfirmOpen(false);
    setSingleSavedName(target);
    setSnackbarMessage("✓ File saved");
  };

  const analyzeBatch = async (items: DocumentItem[], previous: DocumentItem[]) => {
    const seen = new Set(savedHashes);
    for (const item of previous) if (item.analysis) seen.add(item.analysis.sha256);
    for (const entry of items) {
      try {
        const analysis = await analyzeDocument(entry.file, companies, useLlmFallback, undefined, verified);
        const isDuplicate = seen.has(analysis.sha256);
        seen.add(analysis.sha256);
        setBatchItems(prev => prev.map(item => item.id === entry.id ? {
          ...item, status: "ready", analysis, editedName: analysis.suggested_name ?? "", isDuplicate,
        } : item));
      } catch {
        setBatchItems(prev => prev.map(item => item.id === entry.id ? { ...item, status: "error" } : item));
      }
    }
  };

  const handleFiles = (files: File[], append: boolean) => {
    if (working || !files.length) return;
    const supported = files.filter(isSupported);
    if (!supported.length) {
      setInlineError("Choose PDF, JPG or PNG files.");
      return;
    }
    if (files.length === 1 && !append) {
      handleSelectSingleFile(supported[0]);
      return;
    }

    const previous = append ? batchItems : [];
    if (!append) {
      batchItems.forEach(item => { if (item.previewUrl) URL.revokeObjectURL(item.previewUrl); });
      setSkippedIds([]);
    }
    const incoming = supported.map(makeDocument);
    setBatchItems([...previous, ...incoming]);
    setInlineError(supported.length < files.length ? "Some files were skipped. Choose PDF, JPG or PNG files." : null);
    setScreen("BATCH");
    void analyzeBatch(incoming, previous);
  };

  const retryBatchItem = (item: DocumentItem) => {
    if (working) return;
    setBatchItems(prev => prev.map(doc => doc.id === item.id ? { ...doc, status: "analyzing" } : doc));
    void analyzeBatch([item], batchItems.filter(doc => doc.id !== item.id));
  };

  const approveAndSaveBatchItem = (id: string) => {
    const item = batchItems.find(doc => doc.id === id);
    if (!item || item.status !== "ready" || !item.analysis || item.reviewApprovedAt) return;
    const { filename } = saveProposal(item, history, format);
    if (!filename) return;

    triggerDownload(item.file, filename);
    const now = new Date();
    setHistory(prev => [
      {
        id: makeId(),
        target: filename,
        source: item.file.name,
        timestamp: now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        sha256: item.analysis!.sha256,
      },
      ...prev,
    ]);
    setBatchItems(prev => prev.map(doc => doc.id === id ? {
      ...doc, approved: true, reviewApprovedAt: now.toISOString(),
    } : doc));
    setSnackbarMessage(`Downloaded ${filename}`);
  };

  const editBatchName = (id: string, name: string) => {
    setBatchItems(prev => prev.map(item => item.id === id ? {
      ...item, editedName: name, approved: false, reviewApprovedAt: undefined,
    } : item));
  };

  const skipBatchItem = (id: string) => {
    setSkippedIds(prev => prev.includes(id) ? prev : [...prev, id]);
    setBatchItems(prev => prev.map(item => item.id === id ? { ...item, approved: false, reviewApprovedAt: undefined } : item));
  };

  const restoreSkipped = () => {
    setSkippedIds([]);
  };

  const clearSkipped = () => {
    const skippedSet = new Set(skippedIds);
    batchItems.forEach(item => {
      if (skippedSet.has(item.id) && item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    });
    const remaining = batchItems.filter(item => !skippedSet.has(item.id));
    setBatchItems(remaining);
    setSkippedIds([]);
    if (remaining.length === 0) setScreen("HOME");
  };

  const clearBatch = () => {
    if (working) return;
    batchItems.forEach(item => {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    });
    setBatchItems([]);
    setSkippedIds([]);
    setScreen("HOME");
    setSnackbarMessage("Batch cleared");
  };

  const handleImportCompanyList = async (file: File) => {
    setInlineError(null);
    try {
      const res = await uploadCompanyList(file);
      if (res.companies.length === 0) throw new Error("No company names found in this file.");
      setCompanies(res.companies);
      setCompanyFilename(res.source_filename);
    } catch (err) {
      setInlineError(
        err instanceof Error ? err.message : "Failed to import company list."
      );
    }
  };

  const { filename: singleProposal, error: singleNameError } = saveProposal(singleItem, history, format);
  const singleBusy = singleItem?.status === "analyzing";
  const batchBusy = batchItems.some(item => item.status === "analyzing");
  const working = singleBusy || batchBusy;
  const batchRows = batchItems.map(item => {
    const proposal = saveProposal(item, history, format);
    return {
      item,
      name: proposal.filename,
      canApprove: item.status === "ready" && !!proposal.filename,
      skipped: skippedIds.includes(item.id),
    };
  });

  const changeFormat = (value: FilenameFormat) => {
    if (value === format) return;
    setFormat(value);
    try {
      localStorage.setItem("docrename-filename-format", value);
    } catch {
      // The selected format still works for the current session.
    }
  };

  const companyListRow = (
    <>
      <div className="flex items-center justify-between gap-3 py-1">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-[#162B43]">Company list</p>
          <p className="truncate text-xs text-[#536477]">
            {companies.length === 0
              ? "Optional"
              : `${companyFilename} · ${companies.length} companies`}
          </p>
        </div>
        <button
          type="button"
          onClick={() =>
            companies.length === 0
              ? companyListInputRef.current?.click()
              : setManageListOpen(true)
          }
          className="shrink-0 rounded-lg px-3 py-1.5 text-sm font-medium text-[#0054A4] hover:bg-[#0054A4]/10"
        >
          {companies.length === 0 ? "Import Excel" : "Change"}
        </button>
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-neutral-200 text-xs text-neutral-700">
        <p className="py-2" role="status">
          {memoryError ?? `Confirmed names saved in this browser (${verified.length})`}
        </p>
        {(verified.length > 0 || memoryError) && (
          <button
            type="button"
            className="min-h-11 shrink-0 px-3 font-medium underline focus-visible:outline-2"
            onClick={() => updateMemory(() => {
              clearCompanies();
              return [];
            }, "Could not clear names. Allow browser storage and try again.")}
          >
            Clear names
          </button>
        )}
      </div>
    </>
  );

  return (
    <div className="flex min-h-[100dvh] flex-col overflow-x-hidden bg-[#F3F6FA] text-[#162B43]">
      {/* Hidden file inputs */}
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleSelectSingleFile(f);
          e.target.value = "";
        }}
      />
      <input
        ref={fileInputRef} type="file" multiple accept=".pdf,.png,.jpg,.jpeg" className="hidden"
        onChange={event => {
          handleFiles(Array.from(event.currentTarget.files ?? []), screen === "BATCH");
          event.currentTarget.value = "";
        }}
      />
      <input
        ref={companyListInputRef}
        type="file"
        accept=".xlsx,.csv"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleImportCompanyList(f);
          e.target.value = "";
        }}
      />

      {/* Top App Bar (mirrors DemoScreen.kt lines 153-173) */}
      <header className="sticky top-0 z-20 bg-white shadow-xs">
        <div className="mx-auto flex max-w-4xl items-center gap-2 px-3 py-2.5">
          {screen !== "HOME" && (
            <button
              type="button"
              onClick={() => {
                setScreen("HOME");
                setInlineError(null);
              }}
              aria-label="Home"
              disabled={working}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#0054A4] hover:bg-[#0054A4]/10"
            >
              <HouseIcon className="h-6 w-6" />
            </button>
          )}

          <div className="flex min-w-0 flex-1 items-center justify-between gap-2 pl-1">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <AppLogo className="h-6 w-6" />
                <h1 className="truncate text-lg font-bold tracking-tight text-[#162B43]">
                  DocRename AI
                </h1>
              </div>
            </div>

          </div>
        </div>
      </header>

      {/* Main Content Body */}
      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-3 px-4 py-4">
        {/* Busy progress bar */}
        {singleBusy && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs font-semibold text-[#0054A4]">
              <span>Reading document…</span>
              {singleProgress !== null && <span>{singleProgress}%</span>}
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-[#0054A4]/20">
              {singleProgress !== null ? (
                <div
                  className="h-full rounded-full bg-[#0054A4] transition-all duration-200 ease-out"
                  style={{ width: `${Math.max(5, singleProgress)}%` }}
                />
              ) : (
                <div className="progress-indeterminate h-full rounded-full bg-[#0054A4]" />
              )}
            </div>
          </div>
        )}

        {/* Inline Error Notice */}
        {inlineError && (
          <div className="flex items-center justify-between gap-2 rounded-[10px] bg-[#B51F32]/[0.08] px-3 py-2.5">
            <p role="alert" className="text-sm font-medium text-[#B51F32]">{inlineError}</p>
            <button
              type="button"
              onClick={() => setInlineError(null)}
              aria-label="Dismiss message"
              className="px-2 text-lg leading-none text-[#B51F32]"
            >
              ×
            </button>
          </div>
        )}

        {screen === "HOME" && (
          <section className="mx-auto w-full max-w-xl py-10 text-center sm:py-14">
            <h2 className="text-3xl font-semibold tracking-tight sm:text-4xl">Rename your documents</h2>
            <p className="mt-3 text-sm text-slate-600 sm:text-base">Choose files, review the suggested names, and save renamed copies.</p>
            <div
              onDragOver={event => { event.preventDefault(); setDragging(true); }}
              onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }}
              onDrop={event => {
                event.preventDefault();
                setDragging(false);
                handleFiles(Array.from(event.dataTransfer.files), false);
              }}
              className={`mt-7 rounded-2xl border-2 border-dashed p-8 sm:p-10 ${dragging ? "border-[#0054A4] bg-blue-50" : "border-slate-300 bg-white"}`}
            >
              <Upload aria-hidden="true" className="mx-auto mb-4 text-[#0054A4]" size={30} />
              <p className="text-sm font-medium">Drag and drop files here</p>
              <button type="button" onClick={() => fileInputRef.current?.click()}
                className="mt-4 min-h-11 rounded-lg bg-[#0054A4] px-6 text-sm font-semibold text-white hover:bg-[#00468a]">
                Choose files
              </button>
              <p className="mt-3 text-xs text-slate-600">PDF, JPG, PNG</p>
            </div>
            <p className="mt-4 flex items-center justify-center gap-2 text-sm text-slate-600">
              <LockKeyhole aria-hidden="true" size={15} /> Your original files stay on your device.
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-3 text-sm font-semibold text-[#0054A4]">
              <button type="button" className="flex min-h-10 items-center gap-2 px-2 hover:underline" onClick={() => cameraInputRef.current?.click()}>
                <Camera size={16} aria-hidden="true" /> Use camera
              </button>
              {batchItems.length > 0 && <button type="button" className="min-h-10 px-2 hover:underline" onClick={() => setScreen("BATCH")}>Resume batch</button>}
              {singleItem && <button type="button" className="min-h-10 px-2 hover:underline" onClick={() => setScreen("SINGLE")}>Resume single file</button>}
            </div>
          </section>
        )}

        {/* SINGLE DOCUMENT SCREEN (mirrors DemoScreen.kt lines 236-278) */}
        {screen === "SINGLE" && (
          <div className="grid flex-1 gap-4 md:grid-cols-2 md:items-start">
            {/* Left / Top Source Column */}
            <div className="flex flex-col gap-3">
              <div className="rounded-2xl bg-white px-4 py-3 shadow-xs space-y-2">
                {companyListRow}

                {/* FileAttachment Card (mirrors lines 359-387) */}
                {singleItem && (
                  <button
                    type="button"
                    disabled={singleBusy}
                    onClick={() => setViewerItem(singleItem)}
                    className="flex w-full items-center gap-3 rounded-xl border border-slate-200 bg-[#F3F6FA] p-3 text-left transition-colors hover:border-[#0054A4]/40 disabled:opacity-40"
                  >
                    <div
                      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[9px] ${
                        singleItem.file.type.startsWith("image/")
                          ? "bg-[#0054A4]/10"
                          : "bg-[#B51F32]/10"
                      }`}
                    >
                      <AttachmentIcon
                        isImage={singleItem.file.type.startsWith("image/")}
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-[#162B43]">
                        {singleItem.file.name}
                      </p>
                      <p className="text-[11px] font-medium uppercase text-[#536477]">
                        {singleItem.file.name.split(".").pop() || "FILE"} · Tap
                        to preview
                      </p>
                    </div>
                    <svg
                      viewBox="0 0 16 16"
                      className="h-4 w-4 shrink-0 text-[#536477]"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.8}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M5.5 3.2 L11.2 8 L5.5 12.8" />
                    </svg>
                  </button>
                )}

                {singleItem?.analysis?.ambiguous && !singleItem.isDuplicate && (
                  <p className="text-xs font-medium text-[#805300]">
                    Multiple company names detected. Review the document and
                    confirm the exact name.
                  </p>
                )}
              </div>

              {/* Desktop Input Actions */}
              <div className="hidden gap-2 md:flex">
                <button
                  type="button"
                  disabled={singleBusy}
                  onClick={() => cameraInputRef.current?.click()}
                  className="flex-1 rounded-full bg-[#0054A4] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#00468a] disabled:opacity-40"
                >
                  Scan with camera
                </button>
                <button
                  type="button"
                  disabled={singleBusy}
                  onClick={() => fileInputRef.current?.click()}
                  className="flex-1 rounded-full border border-[#0054A4] bg-white px-4 py-2.5 text-sm font-semibold text-[#0054A4] hover:bg-[#0054A4]/5 disabled:opacity-40"
                >
                  Open file
                </button>
              </div>
            </div>

            {/* Right / Bottom Review Column */}
            <div className="flex flex-col gap-3">
              {singleSavedName && (
                <div className="rounded-[10px] bg-[#14643C]/[0.08] px-3.5 py-3 space-y-1">
                  <p className="text-sm font-semibold text-[#14643C]">
                    File saved
                  </p>
                  <p className="text-xs text-[#162B43] break-all">
                    {singleSavedName}
                  </p>
                </div>
              )}

              {singleItem?.isDuplicate && !singleSavedName && (
                <div className="rounded-[10px] bg-[#805300]/[0.08] px-3.5 py-3 space-y-1">
                  <p className="text-sm font-semibold text-[#805300]">
                    This file was renamed earlier
                  </p>
                  <p className="text-xs text-[#536477]">
                    You can save another copy if you need one.
                  </p>
                </div>
              )}

              {singleItem &&
                !singleItem.analysis &&
                !singleBusy &&
                !singleSavedName && (
                  <button
                    type="button"
                    onClick={handleAnalyzeSingle}
                    className="w-full rounded-full bg-[#0054A4] px-5 py-3 text-sm font-semibold text-white shadow-xs hover:bg-[#00468a]"
                  >
                    Try again
                  </button>
                )}

              {singleItem?.analysis &&
                !singleBusy &&
                !singleSavedName && (
                  <div className="rounded-2xl bg-white p-4 shadow-xs space-y-4">
                    <div>
                      <ReviewStatus item={singleItem} />
                      <label
                        htmlFor="company-name-input"
                        className="mb-1 block text-xs font-medium text-[#536477]"
                      >
                        Company name
                      </label>
                      <input
                        ref={singleNameInputRef}
                        id="company-name-input"
                        type="text"
                        value={singleItem.editedName}
                        onChange={(e) =>
                          setSingleItem((prev) =>
                            prev
                              ? { ...prev, editedName: e.target.value }
                              : prev
                          )
                        }
                        placeholder="Enter verified company name"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-[#162B43] focus:border-[#0054A4] focus:outline-none focus:ring-2 focus:ring-[#0054A4]/20"
                      />
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-[11px] text-[#536477]">File name</p>
                        <p className="truncate text-sm font-medium text-[#162B43]">
                          {singleProposal || singleNameError}
                        </p>
                      </div>

                      <div className="relative">
                        <button
                          type="button"
                          onClick={() => setMoreMenuOpen((v) => !v)}
                          className="rounded-lg px-3 py-1.5 text-sm font-medium text-[#0054A4] hover:bg-[#0054A4]/10"
                        >
                          More
                        </button>
                        {moreMenuOpen && (
                          <>
                            <div
                              className="fixed inset-0 z-10"
                              onClick={() => setMoreMenuOpen(false)}
                            />
                            <div className="absolute right-0 z-20 mt-1 w-44 rounded-xl border border-slate-200 bg-white py-1 shadow-lg">
                              <button
                                type="button"
                                onClick={() => {
                                  setMoreMenuOpen(false);
                                  setSingleEvidenceOpen(true);
                                }}
                                className="block min-h-[40px] w-full px-3.5 py-2 text-left text-sm text-[#162B43] hover:bg-[#F3F6FA]"
                              >
                                Document text
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setMoreMenuOpen(false);
                                  handleAnalyzeSingle();
                                }}
                                className="block min-h-[40px] w-full px-3.5 py-2 text-left text-sm text-[#162B43] hover:bg-[#F3F6FA]"
                              >
                                Read again
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={!singleProposal}
                      onClick={() => setSingleConfirmOpen(true)}
                      className="w-full rounded-full bg-[#0054A4] px-5 py-3 text-sm font-semibold text-white shadow-xs hover:bg-[#00468a] disabled:opacity-40"
                    >
                      Save renamed copy
                    </button>
                  </div>
                )}

              {/* Mobile Input Actions (bottom of Single flow, mirrors line 276) */}
              <div className="flex gap-2 pt-1 md:hidden">
                <button
                  type="button"
                  disabled={singleBusy}
                  onClick={() => cameraInputRef.current?.click()}
                  className="min-h-[44px] flex-1 whitespace-nowrap rounded-full bg-[#0054A4] px-3 py-2.5 text-[13px] font-semibold text-white hover:bg-[#00468a] disabled:opacity-40 sm:text-sm"
                >
                  Scan with camera
                </button>
                <button
                  type="button"
                  disabled={singleBusy}
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[44px] flex-1 whitespace-nowrap rounded-full border border-[#0054A4] bg-white px-3 py-2.5 text-[13px] font-semibold text-[#0054A4] hover:bg-[#0054A4]/5 disabled:opacity-40 sm:text-sm"
                >
                  Open file
                </button>
              </div>
            </div>
          </div>
        )}

        {screen === "BATCH" && (
          <BatchReview
            rows={batchRows}
            busy={batchBusy}
            onAdd={() => fileInputRef.current?.click()}
            onApprove={approveAndSaveBatchItem}
            onEdit={editBatchName}
            onSkip={skipBatchItem}
            onRestoreSkipped={restoreSkipped}
            onClearSkipped={clearSkipped}
            onClearBatch={clearBatch}
            onRetry={retryBatchItem}
          />
        )}
        <details className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
          <summary className="cursor-pointer font-semibold">File naming options</summary>
          <label className="mt-3 flex flex-wrap items-center gap-2">
            Filename format
            <select disabled={working} className="rounded-md border border-slate-300 p-2"
              value={format} onChange={event => changeFormat(event.currentTarget.value as FilenameFormat)}>
              {filenameFormats.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <p className="mt-2 text-xs text-slate-600">
            Example {formattedStem("Acme Corporation", "2026-12-30", format)}.pdf
            {format !== "company" && " · Uses the company name alone when no date is found."}
          </p>
          {screen !== "SINGLE" && <div className="mt-3">{companyListRow}</div>}
          {health?.llm_configured && (
            <div className="mt-3 border-t border-slate-200 pt-3">
              <label className="flex items-center gap-2 font-medium">
                <input type="checkbox" checked={useLlmFallback} disabled={working}
                  onChange={event => setUseLlmFallback(event.currentTarget.checked)} />
                Improve name suggestions with online AI
              </label>
              <p className="mt-1 text-xs text-slate-600">
                If your browser can’t find a name, this sends a short excerpt and up to 200 imported company names to an online AI service. The original file stays on your device.
              </p>
            </div>
          )}
        </details>
      </main>

      {/* Bottom Bar + Snackbar (mirrors DemoScreen.kt lines 174-198) */}
      <footer className="sticky bottom-0 z-20 border-t border-slate-200/70 bg-[#F3F6FA]/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-xs">
        <div className="mx-auto max-w-4xl px-4 pb-2 pt-1.5">
          {snackbarMessage && (
            <div className="mb-2 flex justify-center">
              <div className="inline-flex items-center gap-3 rounded-[10px] bg-[#162B43] px-4 py-2.5 text-sm text-white shadow-md">
                <span>{snackbarMessage}</span>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => setHistoryOpen(true)}
              className="rounded-lg px-2 py-2 text-sm font-medium text-[#0054A4] hover:bg-[#0054A4]/10"
            >
              Export history
            </button>
            <button
              type="button"
              onClick={() => setAboutOpen(true)}
              className="rounded-lg px-2 py-2 text-sm font-medium text-[#0054A4] hover:bg-[#0054A4]/10"
            >
              About
            </button>
          </div>
        </div>
      </footer>

      {/* Single Save Confirmation Dialog (mirrors lines 461-474) */}
      {singleConfirmOpen && singleItem && singleItem.analysis && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/45 p-4">
          <form onSubmit={handleConfirmSingleSave} className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-xl space-y-4">
            <h3 className="text-lg font-semibold text-[#162B43]">
              Is the company name correct?
            </h3>
            <div className="space-y-2.5 text-sm">
              <p className="font-bold text-[#162B43]">
                {singleItem.editedName}
              </p>
              <div>
                <p className="text-[11px] text-[#536477]">File name</p>
                <p className="break-all text-[#162B43]">{singleProposal}</p>
              </div>
            </div>
            <CompanyConfirmation suggestion={singleItem.editedName} />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setSingleConfirmOpen(false);
                  window.setTimeout(() => singleNameInputRef.current?.focus(), 80);
                }}
                className="rounded-full px-4 py-2 text-sm font-medium text-[#0054A4] hover:bg-[#0054A4]/10"
              >
                Edit name
              </button>
              <button
                type="submit"
                className="rounded-full px-4 py-2 text-sm font-semibold text-[#0054A4] hover:bg-[#0054A4]/10"
              >
                Save copy
              </button>
            </div>
          </form>
        </div>
      )}

      {/* OCR Evidence Dialog (mirrors lines 475-479) */}
      {singleEvidenceOpen && singleItem?.analysis && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/45 p-4">
          <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-xl space-y-4">
            <h3 className="text-lg font-semibold text-[#162B43]">
              OCR evidence
            </h3>
            <div className="max-h-72 overflow-auto space-y-2 text-xs text-[#162B43]">
              {singleItem.analysis.evidence && (
                <p className="rounded-lg bg-[#14643C]/10 px-3 py-2 font-medium text-[#14643C]">
                  Matched: {singleItem.analysis.evidence}
                </p>
              )}
              {singleItem.analysis.llm_reasoning && (
                <p className="rounded-lg bg-[#0054A4]/10 px-3 py-2 text-[#0054A4]">
                  AI note: {singleItem.analysis.llm_reasoning}
                </p>
              )}
              <p className="whitespace-pre-wrap font-mono text-[11px] text-[#536477]">
                {singleItem.analysis.ocr_excerpt ||
                  "No readable text. Check the document and enter the company name manually."}
              </p>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setSingleEvidenceOpen(false)}
                className="rounded-full px-4 py-2 text-sm font-semibold text-[#0054A4] hover:bg-[#0054A4]/10"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Manage Company List Dialog (mirrors CompanyListControls.kt lines 30-40) */}
      {manageListOpen && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/45 p-4">
          <div className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-xl space-y-4">
            <h3 className="text-lg font-semibold text-[#162B43]">
              Company list
            </h3>
            <p className="text-sm text-[#536477]">
              {companyFilename}
              <br />
              {companies.length} companies loaded in this session.
            </p>
            <div className="flex flex-wrap justify-end gap-1 pt-2">
              <button
                type="button"
                onClick={() => {
                  setManageListOpen(false);
                  setCompanies([]);
                  setCompanyFilename(null);
                }}
                className="rounded-full px-3 py-2 text-sm font-medium text-[#B51F32] hover:bg-[#B51F32]/10"
              >
                Remove list
              </button>
              <button
                type="button"
                onClick={() => setManageListOpen(false)}
                className="rounded-full px-3 py-2 text-sm font-medium text-[#536477] hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setManageListOpen(false);
                  companyListInputRef.current?.click();
                }}
                className="rounded-full px-3 py-2 text-sm font-semibold text-[#0054A4] hover:bg-[#0054A4]/10"
              >
                Replace list
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Export History Dialog (mirrors lines 122-150) */}
      {historyOpen && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/45 p-4">
          <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-xl space-y-4">
            <h3 className="text-lg font-semibold text-[#162B43]">
              Export history
            </h3>
            <div className="max-h-80 overflow-auto space-y-3">
              {history.length === 0 ? (
                <p className="text-sm text-[#536477]">No exports yet.</p>
              ) : (
                history.map((entry) => (
                  <div
                    key={entry.id}
                    className="border-b border-slate-100 pb-2.5 last:border-0"
                  >
                    <p className="text-sm font-medium text-[#162B43] break-all">
                      {entry.target}
                    </p>
                    <p className="text-xs text-[#536477]">
                      {entry.timestamp} · {entry.source}
                    </p>
                  </div>
                ))
              )}
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setHistoryOpen(false)}
                className="rounded-full px-4 py-2 text-sm font-semibold text-[#0054A4] hover:bg-[#0054A4]/10"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* About Dialog (mirrors lines 110-114) */}
      {aboutOpen && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/45 p-4">
          <div className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-xl space-y-4">
            <h3 className="text-lg font-semibold text-[#162B43]">
              About DocRename AI
            </h3>
            <p className="text-sm leading-relaxed text-[#536477]">
              DocRename reads PDFs and images in your browser. Saving or downloading creates a renamed copy.
            </p>
            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={async () => {
                  await clearModelCache();
                  setSnackbarMessage("Cleared downloaded language files");
                }}
                className="rounded-full px-3 py-2 text-xs font-medium text-[#536477] hover:bg-slate-100"
              >
                Clear downloaded language files
              </button>
              <button
                type="button"
                onClick={() => setAboutOpen(false)}
                className="rounded-full px-4 py-2 text-sm font-semibold text-[#0054A4] hover:bg-[#0054A4]/10"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Document preview */}
      {viewerItem && viewerItem.previewUrl && (
        <PreviewModal
          key={viewerItem.id}
          grounding={viewerItem.analysis?.evidence_grounding}
          evidenceLabel={viewerItem.analysis?.evidence}
          file={viewerItem.file}
          previewUrl={viewerItem.previewUrl}
          onClose={() => setViewerItem(null)}
        />
      )}
    </div>
  );
}
