import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { fetchModel } from "./fetch-models.mjs";

it("verifies SHA-256 + byte length, falls back across mirrors, and skips existing verified files", async () => {
  const model = {
    file: "test.onnx",
    sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    bytes: 3,
    urls: ["https://primary.invalid/test.onnx", "https://mirror.invalid/test.onnx"],
  };
  const root = await mkdtemp(".models-test-");
  const target = join(root, model.sha256, model.file);
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(new Response("bad"))
      .mockResolvedValueOnce(new Response("wrong"))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response("abc")),
  );
  try {
    await expect(fetchModel(model, root)).rejects.toThrow("byte length mismatch");
    await expect(readFile(target)).rejects.toMatchObject({ code: "ENOENT" });

    const first = await fetchModel(model, root);
    expect(first.skipped).toBe(false);
    expect(await readFile(target, "utf8")).toBe("abc");

    const second = await fetchModel(model, root);
    expect(second.skipped).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(4);
  } finally {
    vi.unstubAllGlobals();
    await rm(root, { recursive: true, force: true });
  }
});
