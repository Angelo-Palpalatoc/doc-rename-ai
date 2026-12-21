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
