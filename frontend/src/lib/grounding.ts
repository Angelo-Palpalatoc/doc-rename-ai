import { normalizeCompanyName } from "./matcher";
import type { TextBlock } from "./ocr/types";
import type { EvidenceGrounding } from "./types";

export const LOW_OCR_THRESHOLD = 0.72;

function normalizeEvidence(text: string) {
  return normalizeCompanyName(text.replace(/[():;“”"]/g, " "));
}

// Locate whole words in reading order, retaining block offsets across split lines.
function locate(blocks: readonly TextBlock[], evidence: string) {
  const needle = normalizeEvidence(evidence);
  if (!needle) return [];
  const pages = new Map<number, TextBlock[]>();
  for (const block of blocks) {
    if (!Number.isInteger(block.page) || block.page < 1) continue;
    if (!pages.has(block.page)) pages.set(block.page, []);
    pages.get(block.page)!.push(block);
  }
  for (const page of pages.values()) {
    let text = "";
    const spans = [];
    for (const block of page) {
      const word = normalizeEvidence(block.text);
      if (!word) continue;
      if (text) text += " ";
      const start = text.length;
      text += word;
      spans.push({ start, end: text.length, block });
    }
    const start = (" " + text + " ").indexOf(" " + needle + " ");
    if (start >= 0) {
      return spans.filter(span => span.end > start && span.start < start + needle.length)
        .map(span => span.block);
    }
  }
  return [];
}

function region(block: TextBlock): EvidenceGrounding[] {
  const { page, x, y, width, height, confidence } = block;
  if (![x, y, width, height].every(Number.isFinite)) return [];
  const left = Math.max(0, x), top = Math.max(0, y);
  const right = Math.min(1, x + width), bottom = Math.min(1, y + height);
  if (right <= left || bottom <= top) return [];
  const box: EvidenceGrounding = { page, x: left, y: top, width: right - left, height: bottom - top };
  if (confidence !== undefined && confidence >= 0 && confidence <= 1) box.confidence = confidence;
  return [box];
}

function meanConfidence(blocks: readonly TextBlock[]) {
  let total = 0, count = 0;
  for (const { confidence } of blocks) {
    if (confidence !== undefined && confidence >= 0 && confidence <= 1) {
      total += confidence;
      count++;
    }
  }
  return count ? total / count : null;
}

export function groundEvidence(blocks: readonly TextBlock[], evidence: string | null) {
  let matched = evidence ? locate(blocks, evidence) : [];
  // The matcher joins two independent company names with a synthetic separator.
  if (!matched.length && evidence?.includes(" - ")) {
    const names = evidence.split(" - ");
    if (names.length === 2) {
      const parts = names.map(name => locate(blocks, name));
      if (parts.every(part => part.length)) matched = [...new Set(parts.flat())];
    }
  }
  const confidence = meanConfidence(matched.length ? matched : blocks);
  return {
    evidence_grounding: matched.flatMap(region),
    ocr_confidence: confidence,
    low_ocr_quality: confidence !== null && confidence < LOW_OCR_THRESHOLD,
  };
}
