import type { Recognition, TextBlock } from "./types";
import pkg from "../../../package.json";
import type { AnalyzeDocumentResponse } from "../types";

export const MAX_PDF_PAGES = 30;
export const PDF_RENDER_LONG_EDGE = 1200;
const root = `/ort/pdfjs-dist-${pkg.dependencies["pdfjs-dist"]}/`;

export interface Extraction extends Recognition {
  page_count: number;
  source: AnalyzeDocumentResponse["ocr_source"];
}

interface Viewport {
  width: number;
  height: number;
}

interface TextItem {
  str?: string;
  hasEOL?: boolean;
  transform?: number[];
  width?: number;
}

interface Page {
  getTextContent(): Promise<{ items: TextItem[] }>;
  getOperatorList(): Promise<{ fnArray: number[] }>;
  getViewport(options: { scale: number }): Viewport & { convertToViewportPoint(x: number, y: number): number[] };
  render(options: { canvas: HTMLCanvasElement; viewport: Viewport }): { promise: Promise<void> };
  cleanup(): void;
}

interface PdfModule {
  GlobalWorkerOptions: { workerSrc: string };
  OPS: Record<string, number>;
  getDocument(options: Record<string, unknown>): {
    promise: Promise<{ numPages: number; getPage(index: number): Promise<Page> }>;
    destroy(): Promise<void>;
  };
}

export function renderScale({ width, height }: Viewport) {
  return Math.min(2.5, Math.max(1.2, PDF_RENDER_LONG_EDGE / Math.max(width, height, 1)));
}

// PDF text starts at the baseline. Project the four corners through the
// viewport so crop offsets and page rotation agree with the rasterized page.
// Embedded glyphs have no recognition probability. Only scanned blocks carry confidence.
export function pdfBlock(item: TextItem, page: number, viewport: ReturnType<Page["getViewport"]>): TextBlock | undefined {
  const { str, transform: t, width } = item;
  if (!str?.trim() || !t || t.length < 6 || typeof width !== "number" || !Number.isFinite(width) || width <= 0) return;
  if (!t.slice(0, 6).every(Number.isFinite)) return;
  if (!Number.isFinite(viewport.width) || !Number.isFinite(viewport.height) || viewport.width <= 0 || viewport.height <= 0) return;
  const fontSize = Math.hypot(t[0], t[1]);
  if (!Number.isFinite(fontSize) || fontSize <= 0) return;
  const dx = t[0] / fontSize, dy = t[1] / fontSize;
  const corners = [[0, 0], [width, 0], [0, fontSize], [width, fontSize]].map(([u, v]) =>
    viewport.convertToViewportPoint(t[4] + u * dx - v * dy, t[5] + u * dy + v * dx));
  const xs = corners.map(([x]) => x / viewport.width);
  const ys = corners.map(([, y]) => y / viewport.height);
  const x = Math.max(0, Math.min(...xs)), y = Math.max(0, Math.min(...ys));
  const right = Math.min(1, Math.max(...xs)), bottom = Math.min(1, Math.max(...ys));
  if (right > x && bottom > y) return { page, text: str, x, y, width: right - x, height: bottom - y };
}

async function drawPage(page: Page, canvas: HTMLCanvasElement) {
  const viewport = page.getViewport({ scale: renderScale(page.getViewport({ scale: 1 })) });
  const { width, height } = viewport;
  if (!(width > 0 && height > 0 && width * height <= 16_777_216 && Math.max(width, height) <= 16384)) {
    throw new Error("PDF page too large or invalid. Resize it and retry.");
  }
  canvas.width = Math.ceil(width);
  canvas.height = Math.ceil(height);
  await page.render({ canvas, viewport }).promise;
}

