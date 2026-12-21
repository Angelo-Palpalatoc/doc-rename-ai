export type LlmProvider = "none" | "gemini" | "openai";

export interface LlmServerConfig {
  provider: LlmProvider;
  configured: boolean;
  geminiApiKey: string;
  geminiModel: string;
  openaiApiKey: string;
  openaiModel: string;
}

export function getLlmServerConfig(env: NodeJS.ProcessEnv = process.env): LlmServerConfig {
  const raw = (env.LLM_PROVIDER || "none").trim().toLowerCase();
  const provider: LlmProvider =
    raw === "gemini" || raw === "openai" ? raw : "none";
  const geminiApiKey = (env.GEMINI_API_KEY || "").trim();
  const openaiApiKey = (env.OPENAI_API_KEY || "").trim();

  const configured =
    (provider === "gemini" && Boolean(geminiApiKey)) ||
    (provider === "openai" && Boolean(openaiApiKey));

  return {
    provider: configured ? provider : "none",
    configured,
    geminiApiKey,
    geminiModel: (env.GEMINI_MODEL || "gemini-2.0-flash").trim(),
    openaiApiKey,
    openaiModel: (env.OPENAI_MODEL || "gpt-4o-mini").trim(),
  };
}

export interface LlmExtractionResult {
  company_name: string | null;
  confidence: number;
  evidence_quote: string | null;
  reasoning: string;
}

export function parseLlmExtractionPayload(rawText: string): LlmExtractionResult | null {
  let cleaned = rawText.trim();
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/```$/, "").trim();
  }
  const parsed: unknown = JSON.parse(cleaned);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;

  const companyName =
    obj.company_name === null || obj.company_name === undefined
      ? null
      : typeof obj.company_name === "string"
        ? obj.company_name.trim() || null
        : null;

  const confidence = Number(obj.confidence);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) return null;

  const evidenceQuote =
    typeof obj.evidence_quote === "string" ? obj.evidence_quote.trim() || null : null;
  const reasoning = typeof obj.reasoning === "string" ? obj.reasoning.trim().slice(0, 400) : "";

  return {
    company_name: companyName,
    confidence: Math.round(confidence * 100) / 100,
    evidence_quote: evidenceQuote,
    reasoning,
  };
}
