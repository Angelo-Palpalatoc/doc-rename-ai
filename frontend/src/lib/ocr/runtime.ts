import { dependencies } from "../../../package.json";
import type { Provider } from "./engine";

interface Tensor {
  data: Float32Array;
  dims: number[];
  dispose(): void;
}
interface Session {
  inputNames: string[];
  outputNames: string[];
  run(feeds: Record<string, Tensor>): Promise<Record<string, Tensor>>;
  release(): Promise<void>;
}
interface Runtime {
  env: { wasm: { wasmPaths: string; numThreads: number; proxy: boolean } };
  Tensor: new (type: "float32", values: Float32Array, shape: number[]) => Tensor;
  InferenceSession: {
    create(bytes: Uint8Array, options: { executionProviders: Provider[] }): Promise<Session>;
  };
}

const root = `/ort/onnxruntime-web-${dependencies["onnxruntime-web"]}/dist/`;

export async function loadRuntime() {
  const ort: Runtime = await import(/* webpackIgnore: true */ root + "ort.webgpu.min.mjs");
  ort.env.wasm.wasmPaths = new URL(root, self.location.origin).href;
  ort.env.wasm.proxy = false;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
  return ort;
}
