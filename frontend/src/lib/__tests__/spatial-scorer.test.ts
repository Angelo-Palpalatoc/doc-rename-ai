import { describe, expect, it } from "vitest";
import { resolveCompanyMatch } from "../matcher";
import type { TextBlock } from "../ocr/types";
import { extractSpatialCandidates } from "../spatial-scorer";

describe("spatial-scorer & universal company extraction", () => {
  it("rejects oversized low-confidence banners while retaining native text", () => {
    const line = { page: 1, x: 0.1, y: 0.05, width: 0.6, height: 0.08 };
    const noisy = { ...line, text: "IMRE. e th ql d inmbe ssistan", confidence: 0.68 };
    const issuer = { ...line, y: 0.16, height: 0.02, text: "Northstar Logistics Corp." };
    expect(extractSpatialCandidates([noisy, issuer])).toEqual([issuer.text]);
    expect(extractSpatialCandidates([{ ...issuer, confidence: 0.68 }])).toEqual([]);
  });

  it("extracts GIS CORPORATE NAME using 2D spatial cell alignment", () => {
    const blocks: TextBlock[] = [
      { page: 1, text: "GENERAL INFORMATION SHEET (GIS)", x: 0.42, y: 0.07, width: 0.25, height: 0.01 },
      { page: 1, text: "CORPORATE NAME:", x: 0.15, y: 0.33, width: 0.11, height: 0.01 },
      { page: 1, text: "PHILIPPINE ESTATES CORPORATION", x: 0.36, y: 0.344, width: 0.20, height: 0.01 },
      { page: 1, text: "BUSINESS/TRADE NAME:", x: 0.15, y: 0.36, width: 0.13, height: 0.01 },
    ];
    expect(extractSpatialCandidates(blocks)).toEqual(["PHILIPPINE ESTATES CORPORATION"]);
  });

  it("extracts non-suffix letterhead company followed by a street address", () => {
    const blocks: TextBlock[] = [
      { page: 1, text: "Azure Interior", x: 0.05, y: 0.053, width: 0.14, height: 0.012 },
      { page: 1, text: "4557 De Silva St", x: 0.05, y: 0.072, width: 0.16, height: 0.012 },
      { page: 1, text: "Fremont CA 94538", x: 0.05, y: 0.09, width: 0.15, height: 0.012 },
      { page: 1, text: "Invoice INV/2023/03/0008", x: 0.05, y: 0.243, width: 0.25, height: 0.024 },
    ];
    expect(extractSpatialCandidates(blocks)).toEqual(["Azure Interior"]);
  });

  it("extracts inline DIN window-envelope sender line", () => {
    const blocks: TextBlock[] = [
      { page: 1, text: "QualityHosting AG - Uferweg 40-42 - D-63571 Gelnhausen", x: 0.11, y: 0.166, width: 0.45, height: 0.009 },
      { page: 1, text: "iViveLabs Ltd.", x: 0.11, y: 0.24, width: 0.15, height: 0.011 },
    ];
    expect(extractSpatialCandidates(blocks)).toEqual(["QualityHosting AG"]);
  });

  it("extracts issuer from invoice 'sold by' clause", () => {
    const match = resolveCompanyMatch(
      "Amazon Web Services Invoice\nAll AWS Services are sold by Amazon Web Services, Inc.\nBill to Address:\nATTN: iViveLabs Limited",
      [],
    );
    expect(match.suggestedName).toBe("Amazon Web Services, Inc.");
    expect(match.ambiguous).toBe(false);
  });

  it("recovers noisy OCR Amended Articles OF / FIRST clause and skips (formerly ...)", () => {
    const text = [
      "AMENDED ARTICLES O NORPORO",
      "OF",
      "ASIAN TERMINALS, INC.",
      "(fomerly MARINA PORT SERVICES, INC.)",
      "FIRST. h h t n be",
      "ASIAN TERMINALS, INC.",
    ].join("\n");
    const match = resolveCompanyMatch(text, []);
    expect(match.suggestedName).toBe("ASIAN TERMINALS, INC.");
  });

  it("combines 2 distinct subject companies with ' - ' when spatial blocks are present", () => {
    const text = "This is to certify that ALPHA TRADING CORP. has been registered.\nThis is to certify that BETA TRADING CORP. has been registered.";
    const dummyBlocks: TextBlock[] = [
      { page: 1, text: "ALPHA TRADING CORP.", x: 0.1, y: 0.2, width: 0.3, height: 0.02 },
    ];
    const match = resolveCompanyMatch(text, [], dummyBlocks);
    expect(match.suggestedName).toBe("ALPHA TRADING CORP. - BETA TRADING CORP.");
    expect(match.ambiguous).toBe(false);
  });
});
