const months = [
  "jan january januar", "feb february februar", "mar march mär märz maerz",
  "apr april", "may mai", "jun june juni", "jul july juli",
  "aug august", "sep sept september", "oct october okt oktober",
  "nov november", "dec december dez dezember",
];
const monthNumbers = new Map<string, number>();
months.forEach((names, index) => {
  for (const name of names.split(" ")) monthNumbers.set(name, index + 1);
});

const candidate = /\b(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}([/.])\d{1,2}\1\d{4}|[a-zä]{3,9}\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}\.?\s+[a-zä]{3,9}\.?,?\s+\d{4})\b/gi;
const label = /\b(?:invoice\s+date|date\s+issued|date\s+registered|billing\s+date|statement\s+date|rechnungsdatum|dated|(?<!due\s)date(?=\s*:))\s*[:–-]?\s*$/i;

function plausibleYear(year: number) {
  return year >= 1900 && year <= 2100;
}

export function isDocumentDate(value: string): boolean {
  if (!/^(?:\d{4}|[+-]\d{6})-\d{2}-\d{2}$/.test(value)) return false;
  return utcDate(new Date(value)) === value;
}

function utcDate(date: Date): string | null {
  return Number.isFinite(date.getTime()) ? date.toISOString().split("T")[0] : null;
}

function parseDate(value: string): string | null {
  const [a, b, c] = value.toLowerCase().split(/[-/.,\s]+/);
  let year = Number(c);
  let month = Number(b);
  let day = Number(a);
  if (value.includes("-")) {
    year = Number(a);
    day = Number(c);
  } else if (value.includes("/")) {
    // Prefer MM/DD when both interpretations are possible.
    if (day <= 12) [month, day] = [day, month];
  } else if (monthNumbers.has(a)) {
    month = monthNumbers.get(a)!;
    day = Number(b);
  } else if (monthNumbers.has(b)) {
    month = monthNumbers.get(b)!;
  }
  if (!plausibleYear(year)) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  // UTC normalizes overflow (e.g. February 30), so check all components.
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() + 1 !== month ||
    date.getUTCDate() !== day
  ) return null;
  return date.toISOString().slice(0, 10);
}

export function extractDocumentDate(text: string, fallbackMs?: number): string | null {
  const firstPage = text.split("\f", 1)[0];
  let first = null;
  for (const match of firstPage.matchAll(candidate)) {
    const date = parseDate(match[0]);
    if (!date) continue;
    const prefix = firstPage.slice(Math.max(0, match.index - 64), match.index);
    if (label.test(prefix)) return date;
    first ??= date;
  }
  if (first || fallbackMs === undefined) return first;
  return utcDate(new Date(fallbackMs));
}
