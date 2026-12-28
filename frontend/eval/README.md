# Public filing evaluation

From `frontend/` on Node 22.13+ or 24, run `npm run eval`. Use `npm run fetch:eval` to prefetch just the PDFs. Scans also need the verified PP-OCRv4 files, fetched on first use or with `npm run fetch:models`. Once cached, reruns work offline.

Each manifest URL identifies a public corporate filing. The one-based page selects the labeled document within the PDF. For example, the [original incorporation certificate](https://creit.com.ph/assets/Pdf/Certificate-of-Incorporation.pdf) uses the legal name printed at issuance. The [MREIT secretary’s certificate](https://mreit.com.ph/assets/genericpage/files/frame-2/MREIT_BL-Amended-2Nov2021.pdf#page=23) is on page 23 of a bylaws packet. These cases measure page-level extraction. They do not measure whole-packet disambiguation.

The runner uses [PDF.js’s Node build](https://github.com/mozilla/pdf.js/blob/master/examples/node/pdf2png/pdf2png.mjs), the app’s PDF fallback logic, WASM OCR and the deterministic matcher with an empty registry. A correct prediction must be unambiguous and equal the label after the matcher's case, punctuation and whitespace normalization. Missing, wrong and ambiguous names count as misses. The 95% goal applies to future iterations. With ten cases, each miss costs ten percentage points.

The console reports per-category and overall accuracy. Download or extraction failures mark the run incomplete and exit nonzero. Inspect `eval-samples/results.json` for case IDs, file hashes, extraction sources, block counts and outcomes. Compare hashes between runs because publishers may replace files. Remove a stale or damaged cached PDF and rerun to refresh it. Keep downloaded filings, results and extracted text out of Git. When adding a case, use a unique ID, stable HTTPS URL and manually verified company label and page.

## Recorded baseline

The 10-case public filing evaluation returned **9 correct company names out of 10** with the manifest, default parser, no company registry and no LLM fallback.

| Extraction path | Correct | Cases |
| --- | ---: | ---: |
| Embedded PDF text | 5 | 5 |
| OCR of rasterized pages | 4 | 5 |
| Overall | 9 | 10 |

The 2014 ATI filing produced an incorrect suggestion. This is a targeted fixture evaluation for company names on selected pages. It does not measure date extraction, complete filenames, throughput or accuracy across arbitrary scans. Run the command above and inspect the recorded file hashes to reproduce the comparison.
