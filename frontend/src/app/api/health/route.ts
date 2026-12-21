import { NextResponse } from "next/server";
import { getLlmServerConfig } from "@/lib/server/llm-config";

export async function GET() {
  const cfg = getLlmServerConfig();
  return NextResponse.json(
    {
      status: "ok",
      ocr_engine: "Browser WebGPU / WASM (PDF.js + PP-OCRv4 ONNX)",
      llm_provider: cfg.provider,
      llm_configured: cfg.configured,
    },
    {
      headers: { "Cache-Control": "no-store" },
    },
  );
}
