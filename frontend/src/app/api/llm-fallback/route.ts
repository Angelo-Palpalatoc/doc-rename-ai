import { NextResponse } from "next/server";
import { getLlmServerConfig, type LlmServerConfig } from "@/lib/server/llm-config";

const MAX_BODY_BYTES = 32 * 1024;
const MAX_TEXT_CHARS = 6_000;
const MAX_COMPANIES = 200;

const SYSTEM_PROMPT = `You extract the official legal company name of the PRIMARY document holder from corporate documents (certificates of incorporation, articles, general information sheets, secretary's certificates, registrations, or invoices).

Rules:
1. Return ONLY valid JSON matching the schema:
   {"company_name": string | null, "confidence": number (0.0-1.0), "evidence_quote": string | null, "reasoning": string}
2. Prefer an exact entry from the provided company registry if the document clearly belongs to it.
3. Ignore banks, notaries, witnesses, and government agencies (e.g. SEC, BIR, DTI) unless they are the actual subject company.
4. If the document is ambiguous or does not clearly identify a single primary company, set company_name to null and confidence <= 0.3.`;

export interface LlmExtractionResult {
  company_name: string | null;
  confidence: number;
  evidence_quote: string | null;
  reasoning: string;
}

function buildUserPrompt(ocrText: string, companies: string[]): string {
  const trimmed = ocrText.slice(0, MAX_TEXT_CHARS);
  const registryBlock =
    companies.length > 0
      ? `\nKnown company registry (prefer exact spelling if matched):\n${companies
          .slice(0, 100)
          .map((name) => `- ${name}`)
          .join("\n")}\n`
      : "";
  return `${registryBlock}\nDocument OCR text:\n---\n${trimmed}\n---`;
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

async function callGemini(prompt: string, cfg: LlmServerConfig): Promise<LlmExtractionResult | null> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.geminiModel)}:generateContent`;
  const resp = await fetch(`${url}?key=${encodeURIComponent(cfg.geminiApiKey)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({
      system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.0,
        responseMimeType: "application/json",
      },
    }),
  });
  if (!resp.ok) throw new Error(`Gemini HTTP ${resp.status}`);
  const body = (await resp.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  };
  const text = body.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) return null;
  return parseLlmExtractionPayload(text);
}

async function callOpenAI(prompt: string, cfg: LlmServerConfig): Promise<LlmExtractionResult | null> {
  const resp = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.openaiApiKey}`,
    },
    signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({
      model: cfg.openaiModel,
      temperature: 0.0,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: prompt },
      ],
    }),
  });
  if (!resp.ok) throw new Error(`OpenAI HTTP ${resp.status}`);
  const body = (await resp.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const text = body.choices?.[0]?.message?.content;
  if (!text) return null;
  return parseLlmExtractionPayload(text);
}

export async function GET() {
  const cfg = getLlmServerConfig();
  return NextResponse.json(
    { enabled: cfg.configured, provider: cfg.provider },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request) {
  const contentType = request.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return NextResponse.json(
      { detail: "Only application/json text payloads are accepted. Raw files stay on-device." },
      { status: 415 },
    );
  }

  const rawBody = await request.text();
  if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
    return NextResponse.json(
      { detail: "Payload exceeds 32 KB text limit." },
      { status: 413 },
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ detail: "Invalid JSON payload." }, { status: 400 });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ detail: "JSON body must be an object." }, { status: 400 });
  }

  const { ocr_text: rawText, companies: rawCompanies } = body as {
    ocr_text?: unknown;
    companies?: unknown;
  };
  if (typeof rawText !== "string" || !rawText.trim()) {
    return NextResponse.json({ detail: "ocr_text must be a non-empty string." }, { status: 400 });
  }

  const companies: string[] = [];
  if (rawCompanies !== undefined) {
    if (!Array.isArray(rawCompanies) || !rawCompanies.every((c) => typeof c === "string")) {
      return NextResponse.json({ detail: "companies must be an array of strings." }, { status: 400 });
    }
    companies.push(...rawCompanies.slice(0, MAX_COMPANIES).map((c) => c.trim()).filter(Boolean));
  }

  const cfg = getLlmServerConfig();
  if (!cfg.configured) {
    return NextResponse.json(
      { enabled: false, result: null },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const prompt = buildUserPrompt(rawText, companies);
    const result =
      cfg.provider === "gemini"
        ? await callGemini(prompt, cfg)
        : await callOpenAI(prompt, cfg);
    return NextResponse.json(
      { enabled: true, result },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    // Never log ocr_text or company names (may contain document PII).
    console.warn("LLM fallback error:", cfg.provider, err instanceof Error ? err.message : "unknown");
    return NextResponse.json(
      { enabled: true, result: null },
      { headers: { "Cache-Control": "no-store" } },
    );
  }
}
