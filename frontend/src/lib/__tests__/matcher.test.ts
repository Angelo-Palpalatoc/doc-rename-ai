import { describe, expect, it } from "vitest";
import {
  classifyCompanyMatch,
  normalizeCompanyName,
  resolveCompanyMatch,
} from "../matcher";

it("recovers the certificate headline without guessing internal word breaks", () => {
  const text = "CERTIFICATE OF INCORPORATTON\nNORTHVALE INFRASTRUCTURESOLUTIONSINC.";
  expect(resolveCompanyMatch(text, []).suggestedName).toBe("NORTHVALE INFRASTRUCTURESOLUTIONS INC.");
});

it("matches a fused spatial banner to the registry", () => {
  const block = { text: "NORTHVALE SYSTEMSCORP.", page: 1, x: 0.1, y: 0.2, width: 0.8, height: 0.04 };
  const company = "Northvale Systems Corp.";
  expect(resolveCompanyMatch(block.text, [company], [block])).toMatchObject({
    suggestedName: company,
    matchKind: "exact",
  });
});

describe("matcher.normalizeCompanyName", () => {
  it("removes presentation punctuation and collapses whitespace", () => {
    expect(normalizeCompanyName("  Harborline Foods, Inc.  ")).toBe(
      "HARBORLINE FOODS INC"
    );
    expect(normalizeCompanyName("O’Connor & Sons, Corp.")).toBe(
      "OCONNOR & SONS CORP"
    );
  });
});

describe("matcher.resolveCompanyMatch", () => {
  it("matches company list exactly while ignoring punctuation", () => {
    const text =
      "This is to certify that HARBORLINE FOODS INC has been registered.";
    const companies = ["Harborline Foods, Inc.", "Northstar Logistics Corp."];
    const result = resolveCompanyMatch(text, companies);

    expect(result.suggestedName).toBe("Harborline Foods, Inc.");
    expect(result.matchedFromList).toBe(true);
    expect(result.matchKind).toBe("exact");
    expect(result.ambiguous).toBe(false);
    expect(classifyCompanyMatch(result)).toEqual({
      method: "company_list_exact",
      confidence: 0.98,
    });
  });

  it("tolerates a single OCR typo via fuzzy matching", () => {
    const text =
      "This is to certify that NORTHSTAK LOGISTICS CORPORATION has been registered.";
    const companies = ["Northstar Logistics Corp."];
    const result = resolveCompanyMatch(text, companies);

    expect(result.suggestedName).toBe("Northstar Logistics Corp.");
    expect(result.matchedFromList).toBe(true);
    expect(result.matchKind).toBe("fuzzy");
    expect(classifyCompanyMatch(result)).toEqual({
      method: "company_list_fuzzy",
      confidence: 0.9,
    });
  });

  it("tolerates adjacent transposition via OSA distance", () => {
    const text =
      "This is to certify that HARBORLNIE FOODS INC has been registered.";
    const companies = ["Harborline Foods, Inc."];
    const result = resolveCompanyMatch(text, companies);

    expect(result.suggestedName).toBe("Harborline Foods, Inc.");
    expect(result.matchKind).toBe("fuzzy");
  });

  it("rejects fuzzy matches with different legal entity types", () => {
    const text =
      "This is to certify that NORTHSTAR LOGISTICS INCORPORATED has been registered.";
    const companies = ["Northstar Logistics Corp."];
    const result = resolveCompanyMatch(text, companies);

    expect(result.matchedFromList).toBe(false);
    expect(result.matchKind).toBe("rules_only");
    expect(result.suggestedName).toBe("NORTHSTAR LOGISTICS INCORPORATED");
    expect(classifyCompanyMatch(result)).toEqual({
      method: "deterministic_rules",
      confidence: 0.85,
    });
  });

  it("rejects fuzzy matches when digits differ in a token", () => {
    const text =
      "This is to certify that GLOBAL VENTURE2024 HOLDINGS CORP. has been registered.";
    const companies = ["Global Venture2025 Holdings Corp."];
    const result = resolveCompanyMatch(text, companies);

    expect(result.matchedFromList).toBe(false);
    expect(result.matchKind).toBe("rules_only");
  });

  it("flags multiple distinct candidates as ambiguous", () => {
    const text = [
      "This is to certify that ALPHA TRADING CORP. has been registered.",
      "This is to certify that BETA TRADING CORP. has been registered.",
    ].join("\n");
    const result = resolveCompanyMatch(text, []);

    expect(result.ambiguous).toBe(true);
    expect(result.suggestedName).toBeNull();
    expect(classifyCompanyMatch(result)).toEqual({
      method: "needs_review",
      confidence: 0.0,
    });
  });

  it("flags ambiguous when multiple registry entries are fuzzy-near", () => {
    const text =
      "This is to certify that NORTHSTAK LOGISTICS CORP. has been registered.";
    const companies = [
      "Northstar Logistics Corp.",
      "Northstag Logistics Corp.",
    ];
    const result = resolveCompanyMatch(text, companies);

    expect(result.ambiguous).toBe(true);
    expect(result.suggestedName).toBeNull();
    expect(result.matchKind).toBe("none");
  });
});
