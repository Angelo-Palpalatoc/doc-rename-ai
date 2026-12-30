import { expect, it } from "vitest";
import { canExportBatchItem, editStats, reviewReasons } from "../review";
import type { AnalyzeDocumentResponse, DocumentItem } from "../types";

function row(fields: Partial<AnalyzeDocumentResponse> = {}, editedName = "Acme"): DocumentItem {
  return {
    id: "1", file: new File([], "test.pdf"), previewUrl: null, status: "ready",
    editedName, approved: false, isDuplicate: false,
    analysis: {
      original_filename: "test.pdf", extension: ".pdf", sha256: "", document_date: null,
      size_bytes: 0, page_count: 1, ocr_source: "pdf_text", suggested_name: "Acme",
      safe_filename: "Acme.pdf", confidence: 0.9, method: "company_list_exact",
      ambiguous: false, evidence: null, ocr_excerpt: "", llm_used: false, llm_reasoning: null,
      latency_ms: 1, ...fields,
    },
  };
}

it("flags uncertain results and errors without treating pending files as reviewed", () => {
  expect(reviewReasons(row({ confidence: 0.9 }))).toEqual([]);
  expect(reviewReasons(row({ confidence: 0.89 }))).toContain("Uncertain match");
  expect(reviewReasons(row({ method: "needs_review" }))).toContain("Uncertain match");
  expect(reviewReasons(row({ low_ocr_quality: true, ambiguous: true, suggested_name: null })))
    .toEqual(["Low OCR quality", "Multiple matches", "Missing name"]);
  expect(reviewReasons({ ...row(), status: "error" })).toContain("Analysis failed");
  expect(reviewReasons({ ...row({ ambiguous: true }), status: "analyzing" })).toEqual([]);
});

it("measures current edits over analyzed rows including manual entries and excluding retries", () => {
  expect(editStats([]).rate).toBeNull();
  expect(editStats([
    row({}, " Acme "), row({}, "Other"), row({ suggested_name: null }, "New"),
    { ...row(), status: "error" }, { ...row(), status: "analyzing" }, { ...row(), analysis: undefined },
  ])).toEqual({ edited: 2, total: 3, rate: 67 });
});

it("holds uncertain batch filenames until they have been approved", () => {
  const approvedAt = "2026-12-23T00:00:00Z";
  const uncertain = row({ confidence: 0.85, method: "deterministic_rules" });
  const fuzzy = row({ confidence: 0.9, method: "company_list_fuzzy" });
  const manual = row({ suggested_name: null, method: "needs_review" }, "Verified name");
  expect([uncertain, fuzzy, manual].map(canExportBatchItem)).toEqual([false, false, false]);
  expect([uncertain, fuzzy, manual].map(item =>
    canExportBatchItem({ ...item, reviewApprovedAt: approvedAt })
  )).toEqual([true, true, true]);
  expect(canExportBatchItem(row())).toBe(true);
  expect(canExportBatchItem({ ...manual, reviewApprovedAt: approvedAt, editedName: " " })).toBe(false);
  expect(canExportBatchItem({ ...manual, reviewApprovedAt: approvedAt, status: "error" })).toBe(false);
});
