import { normalizeCompanyName, resolveCompanyMatch } from "../src/lib/matcher";

export function score(extraction, expected) {
  const match = resolveCompanyMatch(extraction.text, [], extraction.blocks);
  if (match.ambiguous) return "ambiguous";
  if (!match.suggestedName) return "missing";
  return normalizeCompanyName(match.suggestedName) === normalizeCompanyName(expected)
    ? "correct" : "wrong";
}

export function summary(rows) {
  const errors = rows.filter(row => row.outcome === "error").length;
  if (errors) return `incomplete (${errors}/${rows.length} errors)`;
  const correct = rows.filter(row => row.outcome === "correct").length;
  return `${correct}/${rows.length} (${(100 * correct / rows.length).toFixed(1)}%)`;
}
