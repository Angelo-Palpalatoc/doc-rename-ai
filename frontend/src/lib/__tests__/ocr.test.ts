import { unzipSync } from "fflate";
import { buildRenamedZip } from "../export";
import { afterEach, expect, it, vi } from "vitest";
import { extractPdf, pdfBlock, renderPdfPreview, renderScale } from "../ocr/pdf-extract";
import { decodeCtc, detectBoxes, detectorSize, normalize } from "../ocr/ppocr";
import { analyzeDocumentLocal } from "../local-pipeline";
import { recognizeBitmap } from "../ocr/client";

vi.mock("../ocr/client", () => ({ recognizeBitmap: vi.fn() }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function fixture(lengths: number[], images = false) {
  const canvas = { width: 0, height: 0 };
  const close = vi.fn();
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal("createImageBitmap", async () => ({ close }));
  const cleanup = vi.fn();
  const destroy = vi.fn(async () => {});
  const render = vi.fn(() => ({ promise: Promise.resolve() }));
  const getPage = async (i: number) => ({
    getTextContent: async () => ({ items: [{ str: "x".repeat(lengths[i - 1]), width: 150, transform: [12, 0, 0, 12, 300, 388] }] }),
    getOperatorList: async () => ({ fnArray: images ? [42] : [] }),
    getViewport: () => ({ width: 600, height: 800, convertToViewportPoint: (x: number, y: number) => [x, 800 - y] }),
    render, cleanup,
  });
  const task = { promise: Promise.resolve({ numPages: lengths.length, getPage }), destroy };
  const api = {
    OPS: { paintImageXObject: 42 },
    GlobalWorkerOptions: { workerSrc: "" },
    getDocument: () => task,
  };
  const ocr = vi.fn(async () => ({
    text: "scan", blocks: [{ page: 1, text: "scan", x: 0, y: 0, width: 1, height: 1 }],
  }));
  const run = () => extractPdf(new ArrayBuffer(1), ocr, undefined, api);
  return { api, run, ocr, cleanup, destroy, close, canvas, render, task };
}

it("caps embedded pages without loading OCR and retains the full count", async () => {
  const f = fixture(Array(31).fill(60));
  const result = await f.run();
  expect(result.page_count).toBe(31);
  expect(result.source).toBe("pdf_text");
  expect(result.text.split("\f")).toHaveLength(30);
  expect(f.render).not.toHaveBeenCalled();
  expect(f.ocr).not.toHaveBeenCalled();
  expect(f.cleanup).toHaveBeenCalledTimes(30);
  expect(f.destroy).toHaveBeenCalledOnce();
});

it("handles image watermarks, fallback and hybrid boundaries", async () => {
  const f = fixture([59, 199, 200], true);
  f.ocr.mockResolvedValueOnce({ text: "", blocks: [] });
  expect(await f.run()).toEqual({
    text: "x".repeat(59) + "\fscan\f" + "x".repeat(200),
    source: "hybrid", page_count: 3,
    blocks: [
      { page: 1, text: "x".repeat(59), x: .5, y: .5, width: .25, height: expect.closeTo(.015) },
      { page: 2, text: "scan", x: 0, y: 0, width: 1, height: 1 },
      { page: 3, text: "x".repeat(200), x: .5, y: .5, width: .25, height: expect.closeTo(.015) },
    ],
  });
  expect(f.ocr).toHaveBeenCalledTimes(2);
  expect(f.close).toHaveBeenCalledTimes(2);
  expect(f.canvas).toEqual({ width: 0, height: 0 });
});

it("releases page, document and pixels after inference errors", async () => {
  const f = fixture([0]);
  f.ocr.mockRejectedValueOnce(new Error("Inference failed"));
  await expect(f.run()).rejects.toThrow("Inference failed");
  for (const fn of [f.cleanup, f.destroy, f.close]) expect(fn).toHaveBeenCalledOnce();
  expect(f.canvas).toEqual({ width: 0, height: 0 });
});

it.each([["PasswordException", "Unlock"], ["InvalidPDFException", "Corrupt"]])(
  "explains %s and destroys the loading task", async (name, message) => {
    const f = fixture([0]);
    f.task.promise = Promise.reject(Object.assign(new Error(), { name }));
    await expect(f.run()).rejects.toThrow(message);
    expect(f.destroy).toHaveBeenCalledOnce();
  },
);

it("rejects zero pages and clamps PDF scale", async () => {
  await expect(fixture([]).run()).rejects.toThrow("Empty PDF");
  expect([100, 600, 2000].map(width => renderScale({ width, height: 100 }))).toEqual([2.5, 2, 1.2]);
});

it("normalizes BGR channels, pads and aligns detector dimensions", () => {
  expect(detectorSize(1400, 700)).toEqual([1280, 640]);
  expect(detectorSize(941, 1672)).toEqual([736, 1280]);
  expect(detectorSize(1, 1)).toEqual([32, 32]);
  const image = { width: 1, height: 1, data: new Uint8ClampedArray([255, 0, 0, 255]) };
  expect([...normalize(image as ImageData, false, 2)]).toEqual([-1, 0, -1, 0, 1, 0]);
});

it.each([-1.5, 1.5])("keeps adjacent lines tight at %s degrees", degrees => {
  const angle = degrees * Math.PI / 180;
  const map = new Float32Array(720 * 80);
  for (let x = 20; x < 700; x++) {
    const offset = Math.round((x - 359.5) * Math.tan(angle));
    for (const row of [24, 48]) {
      for (let y = row - 4; y < row + 4; y++) map[(y + offset) * 720 + x] = 1;
    }
  }
  const boxes = detectBoxes(map, 720, 80);
  expect(boxes).toHaveLength(2);
  for (const [i, box] of boxes.entries()) {
    expect(box.angle).toBeCloseTo(angle, 3);
    expect(box.cx).toBeCloseTo(360);
    expect(box.cy).toBeCloseTo(24 + i * 24);
    expect(box.rotWidth).toBeGreaterThan(680);
    expect(box.rotHeight).toBeLessThan(20);
  }
});

it("keeps horizontal expansion while limiting headline height for recognition", () => {
  const map = new Float32Array(160 * 40);
  for (let y = 10; y < 30; y++) {
    map.fill(1, y * 160 + 20, y * 160 + 140);
  }
  expect(detectBoxes(map, 160, 40)).toMatchObject([{ rotWidth: 146, rotHeight: 28 }]);
});

it("orders connected regions, clips expansion and ignores noise", () => {
  const map = new Float32Array(40 * 20);
  for (let row = 0; row < 4; row++) {
    map.fill(0.9, row * 40 + 34, row * 40 + 40);
    map.fill(0.9, row * 40 + 40, row * 40 + 46);
  }
  map[700] = 1;
  const boxes = detectBoxes(map, 40, 20);
  expect(boxes).toHaveLength(2);
  expect(boxes[0].x).toBe(0);
  expect(boxes[1].x + boxes[1].width).toBe(40);
});

it("collapses CTC repeats except across blanks and preserves spaces", () => {
  const scores = [1, 1, 0, 1, 3, 2].flatMap(k => [0, 1, 2, 3].map(i => Number(i === k)));
  expect(decodeCtc(Float32Array.from(scores), 4, ["A", "B"])).toBe("AA B");
});

it("hashes originals, bounds images and returns deterministic backend fields", async () => {
  const close = vi.fn();
  const decode = vi.fn(async () => ({ width: 2800, height: 1200, close }));
  vi.stubGlobal("createImageBitmap", decode);
  vi.mocked(recognizeBitmap).mockResolvedValueOnce({ blocks: [], text: "This is to certify that HARBORLINE FOODS INC has been registered." });
  const result = await analyzeDocumentLocal(new File(["abc"], "doc.JPG"), ["Harborline Foods, Inc."]);
  expect(result).toMatchObject({
    sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    method: "company_list_exact", safe_filename: "Harborline Foods, Inc.jpg",
    extension: ".jpg", llm_used: false, ocr_source: "rapidocr",
  });
  expect(decode).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ resizeWidth: 1400 }));
  expect(close).toHaveBeenCalledTimes(2);
});

