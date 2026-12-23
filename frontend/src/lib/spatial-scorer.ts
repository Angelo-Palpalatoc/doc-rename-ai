import type { TextBlock } from "./ocr/types";
import { isBusinessLine, LEGAL_SUFFIX, plausibleName, separateFusedLegalSuffix } from "./rules";

const FORM_FIELD_LABEL =
  /^(?:\d+[.)]\s*)?(?:corporate\s+name|business\/trade\s+name|registered\s+(?:business\s+)?name|taxpayer[’']?s?\s+name|name\s+of\s+(?:the\s+)?(?:corporation|company|business|taxpayer)|trade\s+name)\s*:?\s*$/i;

const ADDRESS_LINE =
  /\b(?:\d{1,5}\s+[A-Za-z][A-Za-z0-9.'-]+\s+(?:st\.?|street|ave\.?|avenue|rd\.?|road|blvd\.?|boulevard|dr\.?|drive|ln\.?|lane|way|ct\.?|court|pl\.?|place|weg|str\.?|strasse|allee)|(?:[A-Z]{2}\s+\d{5})|(?:[A-Z]-\d{4,5}\s+[A-Za-z])|(?:united\s+states|philippines|germany|singapore|hong\s+kong|uk|canada|australia)|(?:tel\.?|fax|www\.|https?:|@))/i;

const RECIPIENT_HEADER = /^(?:bill(?:ed)?\s+to|ship\s+to|sold\s+to|deliver\s+to|attn\s*:|customer|buyer|client)/i;
const DOC_TITLE_SUFFIX = /\s+(?:invoice|billing\s+statement|statement\s+of\s+account|official\s+receipt|sales\s+invoice|receipt|quotation|purchase\s+order)\s*$/i;
const FORMERLY_LINE = /^\s*[\(\[]\s*(?:f[o0]r?merly|amended|formerly)\b/i;

function normalizeSpaces(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function cleanCandidate(raw: string): string {
  const cleaned = normalizeSpaces(raw)
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
    .replace(/\s*[,;:]\s*$/, "");
  return separateFusedLegalSuffix(cleaned);
}

/**
 * Group horizontally adjacent TextBlocks on the same visual line.
 */
function groupIntoLines(blocks: readonly TextBlock[]): TextBlock[] {
  const sorted = [...blocks].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: TextBlock[] = [];

  for (const b of sorted) {
    const text = normalizeSpaces(b.text);
    if (!text) continue;
    const last = lines[lines.length - 1];
    const yTol = Math.max(0.008, Math.min(b.height, last?.height ?? 0.01) * 0.65);
    if (
      last &&
      last.page === b.page &&
      Math.abs(last.y - b.y) <= yTol &&
      b.x - (last.x + last.width) <= 0.045
    ) {
      const right = Math.max(last.x + last.width, b.x + b.width);
      last.text = `${last.text} ${text}`;
      last.width = right - last.x;
      if (b.confidence !== undefined) {
        last.confidence = Math.min(last.confidence ?? 1, b.confidence);
      }
      last.height = Math.max(last.height, b.height);
    } else {
      lines.push({ ...b, text });
    }
  }
  return lines;
}

/**
 * 1. 2D Spatial Form-Field Lookup (SEC GIS, BIR 2303, DTI, Permits):
 *    Finds a label block like "CORPORATE NAME:" and returns the value block
 *    positioned immediately to its right or just below it before the next field label.
 */
function extractSpatialFormField(lines: readonly TextBlock[]): string | null {
  for (const label of lines) {
    if (!FORM_FIELD_LABEL.test(label.text)) continue;

    // Look for blocks within [label.y - 0.01, label.y + 0.045] either to the right or just below
    const candidates = lines.filter((b) => {
      if (b === label || b.page !== label.page) return false;
      const dy = b.y - label.y;
      if (dy < -0.01 || dy > 0.045) return false;
      if (FORM_FIELD_LABEL.test(b.text)) return false;
      // Same row to the right OR next line below (within value area)
      const isRight = Math.abs(dy) <= 0.012 && b.x >= label.x + label.width - 0.02;
      const isBelow = dy > 0.004 && dy <= 0.042 && b.x >= label.x - 0.05;
      return isRight || isBelow;
    });

    // Sort closest vertically first
    candidates.sort((a, b) => Math.abs(a.y - label.y) - Math.abs(b.y - label.y) || a.x - b.x);
    for (const c of candidates) {
      const val = cleanCandidate(c.text);
      if (val && val.length >= 4 && (plausibleName(val) || isBusinessLine(val))) {
        return val;
      }
    }
  }
  return null;
}

/**
 * 2. Window-Envelope / Inline Sender Header (e.g. "QualityHosting AG - Uferweg 40-42 - D-63571 Gelnhausen"):
 */
function extractSenderHeaderLine(lines: readonly TextBlock[]): string | null {
  for (const b of lines) {
    if (b.y > 0.25) continue;
    const parts = b.text.split(/\s+[-–—|·]\s+/);
    if (parts.length < 2) continue;
    const left = cleanCandidate(parts[0]);
    const rest = parts.slice(1).join(" ");
    if (left && plausibleName(left) && ADDRESS_LINE.test(rest)) {
      return left;
    }
  }
  return null;
}

/**
 * 3. Top-of-Page Letterhead Address Block (works even for non-suffix companies like "Azure Interior"):
 *    Finds a top-left/top-center block (y <= 0.28) immediately followed vertically by a street/city address.
 */
function extractLetterheadAddressBlock(lines: readonly TextBlock[]): string | null {
  const topLines = lines.filter((b) => b.y <= 0.32 && !FORMERLY_LINE.test(b.text));
  let best: { text: string; score: number } | null = null;

  for (let i = 0; i < topLines.length; i++) {
    const head = topLines[i];
    if (RECIPIENT_HEADER.test(head.text)) continue;

    // Skip if preceded immediately by a "Bill To / Sold To" header in the same column
    const prevSameCol = topLines.find(
      (p) =>
        p !== head &&
        Math.abs(p.x - head.x) < 0.08 &&
        head.y - p.y > 0 &&
        head.y - p.y < 0.04 &&
        RECIPIENT_HEADER.test(p.text),
    );
    if (prevSameCol) continue;

    // Check if the next 1-2 lines in the same horizontal column look like an address
    const followers = topLines.filter(
      (f) =>
        f !== head &&
        Math.abs(f.x - head.x) < 0.06 &&
        f.y - head.y > 0.005 &&
        f.y - head.y < 0.065,
    );
    const hasAddressFollower = followers.some((f) => ADDRESS_LINE.test(f.text));
    if (!hasAddressFollower) continue;

    const cleaned = cleanCandidate(head.text.replace(DOC_TITLE_SUFFIX, ""));
    if (!cleaned || cleaned.length < 3 || !isBusinessLine(cleaned)) continue;
    // Skip personal-name + comma patterns like "YourCompany, Mitchell Admin" if a cleaner letterhead exists
    const hasCommaPerson = /,\s*[A-Z][a-z]+\s+[A-Z][a-z]+$/.test(cleaned) && !LEGAL_SUFFIX.test(cleaned);

    let score = 10 - head.y * 20;
    if (head.x < 0.35) score += 3; // top-left letterhead
    if (plausibleName(cleaned)) score += 5;
    if (hasCommaPerson) score -= 4;

    if (!best || score > best.score) {
      best = { text: cleaned, score };
    }
  }
  return best?.text ?? null;
}

/**
 * 4. Largest Top-of-Page Banner / Title Block fallback (e.g. "Amazon Web Services Invoice" -> "Amazon Web Services")
 */
function extractTopBanner(lines: readonly TextBlock[]): string | null {
  const top = lines.filter((b) => b.y <= 0.25 && !FORMERLY_LINE.test(b.text));
  if (top.length === 0) return null;

  const heights = lines.map((b) => b.height).sort((a, b) => a - b);
  const medianHeight = heights[Math.floor(heights.length / 2)] || 0.01;

  let best: { text: string; score: number } | null = null;
  for (const b of top) {
    if (b.confidence !== undefined && b.confidence < 0.75) continue;
    const stripped = cleanCandidate(b.text.replace(DOC_TITLE_SUFFIX, ""));
    if (!stripped || stripped.length < 4 || !isBusinessLine(stripped)) continue;
    const relSize = b.height / Math.max(medianHeight, 0.004);
    if (relSize < 1.35 && !plausibleName(stripped)) continue;
    const score = relSize * 4 + (plausibleName(stripped) ? 6 : 0) - b.y * 10;
    if (!best || score > best.score) {
      best = { text: stripped, score };
    }
  }
  return best?.text ?? null;
}

/**
 * Extract spatial company candidates from Page 1 TextBlock[] in priority order.
 */
export function extractSpatialCandidates(blocks?: readonly TextBlock[]): string[] {
  if (!blocks || blocks.length === 0) return [];
  const minPage = Math.min(...blocks.map((b) => b.page));
  const pageBlocks = blocks.filter((b) => b.page === minPage);
  const lines = groupIntoLines(pageBlocks);

  const formHit = extractSpatialFormField(lines);
  if (formHit) return [formHit];

  const senderHit = extractSenderHeaderLine(lines);
  if (senderHit) return [senderHit];

  const letterheadHit = extractLetterheadAddressBlock(lines);
  if (letterheadHit) return [letterheadHit];

  const bannerHit = extractTopBanner(lines);
  if (bannerHit) return [bannerHit];

  return [];
}
