import { expect, it } from "vitest";
import { groundEvidence } from "../grounding";
import { decodeCtcWithConfidence } from "../ocr/ppocr";

it("averages emitted symbols only, excluding repeats and blanks", () => {
  const scores = Float32Array.of(.25, .75, 0, 1, 1, 0, .125, .875);
  expect(decodeCtcWithConfidence(scores, 2, ["A"])).toEqual({ text: "AA", confidence: .8125 });
  expect(decodeCtcWithConfidence(Float32Array.of(1, 0), 2, ["A"])).toEqual({ text: "", confidence: 0 });
});

it("normalizes large logits without overflow and rejects nonfinite scores", () => {
  expect(decodeCtcWithConfidence(Float32Array.of(1000, 1001), 2, ["A"]).confidence)
    .toBeCloseTo(1 / (1 + Math.exp(-1)));
  expect(() => decodeCtcWithConfidence(Float32Array.of(NaN, 0), 2, ["A"])).toThrow();
});

const block = { page: 2, text: "ACME,", x: .25, y: .25, width: .5, height: .125 };

it("grounds split evidence on one page and isolates its recognition quality", () => {
  const blocks = [
    { ...block, text: "unrelated", confidence: 1 },
    { ...block, confidence: .5 },
    { ...block, text: "Inc.", y: .875, height: .25, confidence: .75 },
  ];
  expect(groundEvidence(blocks, "Acme Inc")).toEqual({
    evidence_grounding: [
      { page: 2, x: .25, y: .25, width: .5, height: .125, confidence: .5 },
      { page: 2, x: .25, y: .875, width: .5, height: .125, confidence: .75 },
    ],
    ocr_confidence: .625, low_ocr_quality: true,
  });
  expect(groundEvidence([block, { ...block, page: 3, text: "INC" }], "Acme Inc").evidence_grounding).toEqual([]);
});

it("leaves PDF glyphs unscored and treats the quality threshold as exclusive", () => {
  expect(groundEvidence([block], "Acme")).toMatchObject({ ocr_confidence: null, low_ocr_quality: false });
  expect(groundEvidence([{ ...block, confidence: .72 }], null).low_ocr_quality).toBe(false);
  expect(groundEvidence([{ ...block, confidence: 0 }], null).low_ocr_quality).toBe(true);
});
