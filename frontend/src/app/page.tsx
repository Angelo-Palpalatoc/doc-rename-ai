"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AppLogo,
  AttachmentIcon,
  HouseIcon,
} from "@/components/AuthenticIcons";
import { PreviewModal } from "@/components/PreviewModal";
import {
  analyzeDocument,
  exportRenamedZip,
  fetchHealth,
  uploadCompanyList,
  type LocalRuntimeTelemetry,
} from "@/lib/api";
import { saveBatchToFolder, supportsFolderExport } from "@/lib/export";
import { clearCompanies, confirmedCompany, loadCompanies, rememberCompany } from "@/lib/company-memory";
import { editStats, reviewReasons, wasHumanEdited } from "@/lib/review";
import { allocateFilename } from "@/lib/rules";
import { clearModelCache, getModelCacheStatus } from "@/lib/model-loader";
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

function exportItem(item: DocumentItem, approvedAt?: string) {
  return {
    file: item.file,
    analysis: item.analysis,
    targetName: item.editedName.trim(),
    documentDate: item.isDuplicate ? null : item.analysis?.document_date,
    sha256: item.analysis?.sha256,
    wasHumanEdited: wasHumanEdited(item.editedName, item.analysis?.suggested_name),
    approvedAt: approvedAt ?? new Date().toISOString(),
  };
}

function saveProposal(item: DocumentItem | null | undefined, history: HistoryEntry[]) {
  if (!item?.analysis) return { filename: "", error: "" };
  try {
    const { targetName, documentDate } = exportItem(item);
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
        Company name for local memory
        <input name="company" defaultValue={suggestion ?? ""} maxLength={180}
          className="mt-1 w-full rounded-lg border p-2" />
      </label>
      <label>
        <input type="checkbox" name="confirmed" /> I confirm this company name and want to remember it in this browser
      </label>
    </div>
  );
}

function ReviewStatus({ item }: { item: DocumentItem }) {
  if (item.status !== "ready" || !item.analysis) return null;
  const reasons = reviewReasons(item);
  const { confidence, ocr_confidence } = item.analysis;
  return (
    <div className="space-y-1 text-xs tabular-nums text-neutral-700">
      <p>
        Match {Math.round(confidence * 100)}%
        {ocr_confidence != null && ` · OCR ${Math.round(ocr_confidence * 100)}%`}
      </p>
      {reasons.length > 0 && (
        <p className="font-medium text-amber-900">Needs Review · {reasons.join(" · ")}</p>
      )}
    </div>
  );
}

