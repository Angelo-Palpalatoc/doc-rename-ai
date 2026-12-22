import { expect, it } from "vitest";
import { extractDocumentDate } from "../date-extractor";

it.each([
  ["2014-08-03", "2014-08-03"],
  ["08/03/2014", "2014-08-03"],
  ["31/08/2014", "2014-08-31"],
  ["03.08.2014", "2014-08-03"],
  ["August 3, 2014", "2014-08-03"],
  ["3 Aug 2014", "2014-08-03"],
  ["7. Mai 2014", "2014-05-07"],
  ["29. Februar 2024", "2024-02-29"],
])("parses %s", (text, expected) => {
  expect(extractDocumentDate(text)).toBe(expected);
});

it.each([
  "Invoice Date", "Date Issued", "Date Registered", "Billing Date",
  "Statement Date", "Rechnungsdatum", "Dated", "Date",
])("prefers %s over earlier dates", label => {
  expect(extractDocumentDate(
    `Due Date: 2014-08-30\n${label.toUpperCase()}:\n7. Mai 2014`,
  )).toBe("2014-05-07");
});

it("rejects rollover dates and stops at the PDF page boundary", () => {
  expect(extractDocumentDate("2023-02-29 31.04.2024 13/13/2020\f2021-01-01")).toBeNull();
  expect(extractDocumentDate("2024-02-29 2022-10-01\fDate: 2023-01-02")).toBe("2024-02-29");
});

it("uses only a valid UTC fallback when the text has no date", () => {
  const fallback = Date.UTC(2020, 0, 1);
  expect(extractDocumentDate("", fallback)).toBe("2020-01-01");
  expect(extractDocumentDate("2014-08-03", fallback)).toBe("2014-08-03");
  expect(extractDocumentDate("", NaN)).toBeNull();
});
