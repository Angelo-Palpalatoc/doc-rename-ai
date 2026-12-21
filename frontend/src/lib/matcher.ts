import { extractCandidates } from "./rules";
import type { ExtractionMethod } from "./types";

const PUNCTUATION = /[.,'’]/g;
const WHITESPACE = /\s+/g;
const DIGIT_RE = /\d/;

const LEGAL_FORMS: Record<string, string> = {
  INC: "INC",
  INCORPORATED: "INC",
  CORP: "CORP",
  CORPORATION: "CORP",
  CO: "CO",
  COMPANY: "CO",
  LTD: "LTD",
  LIMITED: "LTD",
  OPC: "OPC",
  PARTNERSHIP: "PARTNERSHIP",
  LLC: "LLC",
  LLP: "LLP",
};

export type MatchKind = "exact" | "fuzzy" | "rules_only" | "none";

export interface CompanyMatchResult {
  suggestedName: string | null;
  evidence: string | null;
  ambiguous: boolean;
  matchedFromList: boolean;
  matchKind: MatchKind;
}

/**
 * Ignore presentation punctuation while preserving word boundaries and entity type.
 */
export function normalizeCompanyName(value: string): string {
  const cleaned = value.toUpperCase().replace(PUNCTUATION, "");
  return cleaned.replace(WHITESPACE, " ").trim();
}

/**
 * Resolve extracted document candidates against an optional company registry.
 */
export function resolveCompanyMatch(
  text: string,
  companies: readonly string[]
): CompanyMatchResult {
  const rawCandidates = extractCandidates(text);
  const seenKeys = new Set<string>();
  const candidates: string[] = [];

  for (const candidate of rawCandidates) {
    const key = normalizeCompanyName(candidate);
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      candidates.push(candidate);
    }
  }

  if (candidates.length === 0) {
    return {
      suggestedName: null,
      evidence: null,
      ambiguous: false,
      matchedFromList: false,
      matchKind: "none",
    };
  }

  if (candidates.length !== 1) {
    return {
      suggestedName: null,
      evidence: null,
      ambiguous: true,
      matchedFromList: false,
      matchKind: "none",
    };
  }

  const evidence = candidates[0];
  const key = normalizeCompanyName(evidence);

  const uniqueEntries: string[] = [];
  const seenEntries = new Set<string>();
  for (const entry of companies) {
    const stripped = entry.trim();
    if (!stripped) {
      continue;
    }
    const entryKey = normalizeCompanyName(stripped);
    if (!seenEntries.has(entryKey)) {
      seenEntries.add(entryKey);
      uniqueEntries.push(stripped);
    }
  }

  for (const entry of uniqueEntries) {
    if (normalizeCompanyName(entry) === key) {
      return {
        suggestedName: entry,
        evidence,
        ambiguous: false,
        matchedFromList: true,
        matchKind: "exact",
      };
    }
  }

  const near = uniqueEntries.filter((entry) =>
    isNearby(key, normalizeCompanyName(entry))
  );
  if (near.length === 0) {
    return {
      suggestedName: evidence,
      evidence,
      ambiguous: false,
      matchedFromList: false,
      matchKind: "rules_only",
    };
  }
  if (near.length === 1) {
    return {
      suggestedName: near[0],
      evidence,
      ambiguous: false,
      matchedFromList: true,
      matchKind: "fuzzy",
    };
  }
  return {
    suggestedName: null,
    evidence,
    ambiguous: true,
    matchedFromList: false,
    matchKind: "none",
  };
}

/**
 * Map a deterministic match result to the canonical pipeline extraction method and confidence.
 */
export function classifyCompanyMatch(match: CompanyMatchResult): {
  method: ExtractionMethod;
  confidence: number;
} {
  switch (match.matchKind) {
    case "exact":
      return { method: "company_list_exact", confidence: 0.98 };
    case "fuzzy":
      return { method: "company_list_fuzzy", confidence: 0.9 };
    case "rules_only":
      return { method: "deterministic_rules", confidence: 0.85 };
    default:
      return { method: "needs_review", confidence: 0.0 };
  }
}

/**
 * Strict fuzzy match for OCR typos without conflating distinct legal forms or short tokens.
 */
function isNearby(left: string, right: string): boolean {
  const a = left.split(" ");
  const b = right.split(" ");
  if (a.length !== b.length || a.length < 2) {
    return false;
  }

  const lastA = a[a.length - 1];
  const lastB = b[b.length - 1];
  const formA = LEGAL_FORMS[lastA];
  const formB = LEGAL_FORMS[lastB];
  if (formA !== undefined && formB !== undefined && formA !== formB) {
    return false;
  }

  const bodyA = a.slice(0, -1).join(" ");
  const bodyB = b.slice(0, -1).join(" ");
  if (Math.min(bodyA.length, bodyB.length) < 8) {
    return false;
  }

  for (let i = 0; i < a.length - 1; i += 1) {
    const tokenA = a[i];
    const tokenB = b[i];
    if (
      tokenA !== tokenB &&
      (Math.min(tokenA.length, tokenB.length) < 5 ||
        DIGIT_RE.test(tokenA) ||
        DIGIT_RE.test(tokenB))
    ) {
      return false;
    }
  }

  const limit = Math.min(bodyA.length, bodyB.length) >= 15 ? 2 : 1;
  const suffixCost =
    formA !== undefined && formA === formB
      ? 0
      : osaDistance(lastA, lastB, limit);
  if (suffixCost > limit) {
    return false;
  }
  return osaDistance(bodyA, bodyB, limit - suffixCost) + suffixCost <= limit;
}

/**
 * Bounded Optimal String Alignment distance (includes adjacent transpositions).
 */
function osaDistance(a: string, b: string, limit: number): number {
  if (a === b) {
    return 0;
  }
  if (Math.abs(a.length - b.length) > limit) {
    return limit + 1;
  }

  let beforePrev = new Array<number>(b.length + 1).fill(0);
  let prev = Array.from({ length: b.length + 1 }, (_, idx) => idx);

  for (let i = 1; i <= a.length; i += 1) {
    const curr = new Array<number>(b.length + 1).fill(0);
    curr[0] = i;
    let rowMin = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
      if (
        i > 1 &&
        j > 1 &&
        a[i - 1] === b[j - 2] &&
        a[i - 2] === b[j - 1]
      ) {
        best = Math.min(best, beforePrev[j - 2] + 1);
      }
      curr[j] = best;
      if (best < rowMin) {
        rowMin = best;
      }
    }
    if (rowMin > limit) {
      return limit + 1;
    }
    beforePrev = prev;
    prev = curr;
  }

  return prev[b.length];
}