export default function HomePage() {
  const [screen, setScreen] = useState<AppScreen>("HOME");
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [useLlmFallback, setUseLlmFallback] = useState(false);
  const [localEngine, setLocalEngine] = useState<LocalRuntimeTelemetry | null>(null);
  const [modelsCached, setModelsCached] = useState(false);
  const [canSaveToFolder, setCanSaveToFolder] = useState(false);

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
  const [singleStageLabel, setSingleStageLabel] = useState<string>(
    "Working locally…"
  );
  const [singleSavedName, setSingleSavedName] = useState<string | null>(null);
  const [singleConfirmOpen, setSingleConfirmOpen] = useState(false);
  const [singleEvidenceOpen, setSingleEvidenceOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  // Batch Files state
  const [batchItems, setBatchItems] = useState<DocumentItem[]>([]);
  const [batchStarted, setBatchStarted] = useState(false);
  const [batchConfirmId, setBatchConfirmId] = useState<string | null>(null);
  const [reviewOnly, setReviewOnly] = useState(false);
  const [includeAuditManifest, setIncludeAuditManifest] = useState(false);
  const [batchExporting, setBatchExporting] = useState(false);
  const [batchSavingFolder, setBatchSavingFolder] = useState(false);

  // Shared dialogs, history, snackbar, viewer
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [viewerItem, setViewerItem] = useState<DocumentItem | null>(null);
  const [snackbarMessage, setSnackbarMessage] = useState<string | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const batchInputRef = useRef<HTMLInputElement>(null);
  const companyListInputRef = useRef<HTMLInputElement>(null);
  const singleNameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    updateMemory(loadCompanies, "Could not read saved names. Check browser storage or clear saved names.");
    fetchHealth()
      .then((h) => {
        setHealth(h);
        setUseLlmFallback(Boolean(h.llm_configured));
      })
      .catch(() => setHealth(null));
    getModelCacheStatus()
      .then((s) => setModelsCached(s.cached))
      .catch(() => setModelsCached(false));
    setCanSaveToFolder(supportsFolderExport());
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

  const handleSelectSingleFile = (file: File) => {
    setInlineError(null);
    setSingleSavedName(null);
    setSingleConfirmOpen(false);
    setMoreMenuOpen(false);
    if (singleItem?.previewUrl) URL.revokeObjectURL(singleItem.previewUrl);

    setSingleItem({
      id: makeId(),
      file,
      previewUrl: URL.createObjectURL(file),
      status: "ready",
      editedName: "",
      approved: false,
      isDuplicate: false,
    });
  };

  const [loadingSample, setLoadingSample] = useState(false);
  const trySample = async () => {
    if (singleItem || loadingSample) return;
    setLoadingSample(true);
    setInlineError(null);
    try {
      const response = await fetch("/sample-certificate.pdf");
      if (!response.ok || !response.headers.get("content-type")?.includes("application/pdf")) {
        throw new Error("Sample unavailable");
      }
      const file = new File([await response.blob()], "scan_001.pdf", { type: "application/pdf" });
      handleSelectSingleFile(file);
      setScreen("SINGLE");
      setSnackbarMessage("Choose Read company name to review the sample.");
    } catch {
      setInlineError("Could not load the sample. Retry or choose a file from your device.");
    } finally {
      setLoadingSample(false);
    }
  };

  const handleAnalyzeSingle = useCallback(async () => {
    if (!singleItem) return;
    setInlineError(null);
    setSingleSavedName(null);
    setSingleProgress(5);
    setSingleStageLabel("Reading document locally…");
    setSingleItem((prev) => (prev ? { ...prev, status: "analyzing" } : prev));

    try {
      const analysis = await analyzeDocument(
        singleItem.file,
        companies,
        useLlmFallback,
        (pct, label, telemetry) => {
          setSingleProgress(pct);
          setSingleStageLabel(label);
          if (telemetry) {
            setLocalEngine(telemetry);
            setModelsCached(true);
          }
        },
        verified
      );
      const isDuplicate = savedHashes.has(analysis.sha256);
      setSingleItem((prev) =>
        prev
          ? {
              ...prev,
              status: "ready",
              analysis,
              editedName: analysis.suggested_name ?? "",
              isDuplicate,
            }
          : prev
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to read company name.";
      setInlineError(msg);
      setSingleItem((prev) =>
        prev ? { ...prev, status: "error", error: msg } : prev
      );
    }
  }, [companies, savedHashes, singleItem, useLlmFallback, verified]);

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

  const handleSelectBatchFiles = (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;
    setInlineError(null);
    setBatchStarted(false);
    setReviewOnly(false);
    setIncludeAuditManifest(false);

    for (const old of batchItems) {
      if (old.previewUrl) URL.revokeObjectURL(old.previewUrl);
    }

    setBatchItems(
      incoming.map((file) => ({
        id: makeId(),
        file,
        previewUrl: URL.createObjectURL(file),
        status: "ready",
        editedName: "",
        approved: false,
        isDuplicate: false,
      }))
    );
  };

  const handleStartBatch = async () => {
    if (batchItems.length === 0) return;
    setInlineError(null);
    setBatchStarted(true);

    setBatchItems((prev) =>
      prev.map((item) => ({
        ...item, status: "analyzing", error: undefined, analysis: undefined,
        approved: false, isDuplicate: false,
      }))
    );

    const seenInBatch = new Set<string>(savedHashes);

    for (const entry of batchItems) {
      try {
        const analysis = await analyzeDocument(
          entry.file,
          companies,
          useLlmFallback,
          (_pct, _label, telemetry) => {
            if (telemetry) {
              setLocalEngine(telemetry);
              setModelsCached(true);
            }
          },
          verified
        );
        const isDuplicate = seenInBatch.has(analysis.sha256);
        seenInBatch.add(analysis.sha256);

        setBatchItems((prev) =>
          prev.map((item) =>
            item.id === entry.id
              ? {
                  ...item,
                  status: "ready",
                  analysis,
                  editedName: analysis.suggested_name ?? "",
                  isDuplicate,
                }
              : item
          )
        );
      } catch (err) {
        setBatchItems((prev) =>
          prev.map((item) =>
            item.id === entry.id
              ? {
                  ...item,
                  status: "error",
                  error:
                    err instanceof Error ? err.message : "Analysis failed.",
                }
              : item
          )
        );
      }
    }
  };

  const handleConfirmBatchSave = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!batchConfirmId) return;
    const item = batchItems.find((i) => i.id === batchConfirmId);
    if (!item || !item.analysis) return;

    const target = batchProposal.filename;
    if (!target) return;

    triggerDownload(item.file, target);
    remember(event.currentTarget);
    setHistory((prev) => [
      {
        id: makeId(),
        target,
        source: item.file.name,
        timestamp: new Date().toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        }),
        sha256: item.analysis!.sha256,
      },
      ...prev,
    ]);
    setBatchItems((prev) =>
      prev.map((doc) =>
        doc.id === item.id ? { ...doc, approved: true } : doc
      )
    );
    setBatchConfirmId(null);
    setSnackbarMessage("✓ File saved");
  };

  const handleBatchExportZip = async () => {
    const ready = batchItems.filter(
      (i) => i.status === "ready" && i.analysis && i.editedName.trim()
    );
    if (ready.length === 0) return;

    setBatchExporting(true);
    setInlineError(null);
    try {
      const exportedAt = new Date().toISOString();
      const blob = await exportRenamedZip(
        ready.map(item => exportItem(item, exportedAt)), { includeAuditManifest }
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "renamed-documents.zip";
      a.click();
      URL.revokeObjectURL(url);
      setSnackbarMessage(`✓ Exported ${ready.length} files as ZIP`);
    } catch (err) {
      setInlineError(
        err instanceof Error ? err.message : "Failed to export ZIP."
      );
    } finally {
      setBatchExporting(false);
    }
  };

  const handleBatchSaveToFolder = async () => {
    const ready = batchItems.filter(
      (i) => i.status === "ready" && i.analysis && i.editedName.trim()
    );
    if (ready.length === 0) return;

    setBatchSavingFolder(true);
    setInlineError(null);
    try {
      const exportedAt = new Date().toISOString();
      const saved = await saveBatchToFolder(
        ready.map(item => exportItem(item, exportedAt)), { includeAuditManifest }
      );
      if (saved) {
        setSnackbarMessage(`✓ Saved ${saved.savedCount} files to folder`);
      }
    } catch (err) {
      setInlineError(
        err instanceof Error ? err.message : "Failed to save files to folder."
      );
    } finally {
      setBatchSavingFolder(false);
    }
  };

  const handleImportCompanyList = async (file: File) => {
    setInlineError(null);
    try {
      const res = await uploadCompanyList(file);
      setCompanies(res.companies);
      setCompanyFilename(res.source_filename);
    } catch (err) {
      setInlineError(
        err instanceof Error ? err.message : "Failed to import company list."
      );
    }
  };

  const { filename: singleProposal, error: singleNameError } = saveProposal(singleItem, history);
  const singleBusy = singleItem?.status === "analyzing";
  const hasExportableFiles = batchItems.some(item => item.status === "ready" && item.analysis && item.editedName.trim());
  const reviewItems = batchItems.filter(item => reviewReasons(item).length > 0);
  const stats = editStats(batchItems);
  const batchCompletedCount = batchItems.filter((i) => i.approved).length;
  const batchConfirmItem = batchItems.find((i) => i.id === batchConfirmId);
  const batchProposal = saveProposal(batchConfirmItem, history);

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
        ref={fileInputRef}
        type="file"
        accept=".pdf,.png,.jpg,.jpeg"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleSelectSingleFile(f);
          e.target.value = "";
        }}
      />
      <input
        ref={batchInputRef}
        type="file"
        multiple
        accept=".pdf,.png,.jpg,.jpeg"
        className="hidden"
        onChange={(e) => {
          if (e.target.files) handleSelectBatchFiles(e.target.files);
          e.target.value = "";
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
              <p className="text-[11px] text-[#536477]">
                Scan · Review · Save a copy
              </p>
            </div>

            <div className="flex items-center gap-2">
              <span
                title={
                  localEngine
                    ? `Running 100% on your device via ${localEngine.provider === "webgpu" ? "WebGPU" : "WASM CPU"}${modelsCached ? " · Models cached" : ""}`
                    : modelsCached
                      ? "100% on-device browser OCR · Models cached locally"
                      : "100% on-device browser OCR (files never leave your device)"
                }
                className="hidden rounded-full border border-slate-200 bg-[#F3F6FA] px-2.5 py-1 text-[11px] font-medium text-[#162B43] sm:inline-flex"
              >
                {localEngine
                  ? localEngine.provider === "webgpu"
                    ? "Local · WebGPU"
                    : "Local · CPU"
                  : modelsCached
                    ? "Local · Cached"
                    : "Local"}
              </span>
              <button
                type="button"
                disabled={Boolean(health && !health.llm_configured)}
                onClick={() => setUseLlmFallback((v) => !v)}
                title={
                  health && !health.llm_configured
                    ? "Optional AI fallback is not configured on this deployment — running 100% on-device"
                    : "Send short text excerpt (never raw files) to AI fallback only when rules cannot identify the company"
                }
                className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                  useLlmFallback
                    ? "border-[#0054A4]/30 bg-[#0054A4]/10 text-[#0054A4]"
                    : "border-slate-300 bg-slate-100 text-[#536477]"
                }`}
              >
                AI: {useLlmFallback ? "On" : "Off"}
              </button>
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
              <span>{singleStageLabel}</span>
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
            <p className="text-sm font-medium text-[#B51F32]">{inlineError}</p>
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

        {/* HOME SCREEN (mirrors DemoScreen.kt lines 220-228) */}
        {screen === "HOME" && (
          <div className="mx-auto flex w-full max-w-lg flex-col gap-3 pt-2">
            <h2 className="text-xl font-bold text-[#162B43]">
              How would you like to start?
            </h2>

            {!singleItem && (
                <section className="rounded-2xl border border-blue-200 bg-blue-50 p-4 text-[#162B43]">
                  <h3 className="font-semibold">From scan_001.pdf to a company name</h3>
                  <p className="my-2 text-sm">Open a fictional certificate, then choose <strong>Read company name</strong>. Check the suggestion against Northstar Logistics Corporation before saving a copy.</p>
                  <button type="button" disabled={loadingSample} onClick={trySample}
                    className="w-full rounded-full border border-[#0054A4] bg-white px-4 py-3 text-sm font-semibold text-[#0054A4] hover:bg-blue-100 disabled:opacity-60">
                    {loadingSample ? "Opening example…" : "Try a sample document"}
                  </button>
                  <p className="mt-2 text-xs text-[#536477]">No upload needed. Local rules read the PDF text. OCR handles images. Optional AI can help with uncertain matches.</p>
                </section>
              )}
              <section className="rounded-2xl bg-white p-4 shadow-xs space-y-2.5">
              <button
                type="button"
                disabled={loadingSample}
                  onClick={() => setScreen("SINGLE")}
                className="w-full rounded-full bg-[#0054A4] px-5 py-3 text-sm font-semibold text-white shadow-xs hover:bg-[#00468a]"
              >
                {singleItem ? "Continue Single Document" : "Single Document"}
              </button>
              <p className="text-xs text-[#536477]">Camera, photo or file</p>
            </section>

            <section className="rounded-2xl bg-white p-4 shadow-xs">
              <button
                type="button"
                disabled={loadingSample}
                  onClick={() => setScreen("BATCH")}
                className="w-full rounded-full border border-[#0054A4] bg-white px-5 py-3 text-sm font-semibold text-[#0054A4] hover:bg-[#0054A4]/5"
              >
                Batch files
              </button>
            </section>
          </div>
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
                    Document already renamed
                  </p>
                  <p className="text-xs text-[#536477]">
                    Matching SHA-256 file content was already exported in this
                    session.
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
                    Read company name
                  </button>
                )}

              {singleItem?.analysis &&
                !singleItem.isDuplicate &&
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
                                OCR evidence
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

        {/* BATCH FILES SCREEN (mirrors BatchScreen.kt) */}
        {screen === "BATCH" && (
          <div className="mx-auto flex w-full max-w-2xl flex-col gap-3">
            <div className="rounded-2xl bg-white px-4 py-3 shadow-xs space-y-2">
              <div className="flex items-center justify-between gap-3 py-1">
                <p className="min-w-0 flex-1 truncate text-sm text-[#162B43]">
                  {batchItems.length === 0
                    ? "No source files selected"
                    : `${batchItems.length} files selected`}
                </p>
                <button
                  type="button"
                  onClick={() => batchInputRef.current?.click()}
                  className="min-h-11 shrink-0 rounded-lg px-3 py-1.5 text-sm font-medium text-[#0054A4] hover:bg-[#0054A4]/10"
                >
                  Choose source files
                </button>
              </div>

              {companyListRow}

              {batchStarted && (
                <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-neutral-900">
                  <input
                    type="checkbox"
                    checked={includeAuditManifest}
                    onChange={e => setIncludeAuditManifest(e.target.checked)}
                    className="size-5 accent-black"
                  />
                  Include audit_manifest.json in ZIP and folder exports
                </label>
              )}
              <div className="flex flex-col gap-2 pt-1 sm:flex-row">
                <button
                  type="button"
                  disabled={!batchItems.length || batchItems.some(item => item.status === "analyzing")}
                  onClick={handleStartBatch}
                  className="min-h-11 flex-1 rounded-full bg-[#0054A4] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#00468a] disabled:opacity-40"
                >
                  Start batch rename
                </button>
                {batchStarted && (
                  <>
                    {canSaveToFolder && (
                      <button
                        type="button"
                        disabled={!hasExportableFiles || batchSavingFolder || batchExporting}
                        onClick={handleBatchSaveToFolder}
                        className="min-h-11 rounded-full border border-[#0054A4] bg-white px-4 py-2.5 text-sm font-semibold text-[#0054A4] hover:bg-[#0054A4]/5 disabled:opacity-40"
                      >
                        {batchSavingFolder ? "Saving…" : "Save to folder"}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!hasExportableFiles || batchExporting || batchSavingFolder}
                      onClick={handleBatchExportZip}
                      className="min-h-11 rounded-full border border-[#0054A4] bg-white px-4 py-2.5 text-sm font-semibold text-[#0054A4] hover:bg-[#0054A4]/5 disabled:opacity-40"
                    >
                      {batchExporting ? "Exporting…" : "Export all ZIP"}
                    </button>
                  </>
                )}
              </div>
            </div>

            {batchStarted && (
              <>
                {(() => {
                  const analyzedCount = batchItems.filter(
                    (i) => i.status !== "analyzing"
                  ).length;
                  const batchBusy = analyzedCount < batchItems.length;
                  const pct =
                    batchItems.length > 0
                      ? Math.round((analyzedCount / batchItems.length) * 100)
                      : 0;
                  return (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs text-[#536477]">
                        <span>
                          {batchBusy
                            ? `Reading ${analyzedCount} of ${batchItems.length} files…`
                            : `${batchCompletedCount} of ${batchItems.length} saved`}
                        </span>
                        {batchBusy && (
                          <span className="font-semibold text-[#0054A4]">
                            {pct}%
                          </span>
                        )}
                      </div>
                      {batchBusy && (
                        <div className="h-1 w-full overflow-hidden rounded-full bg-[#0054A4]/20">
                          <div
                            className="h-full rounded-full bg-[#0054A4] transition-all duration-300 ease-out"
                            style={{ width: `${Math.max(6, pct)}%` }}
                          />
                        </div>
                      )}
                    </div>
                  );
                })()}

                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-x-4 border border-neutral-200 bg-white px-3 py-1 text-sm tabular-nums text-neutral-900">
                    <label className="flex min-h-11 cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={reviewOnly}
                        onChange={e => setReviewOnly(e.target.checked)}
                        className="size-5 accent-black"
                      />
                      Needs Review ({reviewItems.length})
                    </label>
                    <p className="py-2">
                      Human-Edit Rate <strong>{stats.rate === null ? "—" : `${stats.rate}%`}</strong>
                      {" "}({stats.edited} of {stats.total})
                    </p>
                    {reviewOnly && (
                      <p className="w-full pb-2 text-xs">Exports still include all ready files with names.</p>
                    )}
                  </div>
                  {reviewOnly && reviewItems.length === 0 && (
                    <div className="flex items-center justify-between gap-2 text-sm">
                      <span>No files flagged for review so far.</span>
                      <button type="button" className="min-h-11 px-3 underline" onClick={() => setReviewOnly(false)}>
                        Show all
                      </button>
                    </div>
                  )}
                  {(reviewOnly ? reviewItems : batchItems).map((item) => (
                    <div
                      key={item.id}
                      className="flex flex-col gap-2.5 border border-neutral-200 bg-white p-3 sm:flex-row sm:items-center sm:gap-3"
                    >
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <button
                          type="button"
                          disabled={item.status === "analyzing"}
                          onClick={() => setViewerItem(item)}
                          className="block min-h-11 max-w-full truncate text-left text-sm font-medium text-[#0054A4] hover:underline disabled:opacity-50"
                        >
                          {item.file.name}
                        </button>

                        <ReviewStatus item={item} />
                        {item.status === "analyzing" ? (
                          <div className="h-1 w-full overflow-hidden rounded-full bg-[#0054A4]/20">
                            <div className="progress-indeterminate h-full rounded-full bg-[#0054A4]" />
                          </div>
                        ) : (
                          <input
                            type="text"
                            aria-label={`Company name for ${item.file.name}`}
                            value={item.editedName}
                            onChange={(e) =>
                              setBatchItems((prev) =>
                                prev.map((doc) =>
                                  doc.id === item.id
                                    ? { ...doc, approved: false, editedName: e.target.value }
                                    : doc
                                )
                              )
                            }
                            placeholder="Company name"
                            className="min-h-11 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#162B43] focus:outline-black"
                          />
                        )}

                        {item.isDuplicate && (
                          <p className="text-xs text-[#805300]">
                            Duplicate content (SHA-256 match)
                          </p>
                        )}
                        {item.error && (
                          <p className="text-xs text-[#B51F32]">{item.error}</p>
                        )}
                      </div>

                      <button
                        type="button"
                        disabled={
                          item.status !== "ready" || !item.analysis || !item.editedName.trim()
                        }
                        onClick={() => setBatchConfirmId(item.id)}
                        className={`min-h-11 shrink-0 rounded-full px-4 py-2 text-sm font-semibold text-white disabled:opacity-40 ${
                          item.approved
                            ? "bg-[#14643C]"
                            : "bg-[#0054A4] hover:bg-[#00468a]"
                        }`}
                      >
                        {item.approved ? "Saved" : "Save"}
                      </button>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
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
              <div>
                <p className="text-[11px] text-[#536477]">Source method</p>
                <p className="text-xs text-[#536477]">
                  {singleItem.analysis.method} (
                  {Math.round(singleItem.analysis.confidence * 100)}%)
                </p>
              </div>
            </div>
            <CompanyConfirmation suggestion={singleItem.analysis?.suggested_name} />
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
                Yes, save
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Batch Save Confirmation Dialog (mirrors lines 115-121) */}
      {batchConfirmItem && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/45 p-4">
          <form onSubmit={handleConfirmBatchSave} className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-xl space-y-4">
            <h3 className="text-lg font-semibold text-[#162B43]">
              Is the company name correct?
            </h3>
            <p className="text-sm font-medium text-[#162B43]">
              {batchProposal.filename || batchProposal.error}
            </p>
            <CompanyConfirmation suggestion={batchConfirmItem.analysis?.suggested_name} />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setBatchConfirmId(null)}
                className="rounded-full px-4 py-2 text-sm font-medium text-[#0054A4] hover:bg-[#0054A4]/10"
              >
                Edit name
              </button>
              <button
                type="submit"
                disabled={!batchProposal.filename}
                className="rounded-full px-4 py-2 text-sm font-semibold text-[#0054A4] hover:bg-[#0054A4]/10"
              >
                Yes, save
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
              About this demo
            </h3>
            <p className="text-sm leading-relaxed text-[#536477]">
              Documents are processed 100% on your device using browser PDF.js +
              PP-OCRv4 ONNX (WebGPU / multi-core WASM) with deterministic naming
              rules. Raw PDFs and images never leave your browser, and original
              files stay byte-for-byte unchanged.
            </p>
            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={async () => {
                  await clearModelCache();
                  setModelsCached(false);
                  setSnackbarMessage("Cleared cached OCR models");
                }}
                className="rounded-full px-3 py-2 text-xs font-medium text-[#536477] hover:bg-slate-100"
              >
                Clear model cache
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

      {/* Fullscreen Viewer (mirrors FullscreenViewer lines 514-548) */}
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
