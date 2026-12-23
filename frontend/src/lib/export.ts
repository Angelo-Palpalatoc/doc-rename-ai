import { allocateFilename } from "./rules";
import type { AnalyzeDocumentResponse } from "./types";

export interface ExportOptions {
  includeAuditManifest?: boolean;
}

export interface ExportItem {
  file: File;
  targetName: string;
  documentDate?: string | null;
  sha256?: string;
  analysis?: AnalyzeDocumentResponse;
  wasHumanEdited?: boolean;
  approvedAt?: string | null;
}

const MANIFEST = "audit_manifest.json";

// Explicit allowlist keeps document excerpts, LLM reasoning and file data out of the audit.
function auditManifest(items: readonly ExportItem[], filenames: readonly string[]) {
  const files = items.map(({ file, targetName, analysis, sha256, documentDate, wasHumanEdited, approvedAt }, index) => ({
    original_filename: file.name,
    final_filename: filenames[index],
    sha256: sha256 ?? analysis?.sha256 ?? null,
    document_date: documentDate ?? analysis?.document_date ?? null,
    suggested_name: analysis?.suggested_name ?? null,
    method: analysis?.method ?? null,
    confidence: analysis?.confidence ?? null,
    ocr_source: analysis?.ocr_source ?? null,
    ocr_confidence: analysis?.ocr_confidence ?? null,
    low_ocr_quality: analysis?.low_ocr_quality ?? null,
    evidence_grounding: analysis?.evidence_grounding ?? [],
    was_human_edited:
      wasHumanEdited ?? (analysis ? targetName.trim() !== (analysis.suggested_name ?? "").trim() : false),
    approved_at: approvedAt ?? null,
  }));
  return new TextEncoder().encode(JSON.stringify({ version: 1, files }, null, 2));
}

interface DirectoryPickerWindow extends Window {
  showDirectoryPicker?: (options?: {
    mode?: "read" | "readwrite";
  }) => Promise<FileSystemDirectoryHandle>;
}

function getExtension(filename: string): string {
  const match = filename.match(/\.(pdf|png|jpe?g)$/i);
  if (!match) {
    throw new Error(`Unsupported file extension in "${filename}".`);
  }
  return match[0].toLowerCase();
}

export function planExportNames(items: readonly ExportItem[], options: ExportOptions = {}): string[] {
  const allocated = options.includeAuditManifest ? [MANIFEST] : [];
  const reservedCount = allocated.length;
  const seen = new Set<string>();
  for (const item of items) {
    const duplicate = item.sha256 && seen.has(item.sha256);
    allocated.push(allocateFilename(
      item.targetName, getExtension(item.file.name), allocated,
      duplicate ? null : item.documentDate,
    ));
    if (item.sha256) seen.add(item.sha256);
  }
  return allocated.slice(reservedCount);
}

/**
 * Package approved files into a ZIP archive completely client-side,
 * preserving exact original file bytes with deterministic (1), (2) collision suffixes.
 */
export async function buildRenamedZip(items: readonly ExportItem[], options: ExportOptions = {}): Promise<Blob> {
  if (items.length === 0) {
    throw new Error("Select at least one analyzed file to export.");
  }
  const { zipSync } = await import("fflate");
  const entries: Record<string, Uint8Array> = {};

  const allocated = planExportNames(items, options);
  for (const [index, item] of items.entries()) {
    const finalName = allocated[index];
    const buffer = await item.file.arrayBuffer();
    entries[finalName] = new Uint8Array(buffer);
  }

  if (options.includeAuditManifest) entries[MANIFEST] = auditManifest(items, allocated);

  // Store-level (0) keeps PDF/PNG/JPG byte-for-byte intact with minimal CPU/RAM overhead.
  const zipped = zipSync(entries, { level: 0 });
  const copy = new Uint8Array(zipped.byteLength);
  copy.set(zipped);
  return new Blob([copy.buffer], { type: "application/zip" });
}

export function supportsFolderExport(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof (window as DirectoryPickerWindow).showDirectoryPicker === "function"
  );
}

/**
 * Write renamed copies directly into a user-chosen local folder on Chromium desktops
 * (File System Access API), preserving exact original bytes and (1), (2) collision numbering.
 * Returns null if the user cancels the folder picker.
 */
export async function saveBatchToFolder(
  items: readonly ExportItem[],
  options: ExportOptions = {},
): Promise<{ savedCount: number; filenames: string[] } | null> {
  if (!supportsFolderExport()) {
    throw new Error("Direct folder saving is not supported in this browser. Use Export ZIP instead.");
  }
  if (items.length === 0) {
    throw new Error("Select at least one analyzed file to save.");
  }

  const picker = (window as DirectoryPickerWindow).showDirectoryPicker!;
  let dirHandle: FileSystemDirectoryHandle;
  try {
    dirHandle = await picker({ mode: "readwrite" });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      return null;
    }
    throw err;
  }

  const allocated = planExportNames(items, options);
  const manifest = options.includeAuditManifest ? auditManifest(items, allocated) : null;
  if (manifest) {
    try {
      await dirHandle.getFileHandle(MANIFEST);
      throw new Error("audit_manifest.json already exists. Choose another folder or move the existing manifest.");
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
    }
  }

  async function writeFile(name: string, bytes: ArrayBuffer) {
    const handle = await dirHandle.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    try {
      await writable.write(bytes);
    } catch (error) {
      await writable.abort();
      throw error;
    }
    await writable.close();
  }

  for (const [index, item] of items.entries()) {
    await writeFile(allocated[index], await item.file.arrayBuffer());
  }
  if (manifest) await writeFile(MANIFEST, manifest.buffer);

  return { savedCount: allocated.length, filenames: allocated };
}
