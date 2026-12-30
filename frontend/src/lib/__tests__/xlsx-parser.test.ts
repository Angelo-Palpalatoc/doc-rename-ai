import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { parseCompanyList, readCsvRows } from "../xlsx-parser";

function buildMinimalXlsx(options: {
  sharedStrings?: string[];
  sheetXml: string;
  workbookXml?: string;
  relsXml?: string;
}): Uint8Array {
  const files: Record<string, Uint8Array> = {
    "xl/workbook.xml": strToU8(
      options.workbookXml ??
        `<?xml version="1.0" encoding="UTF-8"?>
        <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
                  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <sheets>
            <sheet name="Companies" sheetId="1" r:id="rId1"/>
          </sheets>
        </workbook>`
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      options.relsXml ??
        `<?xml version="1.0" encoding="UTF-8"?>
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
        </Relationships>`
    ),
    "xl/worksheets/sheet1.xml": strToU8(options.sheetXml),
  };

  if (options.sharedStrings) {
    const items = options.sharedStrings
      .map((s) => `<si><t>${s}</t></si>`)
      .join("");
    files["xl/sharedStrings.xml"] = strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><sst count="${options.sharedStrings.length}">${items}</sst>`
    );
  }

  return zipSync(files);
}

describe("xlsx-parser CSV parsing", () => {
  it("parses CSV with quoted commas, BOM, and ID column in Column A", async () => {
    const csv =
      '\uFEFFNo.,Company Name\r\n1,Northstar Logistics Corp.\r\n2,"Harborline Foods, Inc."\r\n3,Northstar Logistics Corp\r\n4,12345\r\n';
    const result = await parseCompanyList("registry.csv", strToU8(csv));
    expect(result).toEqual([
      "Northstar Logistics Corp.",
      "Harborline Foods, Inc.",
    ]);
  });

  it("handles escaped quotes inside RFC-4180 CSV fields", () => {
    const csv = 'ID,Company Name\n1,"Acme ""Prime"" Holdings, Inc."\n';
    expect(readCsvRows(strToU8(csv))).toEqual([
      ["ID", "Company Name"],
      ["1", 'Acme "Prime" Holdings, Inc.'],
    ]);
  });

  it("falls back to most alphabetic column when no known header exists", async () => {
    const csv = [
      "101,NORTHSTAR LOGISTICS CORP.,2024",
      "102,PACIFIC RIDGE SOLAR HOLDINGS CORP.,2025",
    ].join("\n");
    const result = await parseCompanyList("no-header.csv", strToU8(csv));
    expect(result).toEqual([
      "NORTHSTAR LOGISTICS CORP.",
      "PACIFIC RIDGE SOLAR HOLDINGS CORP.",
    ]);
  });
});

describe("xlsx-parser XLSX parsing (lazy fflate)", () => {
  it("reads prefixed worksheet values and shared strings from exported workbooks", async () => {
    const xlsx = zipSync({
      "xl/sharedStrings.xml": strToU8(
        '<x:sst xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:si><x:t>Second Company Inc.</x:t></x:si></x:sst>'
      ),
      "xl/worksheets/sheet1.xml": strToU8(
        `<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <x:sheetData>
            <x:row r="1"><x:c r="B1" t="str"><x:v>Company Name</x:v></x:c></x:row>
            <x:row r="2"><x:c r="B2" t="str"><x:v>First Company Inc.</x:v></x:c></x:row>
            <x:row r="3"><x:c r="B3" t="s"><x:v>0</x:v></x:c></x:row>
          </x:sheetData>
        </x:worksheet>`
      ),
    });

    expect(await parseCompanyList("registry.xlsx", xlsx)).toEqual(["First Company Inc.", "Second Company Inc."]);
  });

  it("parses shared strings, XML entities, and sparse column refs", async () => {
    const xlsx = buildMinimalXlsx({
      sharedStrings: [
        "Row ID",
        "Registered Company Name",
        "Harborline &amp; Sons, Inc.",
        "Northstar Logistics Corp.",
      ],
      sheetXml: `<?xml version="1.0" encoding="UTF-8"?>
        <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <sheetData>
            <row r="1">
              <c r="A1" t="s"><v>0</v></c>
              <c r="C1" t="s"><v>1</v></c>
            </row>
            <row r="2">
              <c r="A2"><v>1</v></c>
              <c r="C2" t="s"><v>2</v></c>
            </row>
            <row r="3">
              <c r="C3" t="s"><v>3</v></c>
            </row>
          </sheetData>
        </worksheet>`,
    });

    const result = await parseCompanyList("clients.xlsx", xlsx);
    expect(result).toEqual([
      "Harborline & Sons, Inc.",
      "Northstar Logistics Corp.",
    ]);
  });

  it("parses inline strings and rich-text shared strings", async () => {
    const xlsx = zipSync({
      "xl/sharedStrings.xml": strToU8(
        `<sst><si><r><t>Verdant </t></r><r><t>Agri Ventures Inc.</t></r></si></sst>`
      ),
      "xl/worksheets/sheet1.xml": strToU8(
        `<worksheet><sheetData>
          <row r="1"><c r="A1" t="inlineStr"><is><t>Corporate Name</t></is></c></row>
          <row r="2"><c r="A2" t="s"><v>0</v></c></row>
          <row r="3"><c r="A3" t="inlineStr"><is><t>Orion Builders Corp.</t></is></c></row>
        </sheetData></worksheet>`
      ),
    });

    const result = await parseCompanyList("inline.xlsx", xlsx);
    expect(result).toEqual([
      "Verdant Agri Ventures Inc.",
      "Orion Builders Corp.",
    ]);
  });

  it("rejects unsupported extensions and corrupt .xlsx files", async () => {
    await expect(
      parseCompanyList("companies.txt", strToU8("Acme Corp."))
    ).rejects.toThrow("Company list must be an .xlsx or .csv file.");

    await expect(
      parseCompanyList("broken.xlsx", strToU8("not-a-zip-archive"))
    ).rejects.toThrow("Unable to read .xlsx archive");
  });
});
