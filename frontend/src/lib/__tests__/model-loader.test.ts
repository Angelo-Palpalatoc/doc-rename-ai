import { afterEach, expect, it, vi } from "vitest";
import { loadModel } from "../model-loader";

vi.mock("../models.json", () => ({
  default: {
    det: {
      file: "det.onnx",
      sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    },
  },
}));

function setup() {
  const cache = { match: vi.fn(), put: vi.fn(), delete: vi.fn() };
  vi.stubGlobal("caches", { open: vi.fn().mockResolvedValue(cache) });
  vi.stubGlobal("fetch", vi.fn(async () => new Response("abc")));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  return cache;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("stores verified bytes and reuses them offline", async () => {
  const cache = setup();
  const expected = new TextEncoder().encode("abc");
  expect(await loadModel("det")).toEqual(expected);
  const [url, response] = cache.put.mock.calls[0];
  expect(url).toMatch(/^\/models\/[a-f0-9]{64}\/det\.onnx$/);
  expect(fetch).toHaveBeenCalledWith(url, expect.objectContaining({ mode: "same-origin" }));
  cache.match.mockResolvedValue(response);
  expect(await loadModel("det")).toEqual(expected);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("evicts corrupt hits and never caches a bad download", async () => {
  const cache = setup();
  cache.match.mockResolvedValue(new Response("bad"));
  vi.mocked(fetch).mockResolvedValue(new Response("wrong"));
  await expect(loadModel("det")).rejects.toThrow("SHA-256 mismatch");
  expect(cache.delete).toHaveBeenCalledOnce();
  expect(cache.put).not.toHaveBeenCalled();
});

it("reports missing assets without caching them", async () => {
  const cache = setup();
  vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 404 }));
  await expect(loadModel("det")).rejects.toThrow("HTTP 404");
  expect(cache.put).not.toHaveBeenCalled();
});

it("returns verified bytes despite quota or storage restrictions", async () => {
  const cache = setup();
  cache.put.mockRejectedValue(new Error("quota"));
  const expected = new TextEncoder().encode("abc");
  expect(await loadModel("det")).toEqual(expected);
  vi.stubGlobal("caches", undefined);
  expect(await loadModel("det")).toEqual(expected);
});
