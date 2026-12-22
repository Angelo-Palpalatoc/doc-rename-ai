import type { TextBlock } from "./types";
import { loadRuntime } from "./runtime";
import { loadOcrModels, type ModelLoadProgress } from "../model-loader";
import { decodeCtc, detectBoxes, detectorSize, normalize, type Box } from "./ppocr";

export type Provider = "webgpu" | "wasm";
export type Progress =
  | { stage: "models"; progress: ModelLoadProgress }
  | { stage: "engine"; provider: Provider; fallback: boolean }
  | { stage: "recognition"; completed: number; total: number }
  | { stage: "page"; page: number; total: number };
type Report = (event: Progress) => void;

async function initialize(provider: Provider, report: Report) {
  const ort = await loadRuntime();
  const models = await loadOcrModels(progress => report({ stage: "models", progress }));
  const dict = models.dict.split(/\r?\n/).filter(Boolean);
  async function create(executionProviders: Provider[]) {
    const det = await ort.InferenceSession.create(models.det, { executionProviders });
    try {
      const rec = await ort.InferenceSession.create(models.rec, { executionProviders });
      return { ort, det, rec, dict, provider: executionProviders[0] };
    } catch (error) {
      await det.release();
      throw error;
    }
  }
  if (provider === "webgpu") {
    try {
      return await create(["webgpu", "wasm"]);
    } catch (cause) {
      report({ stage: "engine", provider: "wasm", fallback: true });
      try {
        return await create(["wasm"]);
      } catch (error) {
        throw new AggregateError([cause, error], "WebGPU and WASM failed to initialize. Reload and retry.");
      }
    }
  }
  return create(["wasm"]);
}

type Engine = Awaited<ReturnType<typeof initialize>>;
let engine: Engine | undefined;

async function infer(engine: Engine, bitmap: ImageBitmap, box?: Box) {
  const { ort, det, rec } = engine;
  const session = box ? rec : det;
  const { x, y, width, height } = box ?? { x: 0, y: 0, width: bitmap.width, height: bitmap.height };
  const [w, h] = box ? [Math.min(2048, Math.ceil(48 * width / height)), 48] : detectorSize(width, height);
  const stride = box ? Math.max(320, w) : w;
  const canvas = new OffscreenCanvas(w, h);
  try {
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("Canvas unavailable. Try a browser with OffscreenCanvas support.");
    context.fillStyle = "white";
    context.fillRect(0, 0, w, h);
    context.drawImage(bitmap, x, y, width, height, 0, 0, w, h);
    const values = normalize(context.getImageData(0, 0, w, h), !box, stride);
    const input = new ort.Tensor("float32", values, [1, 3, h, stride]);
    try {
      const outputs = await session.run({ [session.inputNames[0]]: input });
      try {
        const output = outputs[session.outputNames[0]];
        return { data: output.data.slice(), dims: output.dims };
      } finally {
        Object.values(outputs).forEach(tensor => tensor.dispose());
      }
    } finally {
      input.dispose();
    }
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function read(engine: Engine, bitmap: ImageBitmap, report: Report) {
  const { data, dims } = await infer(engine, bitmap);
  const [height, width] = dims.slice(-2);
  const boxes = detectBoxes(data, width, height);
  const sx = bitmap.width / width, sy = bitmap.height / height;
  const blocks: TextBlock[] = [];
  for (const [index, box] of boxes.entries()) {
    const result = await infer(engine, bitmap, {
      x: box.x * sx, y: box.y * sy, width: box.width * sx, height: box.height * sy,
    });
    const text = decodeCtc(result.data, result.dims.at(-1)!, engine.dict);
    if (text) blocks.push({
      page: 1, text, x: box.x / width, y: box.y / height,
      width: box.width / width, height: box.height / height,
    });
    report({ stage: "recognition", completed: index + 1, total: boxes.length });
  }
  return { text: blocks.map(block => block.text).join("\n"), blocks };
}

// The worker serializes requests so a failed GPU session can be replaced safely.
export async function recognize(bitmap: ImageBitmap, report: Report) {
  const preferred = "gpu" in navigator && navigator.gpu ? "webgpu" : "wasm";
  engine ??= await initialize(preferred, report);
  report({ stage: "engine", provider: engine.provider, fallback: engine.provider !== preferred });
  try {
    return await read(engine, bitmap, report);
  } catch (error) {
    if (engine.provider !== "webgpu") throw error;
    const failed = engine;
    engine = undefined;
    report({ stage: "engine", provider: "wasm", fallback: true });
    await Promise.all([failed.det.release(), failed.rec.release()]);
    engine = await initialize("wasm", report);
    return read(engine, bitmap, report);
  }
}
