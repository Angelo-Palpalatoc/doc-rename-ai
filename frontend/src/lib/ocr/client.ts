import type { Recognition } from "./types";
import type { Progress } from "./engine";
import type { Reply } from "./ocr.worker";

let worker: Worker | undefined;
let queue = Promise.resolve();

function run(bitmap: ImageBitmap, report?: (progress: Progress) => void) {
  return new Promise<Recognition>((resolve, reject) => {
    worker ??= new Worker(new URL("./ocr.worker.ts", import.meta.url), { type: "module" });
    const current = worker;
    function reset() {
      current.terminate();
      worker = undefined;
      reject(new Error("OCR worker stopped. Reload and retry."));
    }
    current.onmessageerror = current.onerror = reset;
    current.onmessage = ({ data }: MessageEvent<Reply>) => {
      if ("progress" in data) {
        report?.(data.progress);
        return;
      }
      current.onmessage = null;
      if ("error" in data) reject(new Error(data.error));
      else resolve(data);
    };
    current.postMessage(bitmap, [bitmap]);
  });
}

// One in-flight bitmap keeps model sessions reusable and progress scoped to the caller.
export function recognizeBitmap(bitmap: ImageBitmap, report?: (progress: Progress) => void) {
  const result = queue.then(() => run(bitmap, report));
  // Return failures to the caller while allowing the next job to start.
  queue = result.then(() => undefined, () => undefined);
  return result;
}
