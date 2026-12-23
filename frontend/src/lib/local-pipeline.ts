import { groundEvidence } from "./grounding";
import { extractDocumentDate } from "./date-extractor";
import { classifyCompanyMatch, resolveCompanyMatch } from "./matcher";
import { recognizeBitmap } from "./ocr/client";
import type { Progress } from "./ocr/engine";
import { extractPdf, type Extraction } from "./ocr/pdf-extract";
import { safeStem } from "./rules";
import type { AnalyzeDocumentResponse } from "./types";

const MAX_IMAGE_LONG_EDGE = 1400;

async function decodeImage(file: File) {
  try {
    const image = await createImageBitmap(file, { imageOrientation: "from-image" });
    const ratio = MAX_IMAGE_LONG_EDGE / Math.max(image.width, image.height);
    if (ratio >= 1) return image;
    try {
      return await createImageBitmap(image, {
        resizeWidth: Math.max(1, Math.floor(image.width * ratio)),
        resizeHeight: Math.max(1, Math.floor(image.height * ratio)),
        resizeQuality: "high",
      });
    } finally {
      image.close();
    }
  } catch (cause) {
    throw new Error("Cannot read image. Export a valid PNG or JPEG and retry.", { cause });
  }
}

export async function sha256Hex(data: ArrayBuffer) {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function analyzeDocumentLocal(
  file: File,
  companies: readonly string[] = [],
  report?: (progress: Progress) => void,
): Promise<AnalyzeDocumentResponse> {
  const started = performance.now();
  const extension = file.name.match(/\.(pdf|png|jpe?g)$/i)?.[0].toLowerCase();
  if (!extension) throw new Error("Unsupported file. Choose a PDF, PNG or JPEG.");
  if (!file.size) throw new Error("Empty file. Choose a non-empty document.");
  if (file.size > 20 * 1024 * 1024) throw new Error("File exceeds 20 MB. Choose a smaller document.");
  const data = await file.arrayBuffer();
  // PDF.js may transfer and detach data.
  const sha256 = await sha256Hex(data);
  const recognize = (bitmap: ImageBitmap) => recognizeBitmap(bitmap, report);
  let result: Extraction;
  if (extension === ".pdf") {
    result = await extractPdf(data, recognize, (page, total) => report?.({ stage: "page", page, total }));
  } else {
    const bitmap = await decodeImage(file);
    try {
      result = { ...await recognize(bitmap), page_count: 1, source: "rapidocr" };
    } finally {
      bitmap.close();
    }
  }
  const match = resolveCompanyMatch(result.text, companies, result.blocks);
  let safeFilename = null;
  if (match.suggestedName) {
    try {
      safeFilename = safeStem(match.suggestedName) + extension;
    } catch (error) {
      // Match the backend's null export suggestion for unsafe names.
      if (!(error instanceof Error)) throw error;
    }
  }
  return {
    original_filename: file.name, extension, sha256, size_bytes: file.size,
    document_date: extractDocumentDate(result.text, file.lastModified),
    page_count: result.page_count, ocr_source: result.source,
    suggested_name: match.suggestedName, safe_filename: safeFilename,
    ...classifyCompanyMatch(match), ambiguous: match.ambiguous, evidence: match.evidence,
    ...groundEvidence(result.blocks, match.evidence),
    ocr_excerpt: result.text.trim().replace(/\s+/g, " ").slice(0, 360),
    llm_used: false, llm_reasoning: null, latency_ms: Math.round(performance.now() - started),
  };
}
