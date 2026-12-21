import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import models from "../src/lib/models.json" with { type: "json" };

const HF_REV = "5e7ff7a3692252dd21f42d8c7fd07b9905a1b114";
const MS_TAG = "v3.10.0";
const PADDLE_REF = "release/2.7";

export const MODEL_SOURCES = {
  det: [
    `https://huggingface.co/SWHL/RapidOCR/resolve/${HF_REV}/PP-OCRv4/ch_PP-OCRv4_det_infer.onnx`,
    `https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/${MS_TAG}/onnx/PP-OCRv4/det/ch_PP-OCRv4_det_mobile.onnx`,
  ],
  rec: [
    `https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/${MS_TAG}/onnx/PP-OCRv4/rec/en_PP-OCRv4_rec_mobile.onnx`,
  ],
  dict: [
    `https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/${PADDLE_REF}/ppocr/utils/en_dict.txt`,
  ],
};

const output = fileURLToPath(new URL("../public/models/", import.meta.url));

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function fetchModel({ file, sha256, bytes: expectedBytes, urls }, root = output) {
  const directory = join(root, sha256);
  const target = join(directory, file);
  try {
    const existing = await readFile(target);
    if (
      digest(existing) === sha256 &&
      (expectedBytes === undefined || existing.byteLength === expectedBytes)
    ) {
      return { skipped: true, target };
    }
    console.warn(`Replacing corrupt ${file}`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const candidateUrls = Array.isArray(urls) && urls.length > 0 ? urls : [];
  if (candidateUrls.length === 0) {
    throw new Error(`${file}: no download URL configured`);
  }

  let lastError;
  let downloaded;
  for (const url of candidateUrls) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`);
      const payload = new Uint8Array(await response.arrayBuffer());
      if (expectedBytes !== undefined && payload.byteLength !== expectedBytes) {
        throw new Error(`${file}: byte length mismatch (${payload.byteLength} !== ${expectedBytes})`);
      }
      if (digest(payload) !== sha256) {
        throw new Error(`${file}: SHA-256 mismatch`);
      }
      downloaded = payload;
      break;
    } catch (error) {
      lastError = error;
    }
  }

  if (!downloaded) {
    throw lastError ?? new Error(`${file}: download failed`);
  }

  await mkdir(directory, { recursive: true });
  const temp = join(directory, randomUUID());
  try {
    await writeFile(temp, downloaded, { flag: "wx" });
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
  return { skipped: false, target };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const [id, model] of Object.entries(models)) {
    const { skipped } = await fetchModel({ ...model, urls: MODEL_SOURCES[id] });
    console.log(`${skipped ? "Cached" : "Verified"} ${model.file} (${model.bytes} bytes)`);
  }
}
