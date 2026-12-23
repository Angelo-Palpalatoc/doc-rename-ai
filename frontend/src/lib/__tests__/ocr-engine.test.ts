import { afterEach, expect, it, vi } from "vitest";
import { recognize } from "../ocr/engine";
import { loadRuntime } from "../ocr/runtime";
import { loadOcrModels } from "../model-loader";

vi.mock("../ocr/runtime", () => ({ loadRuntime: vi.fn() }));
vi.mock("../model-loader", () => ({ loadOcrModels: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

it("releases partial GPU sessions, retries on WASM and reuses the model pair", async () => {
  const report = vi.fn();
  const release = vi.fn();
  const dispose = vi.fn();
  const run = vi.fn(async () => ({
    output: { data: new Float32Array(1024), dims: [1, 1, 32, 32], dispose },
  }));
  const session = { run, release, inputNames: ["input"], outputNames: ["output"] };
  const create = vi.fn().mockResolvedValueOnce(session)
    .mockRejectedValueOnce(new Error("GPU unavailable")).mockResolvedValue(session);
  vi.mocked(loadRuntime).mockResolvedValue({
    env: { wasm: { wasmPaths: "", numThreads: 1, proxy: false } },
    Tensor: class {
      data = new Float32Array();
      dims = [];
      dispose = dispose;
    },
    InferenceSession: { create },
  });
  vi.mocked(loadOcrModels).mockResolvedValue({
    det: new Uint8Array([1]), rec: new Uint8Array([2]), dict: "a\nb", fromCache: true,
  });
  vi.stubGlobal("navigator", { gpu: {} });
  const rotate = vi.fn(), scale = vi.fn(), translate = vi.fn(), drawImage = vi.fn();
  vi.stubGlobal("OffscreenCanvas", class {
    getContext() {
      return {
        fillRect: vi.fn(), drawImage, rotate, scale, translate,
        getImageData: () => ({ width: 32, height: 32, data: new Uint8ClampedArray(4096) }),
      };
    }
  });
  const bitmap = { width: 32, height: 32 } as ImageBitmap;
  expect(await recognize(bitmap, report)).toEqual({ text: "", blocks: [] });
  expect(await recognize(bitmap, report)).toEqual({ text: "", blocks: [] });
  expect(loadOcrModels).toHaveBeenCalledOnce();
  expect(create).toHaveBeenCalledTimes(4);
  expect(create.mock.calls[0][1].executionProviders).toEqual(["webgpu", "wasm"]);
  expect(create.mock.calls[2][1].executionProviders).toEqual(["wasm"]);
  expect(report).toHaveBeenCalledWith({ stage: "engine", provider: "wasm", fallback: true });
  expect(release).toHaveBeenCalledOnce();
  expect(run).toHaveBeenCalledTimes(2);
  expect(dispose).toHaveBeenCalledTimes(4);

  const map = new Float32Array(32 * 16);
  for (let y = 0; y < 4; y++) map.fill(1, y * 32, y * 32 + 4);
  run.mockResolvedValueOnce({ output: { data: map, dims: [1, 1, 16, 32], dispose } })
    .mockResolvedValueOnce({ output: { data: Float32Array.of(0, 1, 0), dims: [1, 1, 3], dispose } });
  expect(await recognize(bitmap, report)).toEqual({
    text: "a", blocks: [{ page: 1, text: "a", confidence: 1, x: 0, y: 0, width: 6 / 32, height: 5 / 16 }],
  });
  expect(translate).toHaveBeenCalledWith(32, 24);
  expect(scale).toHaveBeenCalledWith(8, 8);
  expect(drawImage).toHaveBeenLastCalledWith(bitmap, -2, -2, 32, 16);

  map.fill(0);
  for (let x = 0; x < 32; x++) {
    for (let y = 2; y < 6; y++) map[(y + Math.floor(x / 4)) * 32 + x] = 1;
  }
  run.mockResolvedValueOnce({ output: { data: map, dims: [1, 1, 16, 32], dispose } })
    .mockResolvedValueOnce({ output: { data: Float32Array.of(0, 1, 0), dims: [1, 1, 3], dispose } });
  await recognize(bitmap, report);
  expect(rotate.mock.lastCall?.[0]).toBeCloseTo(-Math.atan(0.25), 2);
});
