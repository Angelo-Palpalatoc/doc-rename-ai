import { describe, expect, it } from "vitest";
import { allocateFilename, extractCandidates, safeStem, separateFusedLegalSuffix } from "../rules";

describe("separateFusedLegalSuffix", () => {
  it.each([
    ["SOLUTIONSINC.", "SOLUTIONS INC."],
    ["TRADINGCORPORATION", "TRADING CORPORATION"],
    ["SYSTEMSCORP.", "SYSTEMS CORP."],
    ["HOLDINGSLTD.", "HOLDINGS LTD."],
    ["ABCINC", "ABC INC"],
  ])("repairs %s", (raw, expected) => {
    expect(separateFusedLegalSuffix(raw)).toBe(expected);
  });

  it.each(["ABINC.", "SolutionsINC.", "ABCinc", "ABC INC.", "ABCINC. EAST", "MEXICO", "INCORPORATION"])(
    "leaves %s intact",
    value => expect(separateFusedLegalSuffix(value)).toBe(value),
  );
});

it("stops at the recovered suffix before unrelated body text", () => {
  expect(extractCandidates("This is to certify that\nNORTHVALE SYSTEMSCORP.\nOTHER INC."))
    .toEqual(["NORTHVALE SYSTEMS CORP."]);
});

it("accepts the OCR heading swap only on the presentation's page", () => {
  const heading = "CERTIFICATE OF INCORPORATTON";
  const body = "KNOW ALL PERSONS BY THESE PRESENTS:\nNORTHVALE TRADINGCORPORATION";
  expect(extractCandidates(heading + "\n" + body)).toEqual(["NORTHVALE TRADING CORPORATION"]);
  expect(extractCandidates(heading + "\f" + body)).toEqual([]);
});

describe("rules.extractCandidates", () => {
  it("extracts company name from certify anchor", () => {
    const text = [
      "CERTIFICATE OF INCORPORATION",
      "This is to certify that",
      "NORTHSTAR LOGISTICS CORPORATION",
      "has been duly incorporated under existing laws.",
    ].join("\n");
    expect(extractCandidates(text)).toEqual(["NORTHSTAR LOGISTICS CORPORATION"]);
  });

  it("recovers a missing c in the secretary role within the introduction", () => {
    const text = [
      "SECRETARY'S CERTIFICATE",
      "Assistant Corporate Seretary of the HARBORLINE FOODS, INC.",
      "RESOLVED that the Seretary of OTHER CORP. may sign.",
    ].join("\n");
    expect(extractCandidates(text)).toEqual(["HARBORLINE FOODS, INC."]);
  });

  it("ignores bank mentioned in secretary certificate resolution", () => {
    const text = [
      "SECRETARY'S CERTIFICATE",
      "I, Jane Doe, Corporate Secretary of HARBORLINE FOODS, INC. (the 'Corporation'),",
      "do hereby certify that the Board resolved to open an account with METRO TRUST BANK CORP.",
    ].join("\n");
    expect(extractCandidates(text)).toEqual(["HARBORLINE FOODS, INC."]);
  });

  it("extracts corporate name from GIS field", () => {
    const text = [
      "GENERAL INFORMATION SHEET (GIS)",
      "1. CORPORATE NAME: PACIFIC RIDGE SOLAR HOLDINGS, CORP.",
      "2. DATE REGISTERED: 2024-05-10",
    ].join("\n");
    expect(extractCandidates(text)).toEqual([
      "PACIFIC RIDGE SOLAR HOLDINGS, CORP.",
    ]);
  });

  it("extracts company name from Articles FIRST clause", () => {
    const text = [
      "ARTICLES OF INCORPORATION",
      "FIRST: That the name of the corporation shall be:",
      "VERDANT AGRI VENTURES INCORPORATED",
      "SECOND: That the primary purpose...",
    ].join("\n");
    expect(extractCandidates(text)).toEqual([
      "VERDANT AGRI VENTURES INCORPORATED",
    ]);
  });

  it("prevents cross-page heading authorization across form-feed boundary", () => {
    const text =
      "CERTIFICATE OF INCORPORATION\n\f" +
      "KNOW ALL PERSONS BY THESE PRESENTS:\n" +
      "ORION BUILDERS CORP.\n";
    expect(extractCandidates(text)).toEqual([]);
  });

  it("extracts display block after presentation anchor on same page as certificate heading", () => {
    const text = [
      "CERTIFICATE OF INCORPORATION",
      "KNOW ALL PERSONS BY THESE PRESENTS:",
      "ORION BUILDERS CORP.",
      "has been duly registered.",
    ].join("\n");
    expect(extractCandidates(text)).toEqual(["ORION BUILDERS CORP."]);
  });

  it("deduplicates identical candidates case-insensitively", () => {
    const text = [
      "This is to certify that NORTHSTAR LOGISTICS CORP. has been registered.",
      "This is to certify that Northstar   Logistics Corp. has been registered.",
    ].join("\n");
    expect(extractCandidates(text)).toEqual(["NORTHSTAR LOGISTICS CORP."]);
  });
});

describe("rules.safeStem", () => {
  it("sanitizes invalid filename characters and prefixes Windows reserved names", () => {
    expect(safeStem('Acme / Global: "Logistics" Inc.')).toBe(
      "Acme Global Logistics Inc"
    );
    expect(safeStem("CON")).toBe("_CON");
    expect(safeStem("lpt1.txt")).toBe("_lpt1.txt");
  });

  it("rejects blank names and names longer than 140 characters", () => {
    expect(() => safeStem("   ")).toThrow("Enter a verified company name.");
    expect(() => safeStem("A".repeat(141))).toThrow(
      "Shorten the output name to 140 characters or fewer."
    );
  });
});

describe("rules.allocateFilename", () => {
  it("allocates deterministic (1), (2) suffixes case-insensitively", () => {
    const existing = [
      "Northstar Logistics Corp.pdf",
      "northstar logistics corp (1).pdf",
    ];
    expect(
      allocateFilename("Northstar Logistics Corp", ".pdf", existing)
    ).toBe("Northstar Logistics Corp (2).pdf");
  });

  it("returns base filename when there is no collision", () => {
    expect(allocateFilename("Harborline Foods, Inc.", ".pdf", [])).toBe(
      "Harborline Foods, Inc.pdf"
    );
  });

  it("rejects invalid extensions", () => {
    expect(() => allocateFilename("Acme Corp", "pdf", [])).toThrow(
      "Unsupported file extension."
    );
    expect(() => allocateFilename("Acme Corp", ".pdf/bad", [])).toThrow(
      "Unsupported file extension."
    );
  });
});

it("rejects invalid document dates with or without a collision", () => {
  for (const date of ["2024-02-30", "../unsafe"]) {
    expect(() => allocateFilename("Acme", ".pdf", [], date))
      .toThrow("Invalid document date");
    expect(() => allocateFilename("Acme", ".pdf", ["Acme.pdf"], date))
      .toThrow("Invalid document date");
  }
});

it("extracts company from Secretary Certificate when OCR drops space in heading", () => {
  const text = "SECRETARY'SCERTIFICATE\nI, ATTY. MARIA CRUZ, Assistant Corporate Secretary of ABC SOLUTIONS INC.(the \"Corporation),\nDO HEREBY CERTIFY THAT:";
  expect(extractCandidates(text)).toContain("ABC SOLUTIONS INC.");
});

it("does not split INCORPORATION into IN CORPORATION", () => {
  expect(separateFusedLegalSuffix("CERTIFICATEOFINCORPORATION")).toBe("CERTIFICATEOFINCORPORATION");
});
