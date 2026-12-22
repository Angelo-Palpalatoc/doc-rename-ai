import { it, vi } from "vitest";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { fetchSample, fingerprint, validateManifest } from "../scripts/fetch-eval.mjs";
import { fetchModel, MODEL_SOURCES } from "../scripts/fetch-models.mjs";
import models from "../src/lib/models.json";
import { recognize } from "../src/lib/ocr/engine";
import { extractPage, installCanvas } from "./extract.mjs";
import { score, summary } from "./score.mjs";
import manifest from "./manifest.json";

// Supply Node's WASM runtime and the same verified model files as the worker.
vi.mock("../src/lib/ocr/runtime", () => ({
  loadRuntime: async () => {
    const ort = await import("onnxruntime-web");
    ort.env.wasm.numThreads = 1;
    return ort;
  },
}));
vi.mock("../src/lib/model-loader", () => ({
  loadOcrModels: async () => {
    const files = {};
    for (const [key, model] of Object.entries(models)) {
      const { target } = await fetchModel({ ...model, urls: MODEL_SOURCES[key] });
      files[key] = await readFile(target, key === "dict" ? "utf8" : null);
    }
    return files;
  },
}));

it("evaluates public filings without a company list", async () => {
  installCanvas(vi);
  const rows = [];
  for (const row of validateManifest(manifest)) {
    const result = { id: row.id, category: row.category, page: row.page };
    try {
      const bytes = await fetchSample(row);
      result.sha256 = fingerprint(bytes);
      const extraction = await extractPage(bytes, row.page, bitmap => recognize(bitmap, () => {}));
      result.source = extraction.source;
      result.blocks = extraction.blocks.length;
      result.outcome = score(extraction, row.expected_name);
    } catch (error) {
      result.outcome = "error";
      result.error = [error.message, error.cause?.code].filter(Boolean).join(" ");
    }
    rows.push(result);
    console.log(row.id, result.outcome, result.error ?? result.source);
  }
  for (const category of new Set(rows.map(row => row.category))) {
    console.log(category, summary(rows.filter(row => row.category === category)));
  }
  console.log("Overall accuracy", summary(rows));
  await mkdir("eval-samples", { recursive: true });
  await writeFile("eval-samples/results.json", JSON.stringify(rows, null, 2) + "\n");
  if (rows.some(row => row.outcome === "error")) {
    throw new Error("Incomplete evaluation. Check eval-samples/results.json and retry.");
  }
});
