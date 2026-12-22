import { mkdir, readFile, writeFile, rename, rm } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import manifest from "../eval/manifest.json" with { type: "json" };

const directory = fileURLToPath(new URL("../eval-samples/", import.meta.url));
const limit = 20 * 1024 * 1024;

export function validateManifest(rows) {
  const ids = new Set(), urls = new Set();
  if (!Array.isArray(rows) || !rows.length) throw new Error("Empty evaluation manifest");
  for (const { id, url, category, page, expected_name } of rows) {
    if (typeof id !== "string" || !/^[a-z0-9-]+$/.test(id) || ids.has(id) ||
        new URL(url).protocol !== "https:" || urls.has(url) ||
        !Number.isSafeInteger(page) || page < 1 ||
        !category?.trim() || !expected_name?.trim()) {
      throw new Error(`Invalid or duplicate evaluation case: ${id}`);
    }
    ids.add(id);
    urls.add(url);
  }
  return rows;
}

function validatePdf(bytes) {
  if (bytes.length > limit || !bytes.subarray(0, 1024).includes("%PDF-") ||
      !bytes.subarray(-4096).includes("%%EOF")) throw new Error("Invalid, oversized or incomplete PDF");
  return bytes;
}

export async function fetchSample(row, root = directory) {
  const [{ id, url }] = validateManifest([row]);
  const target = join(root, id + ".pdf");
  try {
    return validatePdf(await readFile(target));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > limit) throw new Error("PDF exceeds 20 MB");
    chunks.push(chunk);
  }
  const bytes = validatePdf(Buffer.concat(chunks));
  await mkdir(root, { recursive: true });
  const temp = join(root, randomUUID());
  try {
    await writeFile(temp, bytes, { flag: "wx" });
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
  return bytes;
}

export function fingerprint(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const row of validateManifest(manifest)) {
    try {
      console.log(row.id, fingerprint(await fetchSample(row)));
    } catch (error) {
      console.error(row.id, error.message, error.cause?.code ?? "");
      process.exitCode = 1;
    }
  }
}
