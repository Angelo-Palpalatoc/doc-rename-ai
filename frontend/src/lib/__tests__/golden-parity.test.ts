import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  classifyCompanyMatch,
  normalizeCompanyName,
  resolveCompanyMatch,
} from "../matcher";

interface GoldenEvalCase {
  id: string;
  category: string;
  companies: string[];
  text: string;
  expected_name: string | null;
  expected_ambiguous: boolean;
}

const datasetPath = path.resolve(
  __dirname,
  "../__fixtures__/eval-dataset.json"
);
const goldenCases = JSON.parse(
  fs.readFileSync(datasetPath, "utf-8")
) as GoldenEvalCase[];

describe("Golden parity against ../__fixtures__/eval-dataset.json", () => {
  it("loads all golden benchmark cases", () => {
    expect(goldenCases.length).toBeGreaterThanOrEqual(7);
  });

  for (const testCase of goldenCases) {
    it(`matches Python baseline for ${testCase.id} (${testCase.category})`, () => {
      const match = resolveCompanyMatch(testCase.text, testCase.companies);
      const { method, confidence } = classifyCompanyMatch(match);

      expect(match.ambiguous).toBe(testCase.expected_ambiguous);

      if (testCase.expected_name === null) {
        expect(match.suggestedName).toBeNull();
        expect(method).toBe("needs_review");
        expect(confidence).toBe(0.0);
      } else {
        expect(match.suggestedName).not.toBeNull();
        expect(normalizeCompanyName(match.suggestedName as string)).toBe(
          normalizeCompanyName(testCase.expected_name)
        );
        expect(confidence).toBeGreaterThanOrEqual(0.85);
      }
    });
  }
});
