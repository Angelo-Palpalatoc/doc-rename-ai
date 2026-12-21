import { cp, mkdir, readFile } from "node:fs/promises";

// Immutable URLs must change with the JS glue and its matching binaries.
const { dependencies } = JSON.parse(await readFile("package.json", "utf8"));
async function publish(pkg, paths) {
  const dir = `public/ort/${pkg}-${dependencies[pkg]}`;
  await mkdir(dir, { recursive: true });
  for (const path of paths) {
    await cp(`node_modules/${pkg}/${path}`, `${dir}/${path}`, { recursive: true });
  }
}
await publish("pdfjs-dist", [
  "build/pdf.min.mjs", "build/pdf.worker.min.mjs", "wasm", "standard_fonts", "cmaps",
]);
await publish("onnxruntime-web", [
  "dist/ort.webgpu.min.mjs",
  "dist/ort-wasm-simd-threaded.jsep.mjs",
  "dist/ort-wasm-simd-threaded.jsep.wasm",
]);
