import { createCanvas, Canvas } from "@napi-rs/canvas";
import * as pdf from "pdfjs-dist/legacy/build/pdf.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractPdf } from "../src/lib/ocr/pdf-extract";

const root = dirname(fileURLToPath(import.meta.resolve("pdfjs-dist/package.json")));
const assetDirectory = name => join(root, name).replaceAll("\\", "/") + "/";

// Only expose the labeled filing page, even when its host PDF is a whole report.
export async function extractPage(bytes, page, recognize) {
  const adapter = {
    GlobalWorkerOptions: {}, // Keep the Node build's own worker path.
    OPS: pdf.OPS,
    getDocument(options) {
      const task = pdf.getDocument({
        ...options,
        wasmUrl: assetDirectory("wasm"),
        standardFontDataUrl: assetDirectory("standard_fonts"),
        cMapUrl: assetDirectory("cmaps"),
      });
      return {
        promise: task.promise.then(doc => ({ numPages: 1, getPage: () => doc.getPage(page) })),
        destroy: () => task.destroy(),
      };
    },
  };
  const extraction = await extractPdf(Uint8Array.from(bytes).buffer, recognize, undefined, adapter);
  return extraction;
}

export function installCanvas(vi) {
  vi.stubGlobal("OffscreenCanvas", Canvas);
  vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
  vi.stubGlobal("createImageBitmap", canvas => {
    const copy = createCanvas(canvas.width, canvas.height);
    copy.getContext("2d").drawImage(canvas, 0, 0);
    copy.close = () => { copy.width = copy.height = 1; };
    return copy;
  });
}
