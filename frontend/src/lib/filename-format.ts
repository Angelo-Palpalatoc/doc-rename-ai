import { safeStem } from "./rules";

export const filenameFormats = [
  { value: "company", label: "Company name" },
  { value: "company-date", label: "Company name + Date" },
  { value: "date-company", label: "Date + Company name" },
] as const;

export type FilenameFormat = typeof filenameFormats[number]["value"];

export function formattedStem(name: string, date: string | null | undefined, format: FilenameFormat) {
  const company = safeStem(name);
  if (!date || format === "company") return company;
  return format === "company-date" ? `${company} - ${date}` : `${date} - ${company}`;
}

