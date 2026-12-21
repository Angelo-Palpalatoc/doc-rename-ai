# Spec: Client-Side WebGPU/WASM OCR & Deterministic Rename Engine

- **Status:** Approved (Gate 1 — `AIS-14`)
- **Project:** DocRename AI
- **Owner:** Engineering
- **Target Base Branch:** `main`

## 1. Objective

Migrate DocRename AI from a server-dependent FastAPI + RapidOCR architecture to a **100% client-side, privacy-first browser pipeline** using WebGPU/WASM OCR (`onnxruntime-web` / PP-OCR) and `pdf.js`, while preserving deterministic extraction accuracy, zero-backend Vercel deployment, and the existing minimal workspace UI.

### Parity Gate
`backend/` and `render.yaml` **MUST remain untouched** until **T5** passes full end-to-end browser parity against the Python evaluation suite (`backend/eval/dataset.json`) and sample documents.

## 2. Approved Founder Corrections (`AIS-14`)

The following four Founder requirements are mandatory across this migration:

1. **Deterministic `(1)/(2)` Collision Numbering:**
   - Filename collision resolution must use case-insensitive `stem (1).ext`, `stem (2).ext` suffixes, matching `backend/app/rules.py` (`allocate_filename`) verbatim.
2. **Cross-Origin Isolation (`COEP: require-corp`):**
   - Configure `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` headers in `frontend/next.config.ts` so `SharedArrayBuffer` and multi-threaded WASM/WebGPU execution work reliably in production.
3. **Minimal `page.tsx` UI Preservation:**
   - Preserve the existing clean, focused `frontend/src/app/page.tsx` layout, monochrome Swiss-utilitarian visual language, and review/approval flow. Avoid gratuitous redesigns or decorative chrome; surface only honest engine/model status and recovery controls.
4. **Optional File System Access API ("Save to folder") in T5:**
   - Alongside client-side ZIP export (`fflate`), T5 adds an optional progressive-enhancement **"Save to folder"** action using `window.showDirectoryPicker()` (gracefully hidden/disabled on unsupported browsers), writing unmodified original file bytes with the same `(1)/(2)` collision handling.

## 3. Architecture & Bundle Discipline

- **Deterministic Pipeline (`frontend/src/lib/rules.ts`, `matcher.ts`):**
  - Pure TypeScript, zero runtime dependencies, 1:1 behavioral parity with `backend/app/rules.py` and `backend/app/matcher.py`.
  - Page-isolated extraction (`\f` page breaks), corporate clause anchors (`CERTIFICATE OF INCORPORATION`, `SECRETARY'S CERTIFICATE`, `GENERAL INFORMATION SHEET`, `ARTICLES OF INCORPORATION`), bounded Optimal String Alignment (OSA) fuzzy matcher, cross-platform `safeStem`, and `(1)/(2)` `allocateFilename`.
- **Company List Parser (`frontend/src/lib/xlsx-parser.ts`):**
  - Pure TypeScript RFC-4180 `.csv` parser and lazy-loaded `fflate` `.xlsx` OOXML unzipper + lightweight XML reader.
  - **No `xlsx` (SheetJS)** and **no `zod`** in client bundles. `fflate` is dynamically imported (`await import("fflate")`) only when parsing `.xlsx` (and later exporting `.zip` in T5).
  - Enforces bounded decompression limits to guard against zip bombs.
- **Client-Side Document & OCR Pipeline (T2–T4):**
  - Embedded PDF text extraction via `pdfjs-dist` with automatic fallback to WebGPU/WASM OCR worker for scanned pages and images (`.png`, `.jpg`, `.jpeg`).
  - Content hashing (`SHA-256`) via Web Crypto API (`crypto.subtle.digest`) for duplicate detection.
  - Optional BYOK / local LLM fallback remains opt-in and never blocks deterministic mode.
- **Source-Preserving Export (T5):**
  - Client-side ZIP creation via lazy-loaded `fflate` preserving original file bytes verbatim.
  - Optional File System Access API "Save to folder" with `(1)/(2)` collision numbering.

## 4. Ticket Breakdown (T1–T5)

| Ticket | Scope | Key Deliverable |
| --- | --- | --- |
| **T1** (`AIS-15`) | Approved spec, Vitest + CI setup, TypeScript deterministic pipeline (`rules.ts`, `matcher.ts`), lazy `fflate` `.xlsx`/`.csv` parser, and Vitest golden parity suite against `backend/eval/dataset.json` | 100% parity on golden dataset + unit tests green in CI |
| **T2** | Cross-origin isolation headers (`COOP`/`COEP: require-corp`), `pdfjs-dist` embedded text extractor + page rasterizer, Web Crypto SHA-256 hashing | Local PDF text & canvas rasterization in browser |
| **T3** | Dedicated Web Worker for WebGPU/WASM OCR (`onnxruntime-web` + PP-OCR) with model caching and progress reporting | Non-blocking scanned PDF/image OCR in browser |
| **T4** | Client-side orchestrator integrating T1–T3, minimal `page.tsx` wiring preserving existing UI, honest model-loading/error states | Full client-side analysis flow in app |
| **T5** | Client-side `fflate` ZIP export + optional File System Access API "Save to folder" with `(1)/(2)` collisions, full browser parity verification, and `backend/` + `render.yaml` retirement | Zero-backend Vercel deployment |

## 5. Verification & Acceptance Criteria (T1)

- `docs/specs/client-side-webgpu-wasm-ocr.md` committed with all 4 Founder corrections.
- `frontend/package.json` includes `fflate` (dependency), `vitest` (devDependency), and `"test": "vitest run"`; neither `xlsx` nor `zod` is installed.
- `.github/workflows/ci.yml` runs `npm test` in the `frontend` job alongside `typecheck`, `lint`, and `build`.
- `frontend/src/lib/rules.ts`, `matcher.ts`, and `xlsx-parser.ts` pass TypeScript strict mode, ESLint, and Vitest unit + golden parity tests (7/7 cases from `backend/eval/dataset.json`).
- `backend/` and `render.yaml` remain completely unmodified.
