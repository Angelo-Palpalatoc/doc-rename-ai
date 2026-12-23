import { organizationCandidates } from "./semantic";
import type { TextBlock } from "./ocr/types";
import { businessCandidates, extractCandidates, LEGAL_SUFFIX } from "./rules";
import { extractSpatialCandidates } from "./spatial-scorer";
import type { ExtractionMethod } from "./types";

const PUNCTUATION = /[.,'’]/g;
const WHITESPACE = /\s+/g;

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
  AG: "AG",
  GMBH: "GMBH",
};

export type MatchKind = "exact" | "fuzzy" | "rules_only" | "semantic" | "none";

export interface CompanyMatchResult {
  suggestedName: string | null;
  evidence: string | null;
  matchedFromList: boolean;
  ambiguous: boolean;
  matchKind: MatchKind;
}

export function normalizeCompanyName(value: string): string {
  const cleaned = value.toUpperCase().replace(PUNCTUATION, "");
  return cleaned.replace(WHITESPACE, " ").trim();
}

function dedupeCandidates(rawCandidates: readonly string[]): string[] {
  const seenKeys = new Set<string>();
  const candidates: string[] = [];
  for (const candidate of rawCandidates) {
    const key = normalizeCompanyName(candidate);
    if (key && !seenKeys.has(key)) {
      seenKeys.add(key);
      candidates.push(candidate);
    }
  }
  return candidates;
}

export function resolveCompanyMatch(
  text: string,
  companies: readonly string[],
  blocks?: readonly TextBlock[],
): CompanyMatchResult {
  let candidates = dedupeCandidates(extractCandidates(text));

  if (candidates.length === 0 && blocks && blocks.length > 0) {
    candidates = dedupeCandidates(extractSpatialCandidates(blocks));
  }

  if (candidates.length === 0) {
    const pages = text.split("\f");
    const fallback: string[] = [];
    for (const page of pages) {
      fallback.push(...businessCandidates(page));
    }
    candidates = dedupeCandidates(fallback);
  }

  const semantic = candidates.length === 0;
  if (semantic) {
    const known = new Set(companies.map(normalizeCompanyName));
    candidates = dedupeCandidates(organizationCandidates(text, name => known.has(normalizeCompanyName(name))));
  }

  if (candidates.length === 0) {
    return {
      suggestedName: null,
      evidence: null,
      matchedFromList: false,
      ambiguous: false,
      matchKind: "none",
    };
  }

  if (candidates.length !== 1) {
    if (!semantic && blocks && blocks.length > 0 && candidates.length === 2) {
      const combined = `${candidates[0]} - ${candidates[1]}`;
      return {
        suggestedName: combined,
        evidence: combined,
        matchedFromList: false,
        ambiguous: false,
        matchKind: "rules_only",
      };
    }
    return {
      suggestedName: null,
      evidence: null,
      matchedFromList: false,
      ambiguous: true,
      matchKind: "none",
    };
  }

  const evidence = candidates[0];
  const key = normalizeCompanyName(evidence);

  const uniqueEntries: string[] = [];
  const seenEntries = new Set<string>();
  for (const entry of companies) {
    const stripped = entry.trim();
    if (!stripped) continue;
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
        matchedFromList: true,
        ambiguous: false,
        matchKind: "exact",
      };
    }
  }

  const near = uniqueEntries.filter((entry) =>
    isNearby(key, normalizeCompanyName(entry)),
  );
  if (near.length === 0) {
    return {
      suggestedName: evidence,
      evidence,
      matchedFromList: false,
      ambiguous: false,
      matchKind: semantic ? "semantic" : "rules_only",
    };
  }
  if (near.length === 1) {
    return {
      suggestedName: near[0],
      evidence,
      matchedFromList: true,
      ambiguous: false,
      matchKind: "fuzzy",
    };
  }
  return {
    suggestedName: null,
    evidence,
    matchedFromList: false,
    ambiguous: true,
    matchKind: "none",
  };
}

export function classifyCompanyMatch(match: CompanyMatchResult): {
  method: ExtractionMethod;
  confidence: number;
} {
  if (match.matchKind === "semantic") {
    return { method: "semantic_fallback", confidence: 0.65 };
  }
  if (match.matchKind === "exact") {
    return { method: "company_list_exact", confidence: 0.98 };
  }
  if (match.matchKind === "fuzzy") {
    return { method: "company_list_fuzzy", confidence: 0.9 };
  }
  if (match.matchKind === "rules_only") {
    return { method: "deterministic_rules", confidence: 0.85 };
  }
  return { method: "needs_review", confidence: 0.0 };
}

function isNearby(left: string, right: string): boolean {
  const a = left.split(" ");
  const b = right.split(" ");
  if (a.length !== b.length || a.length < 2) return false;

  const formA = LEGAL_FORMS[a[a.length - 1]];
  const formB = LEGAL_FORMS[b[b.length - 1]];
  if (formA !== undefined && formB !== undefined && formA !== formB) {
    return false;
  }

  const bodyA = a.slice(0, -1).join(" ");
  const bodyB = b.slice(0, -1).join(" ");
  if (Math.min(bodyA.length, bodyB.length) < 8) return false;

  for (let i = 0; i < a.length - 1; i++) {
    const tokenA = a[i];
    const tokenB = b[i];
    if (
      tokenA !== tokenB &&
      (Math.min(tokenA.length, tokenB.length) < 5 ||
        /\d/.test(tokenA) ||
        /\d/.test(tokenB))
    ) {
      return false;
    }
  }

  const limit = Math.min(bodyA.length, bodyB.length) >= 15 ? 2 : 1;
  const suffixCost =
    formA !== undefined && formA === formB
      ? 0
      : osaDistance(a[a.length - 1], b[b.length - 1], limit);
  if (suffixCost > limit) return false;

  return osaDistance(bodyA, bodyB, limit - suffixCost) + suffixCost <= limit;
}

function osaDistance(a: string, b: string, limit: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > limit) return limit + 1;

  let beforePrev = new Array<number>(b.length + 1).fill(0);
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);

  for (let i = 1; i <= a.length; i++) {
    const curr = new Array<number>(b.length + 1).fill(0);
    curr[0] = i;
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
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
      rowMin = Math.min(rowMin, best);
    }
    if (rowMin > limit) return limit + 1;
    beforePrev = prev;
    prev = curr;
  }

  return prev[b.length];
}

export { LEGAL_SUFFIX };
