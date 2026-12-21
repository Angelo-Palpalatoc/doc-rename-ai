import { afterEach, expect, it, vi } from "vitest";
import {
  clearModelCache,
  getModelCacheStatus,
  loadModel,
  loadOcrModels,
  OCR_MODEL_CACHE_NAME,
} from "../model-loader";

vi.mock("../models.json", () => ({
  default: {
    det: {
      file: "det.onnx",
      sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      bytes: 3,
    },
    rec: {
      file: "rec.onnx",
      sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      bytes: 3,
    },
    dict: {
      file: "en_dict.txt",
      sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      bytes: 3,
    },
  },
}));

function makeStreamingResponse(parts: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const p of parts) controller.enqueue(encoder.encode(p));
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

function setup() {
  const store = new Map<string, Response>();
  const cache = {
    match: vi.fn(async (url: string) => store.get(url)?.clone()),
    put: vi.fn(async (url: string, resp: Response) => {
      store.set(url, resp);
    }),
    delete: vi.fn(async (url: string) => store.delete(url)),
  };
  const cachesMock = {
    open: vi.fn().mockResolvedValue(cache),
    delete: vi.fn(async () => {
      store.clear();
      return true;
    }),
  };
  vi.stubGlobal("caches", cachesMock);
  vi.stubGlobal("fetch", vi.fn(async () => makeStreamingResponse(["a", "bc"])));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  return { cache, cachesMock, store };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("streams progress, stores verified bytes, and reuses them offline", async () => {
  const { cache } = setup();
  const expected = new TextEncoder().encode("abc");
  const events: number[] = [];

  expect(await loadModel("det", (p) => events.push(p.percent))).toEqual(expected);
  expect(events.length).toBeGreaterThanOrEqual(2);
  expect(events[events.length - 1]).toBe(100);

  const [url] = cache.put.mock.calls[0];
  expect(url).toMatch(/^\/models\/[a-f0-9]{64}\/det\.onnx$/);
  expect(fetch).toHaveBeenCalledWith(url, expect.objectContaining({ mode: "same-origin" }));

  const cachedEvents: boolean[] = [];
  expect(await loadModel("det", (p) => cachedEvents.push(p.fromCache))).toEqual(expected);
  expect(cachedEvents).toEqual([true]);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("loads det, rec, and dict with aggregate progress and reports cache status", async () => {
  const { cachesMock } = setup();

  const before = await getModelCacheStatus();
  expect(before).toEqual({
    supported: true,
    cached: false,
    cachedCount: 0,
    totalCount: 3,
    totalBytes: 9,
  });

  const percents: number[] = [];
  const loaded = await loadOcrModels((p) => percents.push(p.percent));
  expect(loaded.fromCache).toBe(false);
  expect(loaded.dict).toBe("abc");
  expect(percents[percents.length - 1]).toBe(100);

  const after = await getModelCacheStatus();
  expect(after.cached).toBe(true);
  expect(after.cachedCount).toBe(3);

  const warm = await loadOcrModels();
  expect(warm.fromCache).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(3);

  expect(await clearModelCache()).toBe(true);
  expect(cachesMock.delete).toHaveBeenCalledWith(OCR_MODEL_CACHE_NAME);
  expect((await getModelCacheStatus()).cached).toBe(false);
});

it("evicts corrupt hits and never caches a bad download", async () => {
  const { cache } = setup();
  cache.match.mockResolvedValueOnce(new Response("bad"));
  vi.mocked(fetch).mockResolvedValueOnce(new Response("xyz"));
  await expect(loadModel("det")).rejects.toThrow("SHA-256 mismatch");
  expect(cache.delete).toHaveBeenCalledOnce();
  expect(cache.put).not.toHaveBeenCalled();
});

it("reports missing assets without caching them", async () => {
  const { cache } = setup();
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 404 }));
  await expect(loadModel("det")).rejects.toThrow("HTTP 404");
  expect(cache.put).not.toHaveBeenCalled();
});

it("returns verified bytes despite quota or storage restrictions", async () => {
  const { cache } = setup();
  cache.put.mockRejectedValueOnce(new Error("quota"));
  const expected = new TextEncoder().encode("abc");
  expect(await loadModel("det")).toEqual(expected);

  vi.stubGlobal("caches", undefined);
  expect(await loadModel("det")).toEqual(expected);
  expect(await getModelCacheStatus()).toMatchObject({ supported: false, cached: false });
  expect(await clearModelCache()).toBe(false);
});
