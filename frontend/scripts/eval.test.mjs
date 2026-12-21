import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import manifest from "../eval/manifest.json";
import { extractPage, installCanvas } from "../eval/extract.mjs";
import { score, summary } from "../eval/score.mjs";
import { fetchSample, validateManifest } from "./fetch-eval.mjs";

afterEach(() => vi.unstubAllGlobals());

it("rejects duplicate cases and unsafe filenames", () => {
  expect(validateManifest(manifest)).toBe(manifest);
  expect(() => validateManifest([...manifest, manifest[0]])).toThrow("duplicate");
  expect(() => validateManifest([{ ...manifest[0], id: "../bad" }])).toThrow("Invalid");
});

it("rejects HTML responses and reuses valid downloads offline", async () => {
  const root = await mkdtemp(".eval-test-");
  try {
    const bytes = await readFile("../sample-docs/scan_001.pdf");
    const fetcher = vi.fn().mockResolvedValueOnce(new Response("<html>"))
      .mockResolvedValueOnce(new Response(bytes));
    vi.stubGlobal("fetch", fetcher);
    await expect(fetchSample(manifest[0], root)).rejects.toThrow("Invalid");
    expect(await fetchSample(manifest[0], root)).toEqual(bytes);
    expect(await fetchSample(manifest[0], root)).toEqual(bytes);
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    await rm(root, { recursive: true });
  }
});

it("runs the PDF.js Node adapter against a local regression fixture", async () => {
  installCanvas(vi);
  const bytes = await readFile("../sample-docs/scan_001.pdf");
  const extraction = await extractPage(bytes, 1, vi.fn());
  expect(extraction.source).toBe("pdf_text");
  expect(extraction.blocks.length).toBeGreaterThan(0);
  expect(extraction.text).toContain(extraction.blocks[0].text);
  await expect(extractPage(bytes, 2, vi.fn())).rejects.toThrow();
});

it("scores with no registry hints and keeps misses in the denominator", () => {
  const extraction = { text: "This is to certify that HARBORLINE FOODS INC has been registered." };
  expect(score(extraction, "Harborline Foods, Inc.")).toBe("correct");
  expect(score(extraction, "Other Inc.")).toBe("wrong");
  expect(score({ text: "" }, "Other Inc.")).toBe("missing");
  expect(summary([{ outcome: "error" }])).toBe("incomplete (1/1 errors)");
  expect(summary([{ outcome: "correct" }, { outcome: "missing" }])).toBe("1/2 (50.0%)");
});

it("renders a page with no text layer into an OCR bitmap", async () => {
  installCanvas(vi);
  const original = await readFile("../sample-docs/scan_001.pdf", "latin1");
  // Remove just the content reference without moving PDF cross-reference offsets.
  const blank = original.replace(/\/Contents\[\d+ 0 R\]/, ref => " ".repeat(ref.length));
  const recognize = vi.fn(async bitmap => {
    expect(bitmap.width).toBeGreaterThan(0);
    expect(bitmap.getContext("2d").getImageData(0, 0, 1, 1).data[0]).toBe(255);
    return { text: "", blocks: [] };
  });
  const result = await extractPage(Buffer.from(blank, "latin1"), 1, recognize);
  expect(result.source).toBe("rapidocr");
  expect(recognize).toHaveBeenCalledOnce();
});
