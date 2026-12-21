# Deploying DocRename AI (100% Vercel — Zero Backend Compute)

DocRename AI runs OCR, PDF parsing, corporate naming rules, `.xlsx`/`.csv` matching, and ZIP/folder export **100% in the user's browser** using **PDF.js + PP-OCRv4 Mobile ONNX (`onnxruntime-web` WebGPU → multi-threaded WASM SIMD)**.

No Render backend or Python server is required.

---

## Deploy to Vercel (Free Hobby Tier)

1. Go to https://vercel.com/new and import your `doc-rename-ai` GitHub repository.
2. Set **Root Directory** to `frontend`.
3. `frontend/vercel.json` automatically runs `npm run fetch:models && npm run build`, downloading and SHA-256 verifying the ~12.4 MB English PP-OCRv4 Mobile ONNX weights into same-origin `/models/*` on Vercel's Edge CDN.
4. *(Optional)* Add server-only environment variables if you want the text-only Stage 2 LLM fallback enabled when deterministic rules return `needs_review`:
   - `LLM_PROVIDER` = `gemini` (or `openai`)
   - `GEMINI_API_KEY` = `<your-key>` *(or `OPENAI_API_KEY`)*
5. Click **Deploy**.

### Important Headers
`frontend/next.config.ts` sets `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` so browsers enable `SharedArrayBuffer` for multi-threaded WASM SIMD fallback when WebGPU is unavailable.
