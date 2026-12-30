import { normalizeCompanyName } from "./matcher";

const COMPANY_HEADER_ALIASES = new Set([
  "company name",
  "company names",
  "corporate name",
  "registered company name",
  "company",
  "entity",
  "client",
  "name",
]);

const ALPHA_RE = /\p{L}/u;
const MAX_SINGLE_XML_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_UNZIPPED_BYTES = 50 * 1024 * 1024;

/**
 * Parse company names from an uploaded .xlsx or .csv file.
 *
 * Detects the company-name header column instead of blindly reading Column A,
 * which is often a row index or ID. Lazy-loads `fflate` only for .xlsx files.
 */
export async function parseCompanyList(
  filename: string,
  content: Uint8Array | ArrayBuffer
): Promise<string[]> {
  const ext = getLowerExtension(filename);
  const bytes =
    content instanceof Uint8Array ? content : new Uint8Array(content);

  let rows: string[][];
  if (ext === ".xlsx") {
    rows = await readXlsxRows(bytes);
  } else if (ext === ".csv") {
    rows = readCsvRows(bytes);
  } else {
    throw new Error("Company list must be an .xlsx or .csv file.");
  }

  const rawValues = extractCompanyColumn(rows);
  const seen = new Set<string>();
  const cleaned: string[] = [];

  for (const raw of rawValues) {
    const value = raw.split(/\s+/).filter(Boolean).join(" ").trim();
    if (!value || COMPANY_HEADER_ALIASES.has(value.toLowerCase())) {
      continue;
    }
    if (!ALPHA_RE.test(value)) {
      continue;
    }
    const key = normalizeCompanyName(value);
    if (key && !seen.has(key)) {
      seen.add(key);
      cleaned.push(value);
    }
  }

  return cleaned;
}

function getLowerExtension(filename: string): string {
  const dot = filename.lastIndexOf(".");
  if (dot < 0) {
    return "";
  }
  return filename.slice(dot).toLowerCase();
}

function extractCompanyColumn(rows: string[][]): string[] {
  if (rows.length === 0) {
    return [];
  }

  // 1. Search first 20 rows for a known company-name header column.
  const headerScanLimit = Math.min(rows.length, 20);
  for (let rowIdx = 0; rowIdx < headerScanLimit; rowIdx += 1) {
    const row = rows[rowIdx];
    for (let colIdx = 0; colIdx < row.length; colIdx += 1) {
      const normalized = row[colIdx]
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean)
        .join(" ")
        .trim();
      if (COMPANY_HEADER_ALIASES.has(normalized)) {
        const result: string[] = [];
        for (let r = rowIdx + 1; r < rows.length; r += 1) {
          const cell = rows[r][colIdx];
          if (cell && cell.trim()) {
            result.push(cell);
          }
        }
        return result;
      }
    }
  }

  // 2. Fallback: choose the column with the most alphabetic text entries (skipping numeric IDs).
  let maxCols = 0;
  for (const row of rows) {
    if (row.length > maxCols) {
      maxCols = row.length;
    }
  }

  let bestCol = 0;
  let bestScore = -1;
  const fallbackScanLimit = Math.min(rows.length, 200);
  for (let colIdx = 0; colIdx < maxCols; colIdx += 1) {
    let score = 0;
    for (let r = 0; r < fallbackScanLimit; r += 1) {
      const cell = rows[r][colIdx];
      if (cell && ALPHA_RE.test(cell) && cell.trim().length >= 4) {
        score += 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestCol = colIdx;
    }
  }

  const result: string[] = [];
  for (const row of rows) {
    const cell = row[bestCol];
    if (cell && cell.trim()) {
      result.push(cell);
    }
  }
  return result;
}

/**
 * Parse RFC-4180 CSV bytes (UTF-8 with optional BOM).
 */