it("projects rotated PDF text and clips it to the page", () => {
  const viewport = { width: 100, height: 200, convertToViewportPoint: (x: number, y: number) => [x, 200 - y] };
  const item = { str: "title", width: 80, transform: [0, 25, -25, 0, 50, 150] };
  expect(pdfBlock(item, 2, viewport)).toEqual({ page: 2, text: "title", x: .25, y: 0, width: .25, height: .25 });
  expect(pdfBlock({ ...item, width: NaN }, 2, viewport)).toBeUndefined();
});

it("keeps weak OCR separate from an exact company match through audit export", async () => {
  vi.stubGlobal("createImageBitmap", async () => ({ width: 300, height: 200, close: vi.fn() }));
  const file = new File(["abc"], "scan.jpg");
  const text = "This is to certify that HARBORLINE FOODS INC has been registered.";
  vi.mocked(recognizeBitmap).mockResolvedValueOnce({
    text, blocks: [{ text, page: 1, x: .25, y: .25, width: .5, height: .125, confidence: .64 }],
  });
  const analysis = await analyzeDocumentLocal(file, ["Harborline Foods, Inc."]);
  expect(analysis).toMatchObject({
    method: "company_list_exact", ambiguous: false, low_ocr_quality: true, ocr_confidence: .64,
    evidence_grounding: [{ page: 1, x: .25, y: .25, width: .5, height: .125, confidence: .64 }],
  });
  expect(analysis.confidence).toBeGreaterThan(.72);
  const zip = await buildRenamedZip([{ file, analysis, targetName: "Reviewed" }], { includeAuditManifest: true });
  const entries = unzipSync(new Uint8Array(await zip.arrayBuffer()));
  const json = new TextDecoder().decode(entries["audit_manifest.json"]);
  expect(json).not.toContain("has been registered");
  expect(JSON.parse(json).files[0]).toMatchObject({
    final_filename: "Reviewed.jpg", sha256: analysis.sha256, confidence: analysis.confidence,
    low_ocr_quality: true, ocr_confidence: .64, evidence_grounding: analysis.evidence_grounding,
  });
});

