import type { Recognition } from "./types";
import { recognize, type Progress } from "./engine";

export type Reply = { progress: Progress } | Recognition | { error: string };

self.onmessage = async ({ data }: MessageEvent<ImageBitmap>) => {
  const send = (reply: Reply) => self.postMessage(reply);
  try {
    if (!(data instanceof ImageBitmap) || !data.width || !data.height) {
      throw new Error("Invalid OCR image. Choose another file.");
    }
    send(await recognize(data, progress => send({ progress })));
  } catch (error) {
    send({ error: error instanceof Error ? error.message : "OCR failed. Retry the document." });
  } finally {
    if (data instanceof ImageBitmap) data.close();
  }
};
