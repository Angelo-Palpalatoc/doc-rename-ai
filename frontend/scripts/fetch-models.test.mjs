import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { fetchModel } from "./fetch-models.mjs";

it("only publishes verified files and skips existing verified models", async () => {
  const model = {
    file: "test.onnx",
    sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  };
  const root = await mkdtemp(".models-test-");
  const target = join(root, model.sha256, model.file);
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(new Response("bad"))
    .mockResolvedValueOnce(new Response("abc")));
  try {
    await expect(fetchModel(model, root)).rejects.toThrow("SHA-256 mismatch");
    await expect(readFile(target)).rejects.toMatchObject({ code: "ENOENT" });
    await fetchModel(model, root);
    expect(await readFile(target, "utf8")).toBe("abc");
    await fetchModel(model, root);
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
    await rm(root, { recursive: true, force: true });
  }
});
