import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import models from "../src/lib/models.json" with { type: "json" };

const revision = "5e7ff7a3692252dd21f42d8c7fd07b9905a1b114";
const source = `https://huggingface.co/SWHL/RapidOCR/resolve/${revision}/PP-OCRv4`;
const output = fileURLToPath(new URL("../public/models/", import.meta.url));

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function fetchModel({ file, sha256 }, root = output) {
  const directory = join(root, sha256);
  const target = join(directory, file);
  try {
    if (digest(await readFile(target)) === sha256) return;
    console.warn(`Replacing corrupt ${file}`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const response = await fetch(`${source}/${file}`, {
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (digest(bytes) !== sha256) throw new Error(`${file}: SHA-256 mismatch`);

  await mkdir(directory, { recursive: true });
  const temp = join(directory, randomUUID());
  try {
    await writeFile(temp, bytes, { flag: "wx" });
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const model of Object.values(models)) {
    await fetchModel(model);
    console.log(`Verified ${model.file}`);
  }
}
