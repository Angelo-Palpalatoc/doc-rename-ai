import { afterEach, expect, it, vi } from "vitest";
import { readOrientations } from "../ocr/engine";

afterEach(() => vi.unstubAllGlobals());

function fixture() {
  const rotate = vi.fn();
  const close = vi.fn();
  const sizes: number[][] = [];
  const canvases: OffscreenCanvas[] = [];
  vi.stubGlobal("OffscreenCanvas", class {
    constructor(public width: number, public height: number) {}
    getContext() { return { translate: vi.fn(), rotate, drawImage: vi.fn() }; }
  });
  vi.stubGlobal("createImageBitmap", async (canvas: OffscreenCanvas) => {
    sizes.push([canvas.width, canvas.height]);
    canvases.push(canvas);
    return { close };
  });
  return { rotate, close, sizes, canvases };
}

const original = { width: 20, height: 30 } as ImageBitmap;

it("compares all rotations by readable characters, preserving the winning layout", async () => {
  const { rotate, close, sizes, canvases } = fixture();
  const winner = { text: "CAFÉ 42", blocks: [{ text: "CAFÉ 42", page: 1, x: 0, y: 0, width: 1, height: 1 }] };
  const results = [{ text: "ab                 c", blocks: [] }, { text: "!".repeat(30), blocks: [] },
    winner, { text: "123456", blocks: [] }];
  expect(await readOrientations(original, async () => results.shift()!)).toBe(winner);
  expect(rotate.mock.calls.flat()).toEqual([Math.PI / 2, Math.PI, 3 * Math.PI / 2]);
  expect(sizes).toEqual([[30, 20], [20, 30], [30, 20]]);
  expect(canvases.every(c => !c.width && !c.height)).toBe(true);
  expect(close).toHaveBeenCalledTimes(3);
});

it("stops at 15 non-whitespace characters and releases failed retries", async () => {
  const { close, rotate } = fixture();
  await readOrientations(original, async () => ({ text: "12345 67890 12345", blocks: [] }));
  expect(rotate).not.toHaveBeenCalled();
  const scan = vi.fn().mockResolvedValueOnce({ text: "12345678901234", blocks: [] })
    .mockRejectedValueOnce(new Error("OCR failed"));
  await expect(readOrientations(original, scan)).rejects.toThrow("OCR failed");
  expect(close).toHaveBeenCalledOnce();
});

it("keeps the original scan when OffscreenCanvas is unavailable", async () => {
  vi.stubGlobal("OffscreenCanvas", undefined);
  vi.stubGlobal("createImageBitmap", vi.fn());
  const result = { text: "short", blocks: [] };
  const scan = vi.fn().mockResolvedValue(result);
  await expect(readOrientations(original, scan)).resolves.toBe(result);
  expect(scan).toHaveBeenCalledOnce();
});

it.each([
  [1, .25, .5, .125, .375],
  [2, .5, .625, .375, .125],
  [3, .625, .125, .125, .375],
])("restores display coordinates after %i clockwise turns", async (turns, x, y, width, height) => {
  fixture();
  let index = 0;
  const result = await readOrientations(original, async () => index++ === turns ? {
    text: "ABC",
    blocks: [{ page: 1, text: "ABC", x: .125, y: .25, width: .375, height: .125, confidence: .8 }],
  } : { text: "", blocks: [] });
  expect(result.blocks).toEqual([{ page: 1, text: "ABC", x, y, width, height, confidence: .8 }]);
});
