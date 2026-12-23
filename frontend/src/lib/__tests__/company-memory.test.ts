import { afterEach, expect, it, vi } from "vitest";
import { clearCompanies, confirmedCompany, loadCompanies, rememberCompany } from "../company-memory";
import { classifyCompanyMatch, resolveCompanyMatch } from "../matcher";
import { analyzeDocument } from "../api";
import { analyzeDocumentLocal } from "../local-pipeline";

vi.mock("../local-pipeline", () => ({ analyzeDocumentLocal: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

it("persists only normalized unique confirmations, newest first, and supports clearing", () => {
  const entries = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => entries.delete(key),
  });
  rememberCompany("Northstar Logistics, Corp.");
  rememberCompany("Other Foods");
  rememberCompany(" NORTHSTAR LOGISTICS CORP ");
  expect(loadCompanies()).toEqual(["NORTHSTAR LOGISTICS CORP", "Other Foods"]);
  expect(resolveCompanyMatch("Vendor: Northstak Logistics Corp.", loadCompanies()).matchKind).toBe("fuzzy");
  expect(() => rememberCompany("   ")).toThrow();
  rememberCompany("Windrose");
  expect(resolveCompanyMatch("WINDROSE\nReference 123", loadCompanies()).suggestedName).toBe("Windrose");
  clearCompanies();
  expect(loadCompanies()).toEqual([]);
});

it("rejects corrupt storage without overwriting it", () => {
  const setItem = vi.fn();
  vi.stubGlobal("localStorage", { getItem: () => "[123]", setItem });
  expect(() => rememberCompany("Example")).toThrow();
  expect(setItem).not.toHaveBeenCalled();
});

it("keeps verified names local even when the optional remote fallback runs", async () => {
  const fetcher = vi.fn().mockResolvedValue({ ok: false });
  vi.stubGlobal("fetch", fetcher);
  vi.mocked(analyzeDocumentLocal).mockResolvedValueOnce({
    method: "needs_review", ocr_excerpt: "Unknown",
  } as Awaited<ReturnType<typeof analyzeDocumentLocal>>);
  const file = new File([], "example.pdf");
  await analyzeDocument(file, ["Imported"], true, undefined, ["Local"]);
  expect(analyzeDocumentLocal).toHaveBeenCalledWith(file, ["Imported", "Local"], expect.any(Function));
  expect(JSON.parse(fetcher.mock.calls[0][1].body).companies).toEqual(["Imported"]);
});

it("uses a low-confidence organization span only after earlier stages abstain", () => {
  const match = resolveCompanyMatch("Reference 42\nEmployer: Northwind Logistics", []);
  expect(match.suggestedName).toBe("Northwind Logistics");
  expect(classifyCompanyMatch(match)).toEqual({ method: "semantic_fallback", confidence: 0.65 });
  expect(resolveCompanyMatch("Northwind Logistics\nVendor: Other Foods", []).suggestedName).toBe("Other Foods");
  expect(resolveCompanyMatch("Northwind Logistics\nIssuer: Other Foods", []).ambiguous).toBe(true);
  for (const text of ["Employer:\fNorthwind Logistics", "Buyer: Northwind Logistics", "Terms of Services", "Prepared by: Jane Doe"]) {
    expect(resolveCompanyMatch(text, []).suggestedName).toBeNull();
  }
});

it("excludes unconfirmed suggestions and filename text from download memory", () => {
  const form = new FormData();
  form.set("filename", "Northwind Logistics - 2026.pdf");
  form.set("company", " Northwind Logistics ");
  expect(confirmedCompany(form)).toBeNull();
  form.set("confirmed", "on");
  expect(confirmedCompany(form)).toBe("Northwind Logistics");
});
