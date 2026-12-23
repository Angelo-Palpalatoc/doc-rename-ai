import { buildRenamedZip, type ExportItem, type ExportOptions } from "./export";
import { analyzeDocumentLocal } from "./local-pipeline";
import type { Progress, Provider } from "./ocr/engine";
import { safeStem } from "./rules";
import type {
  AnalyzeDocumentResponse,
  CompanyListResponse,
  HealthResponse,
} from "./types";
import { parseCompanyList } from "./xlsx-parser";

export interface LocalRuntimeTelemetry {
  provider: Provider;
  fallback: boolean;
}

export async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetch("/api/health", { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`Health check failed (${res.status})`);
  }
  return res.json();
}

export async function uploadCompanyList(
  file: File,
): Promise<CompanyListResponse> {
  if (!file.size) {
    throw new Error("Company list file is empty. Choose a valid .xlsx or .csv file.");
  }
  if (file.size > 20 * 1024 * 1024) {
    throw new Error("Company list exceeds 20 MB limit.");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const companies = await parseCompanyList(file.name, bytes);
  return {
    count: companies.length,
    companies,
    source_filename: file.name,
  };
}

interface LlmFallbackApiResponse {
  enabled: boolean;
  result: {
    company_name: string | null;
    confidence: number;
    evidence_quote: string | null;
    reasoning: string;
  } | null;
}

export async function analyzeDocument(
  file: File,
  companies: string[],
  useLlmFallback: boolean,
  onProgress?: (
    percent: number | null,
    label: string,
    telemetry?: LocalRuntimeTelemetry,
  ) => void,
  verified: readonly string[] = [],
): Promise<AnalyzeDocumentResponse> {
  let activeProvider: Provider | null = null;
  let activeFallback = false;

  onProgress?.(5, "Reading document locally…");

  const handleProgress = (event: Progress) => {
    if (!onProgress) return;
    if (event.stage === "models") {
      const p = event.progress;
      const pct = Math.max(5, Math.min(45, Math.round(5 + (p.percent / 100) * 40)));
      const label = p.fromCache
        ? "Loading cached OCR models…"
        : `Downloading OCR models (${p.percent}%)…`;
      onProgress(pct, label);
    } else if (event.stage === "engine") {
      activeProvider = event.provider;
      activeFallback = event.fallback;
      const engineName = event.provider === "webgpu" ? "WebGPU" : "CPU WASM";
      onProgress(
        50,
        `Running OCR on ${engineName}…`,
        { provider: event.provider, fallback: event.fallback },
      );
    } else if (event.stage === "page") {
      const pct = Math.max(15, Math.min(90, Math.round((event.page / Math.max(event.total, 1)) * 80)));
      const engineSuffix = activeProvider
        ? ` (${activeProvider === "webgpu" ? "WebGPU" : "CPU"})`
        : "";
      onProgress(pct, `Reading page ${event.page} of ${event.total}${engineSuffix}…`);
    } else if (event.stage === "recognition") {
      const pct = Math.max(
        55,
        Math.min(95, Math.round(55 + (event.completed / Math.max(event.total, 1)) * 40)),
      );
      const engineName = activeProvider === "webgpu" ? "WebGPU" : "CPU";
      onProgress(pct, `Recognizing text on ${engineName} (${event.completed}/${event.total})…`);
    }
  };

  const result = await analyzeDocumentLocal(file, [...companies, ...verified], handleProgress);

  // Optional text-only LLM fallback when deterministic rules abstain
  if (useLlmFallback && result.method === "needs_review" && result.ocr_excerpt) {
    try {
      onProgress?.(96, "Checking optional AI fallback (text only)…");
      const resp = await fetch("/api/llm-fallback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ocr_text: result.ocr_excerpt,
          companies: companies.slice(0, 200),
        }),
      });
      if (resp.ok) {
        const body = (await resp.json()) as LlmFallbackApiResponse;
        if (body.enabled && body.result) {
          result.llm_used = true;
          result.llm_reasoning = body.result.reasoning || null;
          if (body.result.company_name && body.result.confidence >= 0.55) {
            result.suggested_name = body.result.company_name.trim();
            result.evidence_grounding = [];
            result.evidence = body.result.evidence_quote || result.evidence;
            result.confidence = Math.round(body.result.confidence * 100) / 100;
            result.method = "llm_fallback";
            result.ambiguous = false;
            try {
              result.safe_filename = `${safeStem(result.suggested_name)}${result.extension}`;
            } catch {
              result.safe_filename = null;
            }
          }
        }
      }
    } catch {
      // Graceful degradation: keep deterministic local result if fallback fails.
    }
  }

  onProgress?.(
    100,
    "Complete",
    activeProvider ? { provider: activeProvider, fallback: activeFallback } : undefined,
  );
  return result;
}

export async function exportRenamedZip(
  items: ExportItem[],
  options?: ExportOptions,
): Promise<Blob> {
  return buildRenamedZip(items, options);
}
