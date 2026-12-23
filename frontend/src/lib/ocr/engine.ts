import type { Recognition, TextBlock } from "./types";
import { loadRuntime } from "./runtime";
import { loadOcrModels, type ModelLoadProgress } from "../model-loader";
import { decodeCtcWithConfidence, detectBoxes, detectorSize, normalize, type Box } from "./ppocr";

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

async function infer(engine: Engine, bitmap: ImageBitmap, region?: { box: Box; width: number; height: number }) {
  const { ort, det, rec } = engine;
  const box = region?.box;
  const session = box ? rec : det;
  const [w, h] = box
    ? [Math.min(2048, Math.ceil(48 * box.rotWidth / box.rotHeight)), 48]
    : detectorSize(bitmap.width, bitmap.height);
  const stride = box ? Math.max(320, w) : w;
  const canvas = new OffscreenCanvas(w, h);
  try {
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("Canvas unavailable. Try a browser with OffscreenCanvas support.");
    context.fillStyle = "white";
    context.fillRect(0, 0, w, h);
    if (region && box) {
      // Map the original bitmap into detector coordinates before undoing
      // skew. The two detector axes can have different alignment rounding.
      context.translate(w / 2, h / 2);
      context.scale(w / box.rotWidth, h / box.rotHeight);
      context.rotate(-box.angle);
      context.drawImage(bitmap, -box.cx, -box.cy, region.width, region.height);
    } else {
      context.drawImage(bitmap, 0, 0, w, h);
    }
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
  const blocks: TextBlock[] = [];
  for (const [index, box] of boxes.entries()) {
    const result = await infer(engine, bitmap, { box, width, height });
    const { text, confidence } = decodeCtcWithConfidence(result.data, result.dims.at(-1)!, engine.dict);
    if (text) blocks.push({
      page: 1, text, confidence, x: box.x / width, y: box.y / height,
      width: box.width / width, height: box.height / height,
    });
    report({ stage: "recognition", completed: index + 1, total: boxes.length });
  }
  return { text: blocks.map(block => block.text).join("\n"), blocks };
}

function yieldScore(text: string) {
  return text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
}

async function rotate(bitmap: ImageBitmap, turns: number) {
  const { width, height } = bitmap;
  const canvas = new OffscreenCanvas(turns % 2 ? height : width, turns % 2 ? width : height);
  try {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Cannot rotate image. Try a browser with OffscreenCanvas support.");
    context.translate(canvas.width / 2, canvas.height / 2);
    context.rotate(turns * Math.PI / 2);
    context.drawImage(bitmap, -width / 2, -height / 2);
    return canvas.transferToImageBitmap?.() ?? await createImageBitmap(canvas);
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export async function readOrientations(bitmap: ImageBitmap, scan: (image: ImageBitmap) => Promise<Recognition>) {
  let best = await scan(bitmap);
  if (/^(?:\s*\S){15}/u.test(best.text)) return best;
  // Some canvas adapters support pixel reads but cannot produce bitmaps.
  if (typeof OffscreenCanvas === "undefined") return best;
  if (!OffscreenCanvas.prototype.transferToImageBitmap && typeof createImageBitmap !== "function") return best;
  let winningTurns = 0;
  let score = yieldScore(best.text);
  for (const turns of [1, 2, 3]) {
    const rotated = await rotate(bitmap, turns);
    try {
      const candidate = await scan(rotated);
      const next = yieldScore(candidate.text);
      if (next > score) {
        best = candidate;
        winningTurns = turns;
        score = next;
      }
    } finally {
      rotated.close();
    }
  }
  // Undo each clockwise quarter turn in normalized display coordinates.
  if (winningTurns) {
    best.blocks = best.blocks.map(block => {
      let { x, y, width, height } = block;
      for (let i = 0; i < winningTurns; i++) {
        [x, y, width, height] = [y, Math.max(0, 1 - x - width), height, width];
      }
      return { ...block, x, y, width, height };
    });
  }
  return best;
}

// The worker serializes requests so a failed GPU session can be replaced safely.
export async function recognize(bitmap: ImageBitmap, report: Report) {
  const preferred = "gpu" in navigator && navigator.gpu ? "webgpu" : "wasm";
  engine ??= await initialize(preferred, report);
  report({ stage: "engine", provider: engine.provider, fallback: engine.provider !== preferred });
  const active = engine;
  try {
    return await readOrientations(bitmap, image => read(active, image, report));
  } catch (error) {
    if (active.provider !== "webgpu") throw error;
    engine = undefined;
    report({ stage: "engine", provider: "wasm", fallback: true });
    await Promise.all([active.det.release(), active.rec.release()]);
    const cpu = await initialize("wasm", report);
    engine = cpu;
    return readOrientations(bitmap, image => read(cpu, image, report));
  }
}
