import type { DocumentItem } from "./types";

export function reviewReasons({ status, analysis }: DocumentItem): string[] {
  if (status === "error") return ["Analysis failed"];
  if (status !== "ready" || !analysis) return [];
  const reasons = [];
  if (analysis.low_ocr_quality) reasons.push("Low OCR quality");
  if (analysis.ambiguous) reasons.push("Multiple matches");
  if (!analysis.suggested_name?.trim()) reasons.push("Missing name");
  else if (analysis.method === "needs_review" || analysis.confidence < 0.9) reasons.push("Uncertain match");
  return reasons;
}

export function wasHumanEdited(editedName: string, suggestedName?: string | null): boolean {
  return editedName.trim() !== (suggestedName ?? "").trim();
}

export function editStats(items: readonly DocumentItem[]) {
  let edited = 0;
  let total = 0;
  for (const { status, analysis, editedName } of items) {
    if (status !== "ready" || !analysis) continue;
    total++;
    if (wasHumanEdited(editedName, analysis.suggested_name)) edited++;
  }
  return { edited, total, rate: total ? Math.round(100 * edited / total) : null };
}
