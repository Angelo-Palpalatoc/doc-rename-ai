import models from "./models.json";

export const OCR_MODEL_CACHE_NAME = "docrename-ppocr-v4-en-v1";
export type ModelId = keyof typeof models;

export interface ModelLoadProgress {
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  currentFile: string;
  fromCache: boolean;
}

export interface ModelCacheStatus {
  supported: boolean;
  cached: boolean;
  cachedCount: number;
  totalCount: number;
  totalBytes: number;
}

export interface LoadedOcrModels {
  det: Uint8Array;
  rec: Uint8Array;
  dict: string;
  fromCache: boolean;
}

const MODEL_IDS = Object.keys(models) as ModelId[];

export function modelUrl(id: ModelId): string {
  const { file, sha256 } = models[id];
  return `/models/${sha256}/${file}`;
}

export function totalModelBytes(): number {
  return MODEL_IDS.reduce((sum, id) => sum + models[id].bytes, 0);
}

async function readResponseWithProgress(
  response: Response,
  expectedBytes: number,
  onChunk?: (loadedForAsset: number) => void,
): Promise<Uint8Array> {
  if (!response.body || !onChunk) {
    const buf = new Uint8Array(await response.arrayBuffer());
    onChunk?.(buf.byteLength);
    return buf;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      chunks.push(value);
      loaded += value.byteLength;
      onChunk(Math.min(loaded, Math.max(expectedBytes, loaded)));
    }
  }

  const combined = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

async function verifyBytes(
  bytes: Uint8Array,
  file: string,
  expectedSha256: string,
  expectedBytes?: number,
): Promise<Uint8Array> {
  if (expectedBytes !== undefined && bytes.byteLength !== expectedBytes) {
    throw new Error(`${file}: size mismatch (${bytes.byteLength} !== ${expectedBytes})`);
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
  const actual = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  if (actual !== expectedSha256) throw new Error(`${file}: SHA-256 mismatch`);
  return bytes;
}

async function loadModelInternal(
  id: ModelId,
  onAssetBytes?: (loadedForAsset: number, fromCache: boolean) => void,
): Promise<{ bytes: Uint8Array; fromCache: boolean }> {
  if (!Object.hasOwn(models, id)) throw new Error("Unknown OCR model");
  if (!globalThis.crypto?.subtle) {
    throw new Error("Model verification requires Web Crypto. Use HTTPS or localhost.");
  }

  const { file, sha256, bytes: expectedBytes } = models[id];
  const url = modelUrl(id);
  let cache: Cache | undefined;

  try {
    cache = await globalThis.caches?.open(OCR_MODEL_CACHE_NAME);
    const hit = await cache?.match(url);
    if (hit && cache) {
      try {
        if (!hit.ok) throw new Error(`${file}: HTTP ${hit.status}`);
        const raw = new Uint8Array(await hit.arrayBuffer());
        const verified = await verifyBytes(raw, file, sha256, expectedBytes);
        onAssetBytes?.(verified.byteLength, true);
        return { bytes: verified, fromCache: true };
      } catch (error) {
        console.warn("Discarding invalid OCR model", error);
        await cache.delete(url);
      }
    }
  } catch (error) {
    console.warn("OCR cache unavailable", error);
  }

  // Bypass the immutable HTTP cache so a corrupt response can be repaired.
  const response = await fetch(url, { mode: "same-origin", cache: "no-store" });
  if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`);
  const raw = await readResponseWithProgress(
    response,
    expectedBytes,
    onAssetBytes ? (n) => onAssetBytes(n, false) : undefined,
  );
  const verified = await verifyBytes(raw, file, sha256, expectedBytes);

  try {
    const cacheCopy = new Uint8Array(verified.byteLength);
    cacheCopy.set(verified);
    await cache?.put(
      url,
      new Response(cacheCopy.buffer, {
        headers: { "Content-Type": "application/octet-stream" },
      }),
    );
  } catch (error) {
    console.warn("Could not cache verified OCR model", error);
  }
  return { bytes: verified, fromCache: false };
}

// Works in both the main thread and dedicated workers. Storage is optional.
export async function loadModel(
  id: ModelId,
  onProgress?: (progress: ModelLoadProgress) => void,
): Promise<Uint8Array> {
  if (!Object.hasOwn(models, id)) throw new Error("Unknown OCR model");
  const { file, bytes: assetTotal } = models[id];
  const { bytes } = await loadModelInternal(
    id,
    onProgress
      ? (loadedBytes, fromCache) => {
          const totalBytes = Math.max(assetTotal, loadedBytes, 1);
          onProgress({
            loadedBytes,
            totalBytes,
            percent: Math.min(100, Math.round((loadedBytes / totalBytes) * 100)),
            currentFile: file,
            fromCache,
          });
        }
      : undefined,
  );
  return bytes;
}

export async function loadOcrModels(
  onProgress?: (progress: ModelLoadProgress) => void,
): Promise<LoadedOcrModels> {
  const totalBytes = Math.max(totalModelBytes(), 1);
  let completedBytes = 0;
  let allFromCache = true;

  const loadWithAggregate = async (id: ModelId) => {
    const { file, bytes: assetTotal } = models[id];
    const result = await loadModelInternal(
      id,
      onProgress
        ? (assetLoaded, fromCache) => {
            const loadedBytes = Math.min(totalBytes, completedBytes + assetLoaded);
            onProgress({
              loadedBytes,
              totalBytes,
              percent: Math.min(100, Math.round((loadedBytes / totalBytes) * 100)),
              currentFile: file,
              fromCache,
            });
          }
        : undefined,
    );
    completedBytes += assetTotal;
    if (!result.fromCache) allFromCache = false;
    return result.bytes;
  };

  const det = await loadWithAggregate("det");
  const rec = await loadWithAggregate("rec");
  const dictBytes = await loadWithAggregate("dict");
  const dict = new TextDecoder("utf-8").decode(dictBytes);

  return { det, rec, dict, fromCache: allFromCache };
}

export async function getModelCacheStatus(): Promise<ModelCacheStatus> {
  const totalCount = MODEL_IDS.length;
  const totalBytes = totalModelBytes();
  if (!globalThis.caches) {
    return { supported: false, cached: false, cachedCount: 0, totalCount, totalBytes };
  }
  try {
    const cache = await globalThis.caches.open(OCR_MODEL_CACHE_NAME);
    const hits = await Promise.all(MODEL_IDS.map((id) => cache.match(modelUrl(id))));
    const cachedCount = hits.filter(Boolean).length;
    return {
      supported: true,
      cached: cachedCount === totalCount,
      cachedCount,
      totalCount,
      totalBytes,
    };
  } catch {
    return { supported: false, cached: false, cachedCount: 0, totalCount, totalBytes };
  }
}

export async function clearModelCache(): Promise<boolean> {
  if (!globalThis.caches) return false;
  try {
    return await globalThis.caches.delete(OCR_MODEL_CACHE_NAME);
  } catch {
    return false;
  }
}