it("renders only the one-based evidence page and leaves its canvas intact", async () => {
  const f = fixture([60, 60]);
  const getPage = vi.spyOn(await f.task.promise, "getPage");
  const canvas = document.createElement("canvas");
  await renderPdfPreview(new File(["pdf"], "test.pdf"), 2, canvas, new AbortController().signal, f.api);
  expect(getPage).toHaveBeenCalledExactlyOnceWith(2);
  expect(f.render).toHaveBeenCalledOnce();
  expect(canvas).toMatchObject({ width: 600, height: 800 });
  expect(f.cleanup).toHaveBeenCalledOnce();
  expect(f.destroy).toHaveBeenCalledOnce();
  expect(f.api.GlobalWorkerOptions.workerSrc).toMatch(/^\/ort\/pdfjs-dist-/);
});

it("releases the PDF and propagates rendering failures for full PDF fallback", async () => {
  const f = fixture([60]);
  f.render.mockImplementationOnce(() => { throw new Error("render failed"); });
  await expect(renderPdfPreview(new File(["pdf"], "test.pdf"), 1, document.createElement("canvas"),
    new AbortController().signal, f.api)).rejects.toThrow("render failed");
  expect(f.cleanup).toHaveBeenCalledOnce();
  expect(f.destroy).toHaveBeenCalledOnce();
});
