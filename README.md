# DocRename AI

**[Try Live Demo →](https://doc-rename-ai.vercel.app)**

**100% client-side, hardware-accelerated document OCR & intelligent auto-renaming workspace** built with **Next.js 15 (TypeScript) + PDF.js + ONNX Runtime Web (WebGPU / multi-core WASM SIMD)** on Vercel.

Every PDF, scan, camera photo, and Excel registry is processed **directly on the user's computer** — raw document bytes never leave the browser.

---

## Pipeline Architecture

1. **Web Crypto Content Hashing (`SHA-256`)** — Detects exact duplicate documents before running OCR or exporting.
2. **Hybrid On-Device Extraction (`PDF.js` + `PP-OCRv4 Mobile ONNX`)** — Extracts embedded PDF text instantly (~100–200 ms, zero neural inference) and runs local **PP-OCRv4** (`ch_PP-OCRv4_det_infer.onnx` + `en_PP-OCRv4_rec_mobile.onnx` + `en_dict.txt`, ~12.4 MB cached in Browser Cache API) inside a dedicated Web Worker using **WebGPU** with automatic **multi-threaded WASM SIMD** fallback (`COOP: same-origin` / `COEP: require-corp`).
3. **Deterministic Rules & Fuzzy Company-List Matching** — Applies page-isolated corporate clause rules and bounded Optimal String Alignment (OSA) fuzzy matching against an optional `.xlsx` / `.csv` registry parsed locally via lazy-loaded `fflate`.
4. **Optional Text-Only LLM Fallback (`/api/llm-fallback`)** — When deterministic rules abstain (`needs_review`) and an optional Vercel LLM key (`Gemini` or `OpenAI`) is configured, sends only a short text excerpt (never the document file) for structured JSON extraction.
5. **Source-Preserving Export** — Exports byte-identical copies locally via client-side `fflate` ZIP archives or direct **"Save to folder"** (File System Access API on Chromium desktop) with cross-platform filename sanitization and deterministic `(1)`, `(2)` collision numbering.

---

## Quick Start

```bash
cd frontend
npm install
npm run fetch:models
npm run dev
```

Open `http://localhost:3000`.

### Tests & Verification

```bash
cd frontend
npm test
npm run typecheck
npm run lint
npm run build
```

---

## Tech Stack

- **App & Hosting:** Next.js 15, React 19, TypeScript, Tailwind CSS, Vercel
- **On-Device Compute:** `onnxruntime-web` (WebGPU / multi-threaded WASM SIMD), PP-OCRv4 Mobile ONNX, `pdfjs-dist`, Web Workers, Browser Cache API, Web Crypto
- **Client Parsing & Export:** `fflate` (lazy-loaded `.xlsx` OOXML & `.zip`), File System Access API
- **Testing:** Vitest (58 unit + golden parity tests), ESLint, TypeScript strict mode
