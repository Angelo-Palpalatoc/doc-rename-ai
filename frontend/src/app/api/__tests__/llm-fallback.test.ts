import { afterEach, expect, it, vi } from "vitest";
import { GET as healthGet } from "../health/route";
import { GET as fallbackGet, POST as fallbackPost } from "../llm-fallback/route";
import { parseLlmExtractionPayload } from "@/lib/server/llm-config";

const origEnv = { ...process.env };

afterEach(() => {
  process.env = { ...origEnv };
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("reports browser OCR engine and disabled LLM when env is unset", async () => {
  delete process.env.LLM_PROVIDER;
  delete process.env.GEMINI_API_KEY;
  delete process.env.OPENAI_API_KEY;

  const hRes = await healthGet();
  expect(hRes.status).toBe(200);
  expect(await hRes.json()).toMatchObject({
    status: "ok",
    llm_provider: "none",
    llm_configured: false,
  });

  const fRes = await fallbackGet();
  expect(await fRes.json()).toEqual({ enabled: false, provider: "none" });
});

it("rejects non-JSON / multipart uploads and oversized text payloads", async () => {
  const mp = await fallbackPost(
    new Request("http://localhost/api/llm-fallback", {
      method: "POST",
      headers: { "Content-Type": "multipart/form-data; boundary=abc" },
      body: "--abc--",
    }),
  );
  expect(mp.status).toBe(415);

  const big = await fallbackPost(
    new Request("http://localhost/api/llm-fallback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ocr_text: "A".repeat(40_000) }),
    }),
  );
  expect(big.status).toBe(413);
});

it("returns graceful disabled response when LLM is unconfigured", async () => {
  delete process.env.LLM_PROVIDER;
  const res = await fallbackPost(
    new Request("http://localhost/api/llm-fallback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ocr_text: "Some ambiguous text", companies: ["Acme Corp."] }),
    }),
  );
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ enabled: false, result: null });
});

it("calls configured Gemini provider and validates structured JSON output", async () => {
  process.env.LLM_PROVIDER = "gemini";
  process.env.GEMINI_API_KEY = "test-key";
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: '```json\n{"company_name":"Northstar Logistics Corp.","confidence":0.91,"evidence_quote":"NORTHSTAR LOGISTICS CORP.","reasoning":"Primary entity"}\n```',
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      ),
    ),
  );

  const res = await fallbackPost(
    new Request("http://localhost/api/llm-fallback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ocr_text: "This is to certify that NORTHSTAR LOGISTICS CORP.",
        companies: ["Northstar Logistics Corp."],
      }),
    }),
  );
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    enabled: true,
    result: {
      company_name: "Northstar Logistics Corp.",
      confidence: 0.91,
      evidence_quote: "NORTHSTAR LOGISTICS CORP.",
      reasoning: "Primary entity",
    },
  });
});

it("rejects out-of-range confidence in LLM JSON", () => {
  expect(
    parseLlmExtractionPayload('{"company_name":"X","confidence":2.5,"evidence_quote":null,"reasoning":""}'),
  ).toBeNull();
});
