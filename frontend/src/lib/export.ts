import { allocateFilename } from "./rules";

export interface ExportItem {
  file: File;
  targetName: string;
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

/**
 * Package approved files into a ZIP archive completely client-side,
 * preserving exact original file bytes with deterministic (1), (2) collision suffixes.
 */
export async function buildRenamedZip(items: readonly ExportItem[]): Promise<Blob> {
  if (items.length === 0) {
    throw new Error("Select at least one analyzed file to export.");
  }
  const { zipSync } = await import("fflate");
  const allocated: string[] = [];
  const entries: Record<string, Uint8Array> = {};

  for (const item of items) {
    const ext = getExtension(item.file.name);
    const finalName = allocateFilename(item.targetName, ext, allocated);
    allocated.push(finalName);
    const buffer = await item.file.arrayBuffer();
    entries[finalName] = new Uint8Array(buffer);
  }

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

  const allocated: string[] = [];
  for (const item of items) {
    const ext = getExtension(item.file.name);
    const finalName = allocateFilename(item.targetName, ext, allocated);
    allocated.push(finalName);

    const fileHandle = await dirHandle.getFileHandle(finalName, { create: true });
    const writable = await fileHandle.createWritable();
    try {
      const buffer = await item.file.arrayBuffer();
      await writable.write(buffer);
    } finally {
      await writable.close();
    }
  }

  return { savedCount: allocated.length, filenames: allocated };
}