export function readCsvRows(content: Uint8Array): string[][] {
  const decoded = new TextDecoder("utf-8", { fatal: false })
    .decode(content)
    .replace(/^\uFEFF/, "");

  if (decoded.length === 0) {
    return [];
  }

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < decoded.length; i += 1) {
    const ch = decoded[i];
    if (inQuotes) {
      if (ch === '"') {
        if (decoded[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field.trim());
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && decoded[i + 1] === "\n") {
        i += 1;
      }
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    rows.push(row);
  }

  return rows;
}

async function readXlsxRows(content: Uint8Array): Promise<string[][]> {
  const { unzipSync } = await import("fflate");

  let totalUnzipped = 0;
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(content, {
      filter(file) {
        const lower = file.name.toLowerCase();
        const isNeeded =
          lower === "xl/sharedstrings.xml" ||
          lower === "xl/workbook.xml" ||
          lower === "xl/_rels/workbook.xml.rels" ||
          lower.startsWith("xl/worksheets/");
        if (!isNeeded) {
          return false;
        }
        if (file.originalSize > MAX_SINGLE_XML_BYTES) {
          throw new Error("XLSX worksheet exceeds maximum supported size.");
        }
        totalUnzipped += file.originalSize;
        if (totalUnzipped > MAX_TOTAL_UNZIPPED_BYTES) {
          throw new Error("XLSX archive exceeds maximum supported size.");
        }
        return true;
      },
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes("maximum supported")) {
      throw error;
    }
    throw new Error("Unable to read .xlsx archive. Ensure the file is a valid Excel workbook.");
  }

  const byLowerName = new Map<string, Uint8Array>();
  for (const [name, data] of Object.entries(entries)) {
    byLowerName.set(name.toLowerCase(), data);
  }

  const decoder = new TextDecoder("utf-8", { fatal: false });
  const sharedStringsXml = byLowerName.get("xl/sharedstrings.xml");
  const sharedStrings = sharedStringsXml
    ? parseSharedStringsXml(decoder.decode(sharedStringsXml))
    : [];

  const sheetPath = resolveActiveSheetPath(byLowerName, decoder);
  if (!sheetPath) {
    return [];
  }

  const sheetBytes = byLowerName.get(sheetPath);
  if (!sheetBytes) {
    return [];
  }

  return parseWorksheetXml(decoder.decode(sheetBytes), sharedStrings);
}

function resolveActiveSheetPath(
  entries: Map<string, Uint8Array>,
  decoder: TextDecoder
): string | null {
  const workbookBytes = entries.get("xl/workbook.xml");
  const relsBytes = entries.get("xl/_rels/workbook.xml.rels");

  if (workbookBytes) {
    const workbookXml = decoder.decode(workbookBytes);
    const activeTabMatch = /<(?:[\w.-]+:)?workbookView\b[^>]*\bactiveTab="(\d+)"/i.exec(
      workbookXml
    );
    const activeTabIndex = activeTabMatch ? Number.parseInt(activeTabMatch[1], 10) : 0;

    const sheetRelIds: string[] = [];
    for (const match of workbookXml.matchAll(/<(?:[\w.-]+:)?sheet\b([^>]*)\/?>/gi)) {
      const attrs = match[1];
      const ridMatch = /\br:id="([^"]+)"/i.exec(attrs);
      if (ridMatch) {
        sheetRelIds.push(ridMatch[1]);
      }
    }

    const targetRelId = sheetRelIds[activeTabIndex] ?? sheetRelIds[0];
    if (targetRelId && relsBytes) {
      const relsXml = decoder.decode(relsBytes);
      for (const match of relsXml.matchAll(/<(?:[\w.-]+:)?Relationship\b([^>]*)\/?>/gi)) {
        const attrs = match[1];
        const idMatch = /\bId="([^"]+)"/i.exec(attrs);
        const targetMatch = /\bTarget="([^"]+)"/i.exec(attrs);
        if (idMatch && targetMatch && idMatch[1] === targetRelId) {
          const normalizedTarget = normalizeZipTarget(targetMatch[1]);
          if (entries.has(normalizedTarget)) {
            return normalizedTarget;
          }
        }
      }
    }
  }

  if (entries.has("xl/worksheets/sheet1.xml")) {
    return "xl/worksheets/sheet1.xml";
  }

  const worksheetKeys = Array.from(entries.keys())
    .filter((key) => key.startsWith("xl/worksheets/") && key.endsWith(".xml"))
    .sort();
  return worksheetKeys[0] ?? null;
}

function normalizeZipTarget(target: string): string {
  const cleaned = target.replace(/\\/g, "/").replace(/^\/+/, "");
  if (cleaned.toLowerCase().startsWith("xl/")) {
    return cleaned.toLowerCase();
  }
  return `xl/${cleaned.replace(/^\.\//, "")}`.toLowerCase();
}

function parseSharedStringsXml(xml: string): string[] {
  const strings: string[] = [];
  for (const siMatch of xml.matchAll(/<(?:[\w.-]+:)?si\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?si>/gi)) {
    strings.push(extractTextRuns(siMatch[1]));
  }
  return strings;
}

function parseWorksheetXml(xml: string, sharedStrings: string[]): string[][] {
  const rows: string[][] = [];

  for (const rowMatch of xml.matchAll(/<(?:[\w.-]+:)?row\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?row>/gi)) {
    const rowBody = rowMatch[1];
    const rowCells: string[] = [];
    let nextCol = 0;

    for (const cellMatch of rowBody.matchAll(
      /<(?:[\w.-]+:)?c\b([^>]*)(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?c>)/gi
    )) {
      const attrs = cellMatch[1];
      const body = cellMatch[2] ?? "";

      const refMatch = /\br="([A-Z]+)\d+"/i.exec(attrs);
      const colIdx = refMatch ? columnLettersToIndex(refMatch[1]) : nextCol;
      nextCol = colIdx + 1;

      while (rowCells.length < colIdx) {
        rowCells.push("");
      }

      const typeMatch = /\bt="([^"]+)"/i.exec(attrs);
      const cellType = typeMatch ? typeMatch[1] : "";
      let value = "";

      if (cellType === "s") {
        const vMatch = /<(?:[\w.-]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?v>/i.exec(body);
        if (vMatch) {
          const idx = Number.parseInt(vMatch[1].trim(), 10);
          value = Number.isNaN(idx) ? "" : (sharedStrings[idx] ?? "");
        }
      } else if (cellType === "inlineStr") {
        value = extractTextRuns(body);
      } else {
        const vMatch = /<(?:[\w.-]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?v>/i.exec(body);
        if (vMatch) {
          value = decodeXmlEntities(vMatch[1]);
        }
      }

      rowCells[colIdx] = value.trim();
    }

    rows.push(rowCells);
  }

  return rows;
}

function extractTextRuns(xmlFragment: string): string {
  let out = "";
  for (const tMatch of xmlFragment.matchAll(/<(?:[\w.-]+:)?t\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?t>/gi)) {
    out += decodeXmlEntities(tMatch[1]);
  }
  return out;
}

function columnLettersToIndex(letters: string): number {
  let index = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i += 1) {
    index = index * 26 + (upper.charCodeAt(i) - 64);
  }
  return Math.max(0, index - 1);
}

function decodeXmlEntities(value: string): string {
  return value.replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g,
    (entity, code: string) => {
      switch (code) {
        case "amp":
          return "&";
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "quot":
          return '"';
        case "apos":
          return "'";
        default: {
          const num = code.startsWith("#x")
            ? Number.parseInt(code.slice(2), 16)
            : Number.parseInt(code.slice(1), 10);
          return Number.isNaN(num) ? entity : String.fromCodePoint(num);
        }
      }
    }
  );
}
