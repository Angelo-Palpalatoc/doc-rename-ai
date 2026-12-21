import models from "./models.json";

export type ModelId = keyof typeof models;

async function verifiedBytes(response: Response, file: string, expected: string) {
  if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`);
  const buffer = await response.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  const actual = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  if (actual !== expected) throw new Error(`${file}: SHA-256 mismatch`);
  return new Uint8Array(buffer);
}

// Works in both the main thread and dedicated workers. Storage is optional.
export async function loadModel(id: ModelId): Promise<Uint8Array> {
  if (!Object.hasOwn(models, id)) throw new Error("Unknown OCR model");
  if (!globalThis.crypto?.subtle) {
    throw new Error("Model verification requires Web Crypto. Use HTTPS or localhost.");
  }
  const { file, sha256 } = models[id];
  const url = `/models/${sha256}/${file}`;
  let cache: Cache | undefined;
  try {
    cache = await globalThis.caches?.open("docrename-ppocr-v4");
    const hit = await cache?.match(url);
    if (hit && cache) {
      try {
        return await verifiedBytes(hit, file, sha256);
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
  const bytes = await verifiedBytes(response, file, sha256);
  try {
    await cache?.put(url, new Response(bytes));
  } catch (error) {
    console.warn("Could not cache verified OCR model", error);
  }
  return bytes;
}