async function render(page: Page) {
  const canvas = document.createElement("canvas");
  try {
    await drawPage(page, canvas);
    return await createImageBitmap(canvas);
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function openPdf(data: ArrayBuffer, pdf?: PdfModule) {
  if (!data.byteLength) throw new Error("Empty PDF. Choose a non-empty document.");
  const api: PdfModule = pdf ?? await import(/* webpackIgnore: true */ root + "build/pdf.min.mjs");
  api.GlobalWorkerOptions.workerSrc = root + "build/pdf.worker.min.mjs";
  const task = api.getDocument({
    data, isEvalSupported: false, wasmUrl: root + "wasm/",
    standardFontDataUrl: root + "standard_fonts/", cMapUrl: root + "cmaps/", cMapPacked: true,
  });
  return { api, task };
}

export async function renderPdfPreview(
  file: File, pageNumber: number, canvas: HTMLCanvasElement, signal: AbortSignal, pdf?: PdfModule,
) {
  const data = await file.arrayBuffer();
  signal.throwIfAborted();
  const { task } = await openPdf(data, pdf);
  let closing: Promise<void> | undefined;
  const close = () => { closing ??= task.destroy(); };
  try {
    signal.throwIfAborted();
    signal.addEventListener("abort", close);
    const doc = await task.promise;
    const page = await doc.getPage(pageNumber);
    try {
      signal.throwIfAborted();
      await drawPage(page, canvas);
    } finally {
      page.cleanup();
    }
  } finally {
    signal.removeEventListener("abort", close);
    close();
    await closing;
  }
}

export async function extractPdf(
  data: ArrayBuffer,
  recognize: (bitmap: ImageBitmap) => Promise<Recognition>,
  onPage?: (page: number, total: number) => void,
  pdf: PdfModule | undefined = undefined,
): Promise<Extraction> {
  const { api, task } = await openPdf(data, pdf);
  const imageOps = new Set(Object.entries(api.OPS)
    .filter(([name]) => /^paint.*Image/.test(name)).map(([, id]) => id));
  try {
    const doc = await task.promise;
    if (!doc.numPages) throw new Error("Empty PDF. Choose a document with pages.");
    const pages: string[] = [];
    const blocks: TextBlock[] = [];
    const total = Math.min(doc.numPages, MAX_PDF_PAGES);
    let scans = 0;
    for (let i = 1; i <= total; i++) {
      onPage?.(i, total);
      const page = await doc.getPage(i);
      try {
        const { items } = await page.getTextContent();
        const embedded = items.map(item => (item.str ?? "") + (item.hasEOL ? "\n" : "")).join("").trim();
        const hasImages = embedded.length >= 60 && embedded.length < 200 &&
          (await page.getOperatorList()).fnArray.some(op => imageOps.has(op));
        if (embedded.length < 60 || hasImages) {
          scans++;
          const bitmap = await render(page);
          try {
            const scan = await recognize(bitmap);
            if (scan.text.trim()) {
              pages.push(scan.text.trim());
              for (const block of scan.blocks) blocks.push({ ...block, page: i });
              continue;
            }
          } finally {
            bitmap.close();
          }
        }
        pages.push(embedded);
        const viewport = page.getViewport({ scale: 1 });
        for (const item of items) {
          const block = pdfBlock(item, i, viewport);
          if (block) blocks.push(block);
        }
      } finally {
        page.cleanup();
      }
    }
    return {
      text: pages.join("\f"), blocks, page_count: doc.numPages,
      source: scans === 0 ? "pdf_text" : scans === total ? "rapidocr" : "hybrid",
    };
  } catch (error) {
    if (error instanceof Error && error.name === "PasswordException") {
      throw new Error("Password-protected PDF. Unlock it and retry.", { cause: error });
    }
    if (error instanceof Error && ["InvalidPDFException", "UnknownErrorException", "FormatError"].includes(error.name)) {
      throw new Error("Corrupt or invalid PDF. Export a fresh copy and retry.", { cause: error });
    }
    throw error;
  } finally {
    await task.destroy();
  }
}
