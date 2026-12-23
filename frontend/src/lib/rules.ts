import { isDocumentDate } from "./date-extractor";

const CERTIFY_ANCHOR = /this\s+is\s+to\s+certify\s+that\s*[:.,-]*\s*/gi;
const ARTICLES_ANCHOR =
  /articles\s+of\s+(?:incorporation|partnership)(?:\s+(?:and|&)\s+by[\s-]*laws)?\s+of\s*[:.,-]*\s*/gi;
const ARTICLES_HEADING =
  /^\s*(?:amended\s+)?articles\s+of\s+(?:incorporation|partnership)\s*(?:of\b.*)?\s*$/im;
const FIRST_CLAUSE =
  /\bfirst\s*[:.\-]?\s*(?:that\s+)?(?:the\s+)?name\s+of\s+(?:(?:the|said)\s+)?(?:corporation|company|partnership)\s+(?:shall\s+be|is)\s*[:.\-]?\s*/gi;
const NOISY_ARTICLES_HEADING = /\b(?:amended\s+)?articles\s+o[f\s]/i;
const SOLD_BY_ANCHOR = /\b(?:are\s+)?(?:sold|issued|billed|provided|supplied)\s+by\s+[:.,-]*\s*/gi;
const FORMERLY_PAREN = /^\s*[\(\[]\s*(?:f[o0]r?merly|formerly|amended\s+as\s+of)\b/i;
const GIS_HEADING = /general\s+information\s+sheet/i;
const CORPORATE_NAME_FIELD = /^\s*(?:\d+[.)]\s*)?corporate\s+name\b\s*:?\s*/gim;
const PRESENTATION_ANCHOR =
  /know\s+all\s+(?:persons|men)\s+by\s+these\s+presents\s*:?\s*/gi;
const CERTIFICATE_HEADING =
  /certificate\s+of\s+(?:incorporat[it]on|registration|partnership)\b/i;
const SECRETARY_HEADING = /sec?retary[’']?s?\s*certificate\b/i;
const SECRETARY_ROLE = /\b(?:assistant\s+)?(?:corporate\s+)?sec?retary\s+of\s+(?:the\s+)?/gi;
const SECRETARY_STATEMENT =
  /\b(?:do\s+hereby\s+certify|resolved|in\s+witness|subscribed)\b/i;
const COMPANY_ALIAS = /\(\s*(?:the\s+)?["'“”‘’]*(?:corporation|company)\b/i;
const CLAUSE_END =
  /\b(which|has been|is hereby|was registered|having complied|a corporation|a partnership|were duly|this example|this sample)\b/i;
export const LEGAL_SUFFIX =
  /\b(incorporated|corporation|company|inc\.?|corp\.?|co\.?|limited|ltd\.?|partnership|opc|llc|llp|ag|gmbh|corporation of the philippines)\.?\s*$/i;

// Only repair a terminal uppercase form. Short forms like CO and AG also end ordinary words.
export function separateFusedLegalSuffix(value: string): string {
  if (/INCORPORATION\.?\s*$/.test(value)) return value;
  return value.replace(
    /([A-Z]{3})(INCORPORATED|CORPORATION|COMPANY|LIMITED|PARTNERSHIP|INC|CORP|LTD|OPC|LLC|LLP|GMBH)(?=\.?\s*$)/,
    "$1 $2",
  );
}

const PROSE_NOISE =
  /[!?;:]|\b(?:certificate|certifies|certify|submitted|issued|registered)\b/i;
const CONTACT = /@|https?:|www\.|\.(?:com|org|net|ph|de)\b|\b(?:tel(?:ephone)?|mobile|fax|phone|email|address|street|road|avenue|boulevard|brgy|barangay|floor|unit|suite|building|bldg|postal|zip|city|avenue|ave|blvd|rd|st)\b|\d[\d ()+.-]{6,}\d/i;
const METADATA = /\b(?:tin|vat|tax(?:payer)?|date|registration|registered|invoice|receipt|statement of account|general information sheet|articles of|amended articles|certificate|permit|stock corporation|non-stock|bill(?:ed)? to|ship to|sold to|customer|buyer|quantity|amount|total|payment|page|description|price|subtotal|due)\b|\b(?:19|20)\d{2}\b/i;
const AUTHORITY = /\b(?:republic of the philippines|securities (?:and|&) exchange commission|bureau of internal revenue|department of trade (?:and|&) industry|office of the|municipality of|department of finance|sec|bir|dti)\b/i;
const GENERIC = /^(?:none|n\/a|philippines|the corporation|company name|business name|corporate name|trade name|name|for the year|know all (?:men|persons).*|dear .*|to whom it may concern)$/i;

export function isBusinessLine(value: string) {
  return value.length <= 180 && /\p{L}.*\p{L}/u.test(value) &&
    !CONTACT.test(value) && !METADATA.test(value) && !AUTHORITY.test(value) &&
    !GENERIC.test(value) && !PROSE_NOISE.test(value);
}

const BUSINESS_FIELD = /^(?:\d+[.)]\s*)?(?:registered (?:business )?name|taxpayer[’']?s? name|name of (?:the )?(?:taxpayer|business|establishment|company)|business (?:name|style)|trade (?:name|style)|company name|merchant|seller|supplier|vendor|issued to|issued by|invoice from)\s*(?::|-|$)\s*(.*)$/i;
const COMMERCIAL = /\b(?:invoice|official receipt|sales receipt|cash receipt)\b/i;
const RECIPIENT = /^(?:bill(?:ed)? to|ship to|sold to|customer|buyer|client)\b/i;

// Read a single page. Never use a later body mention to fill a blank field.
export function businessCandidates(page: string): string[] {
  const lines = splitLines(page).map(line => separateFusedLegalSuffix(line.trim())).filter(Boolean);
  const names: string[] = [];
  for (const [i, line] of lines.entries()) {
    const field = BUSINESS_FIELD.exec(line);
    if (!field) continue;
    const value = field[1] || lines[i + 1];
    if (value && isBusinessLine(value)) names.push(value);
  }
  if (names.length) return names;
  if (GIS_HEADING.test(page) || ARTICLES_HEADING.test(page) || CERTIFICATE_HEADING.test(page)) {
    // PDF content order can put the value before its GIS label.
    return lines.filter(line => plausibleName(line) && line === line.toUpperCase()).slice(0, 1);
  }
  if (COMMERCIAL.test(page)) {
    for (const line of lines.slice(0, 12)) {
      if (RECIPIENT.test(line)) break;
      if (plausibleName(line)) return [line];
    }
  }
  return [];
}

const ARTICLES_PHRASE = /articles\s+of/i;
const WINDOWS_RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;
const WHITESPACE = /\s+/g;
const INVALID_FILENAME_CHARS = new Set('<>:"/\\|?*');
const LETTER_RE = /\p{L}/u;
const UPPER_LETTER_RE = /\p{Lu}/u;
const ALNUM_RE = /[\p{L}\p{N}]/u;

function splitLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/);
}

/**
 * Extract plausible corporate-holder candidates page by page.
 *
 * Processing pages separately ensures a heading on one page cannot authorize
 * a company name appearing on another page.
 */
export function extractCandidates(text: string): string[] {
  const rawCandidates: string[] = [];

  for (const page of text.split("\f")) {
    for (const match of page.matchAll(CERTIFY_ANCHOR)) {
      const end = (match.index ?? 0) + match[0].length;
      const candidate = readDirectName(page.slice(end));
      if (candidate) {
        rawCandidates.push(candidate);
      }
    }

    if (SECRETARY_HEADING.test(page)) {
      rawCandidates.push(...readSecretaryNames(page));
    }

    if (GIS_HEADING.test(page)) {
      for (const match of page.matchAll(CORPORATE_NAME_FIELD)) {
        const end = (match.index ?? 0) + match[0].length;
        const candidate = readDirectName(page.slice(end));
        if (candidate) {
          rawCandidates.push(candidate);
        }
      }
    }

    if (ARTICLES_HEADING.test(page)) {
      for (const match of page.matchAll(FIRST_CLAUSE)) {
        const end = (match.index ?? 0) + match[0].length;
        const candidate = readDirectName(page.slice(end));
        if (candidate) {
          rawCandidates.push(candidate);
        }
      }
    }

    if (NOISY_ARTICLES_HEADING.test(page)) {
      const pageLines = splitLines(page).map(l => l.trim()).filter(Boolean);
      for (let i = 0; i < pageLines.length - 1; i++) {
        if (/^of$/i.test(pageLines[i]) || /^first\s*[.:\-]/i.test(pageLines[i])) {
          const next = separateFusedLegalSuffix(pageLines[i + 1]);
          if (next && !FORMERLY_PAREN.test(next) && plausibleName(next)) {
            rawCandidates.push(next);
          }
        }
      }
    }

    for (const match of page.matchAll(SOLD_BY_ANCHOR)) {
      const end = (match.index ?? 0) + match[0].length;
      const candidate = readDirectName(page.slice(end));
      if (candidate) {
        rawCandidates.push(candidate);
      }
    }

    if (!CERTIFICATE_HEADING.test(page) && !ARTICLES_HEADING.test(page)) {
      continue;
    }

    for (const match of page.matchAll(ARTICLES_ANCHOR)) {
      const end = (match.index ?? 0) + match[0].length;
      const candidate = readDirectName(page.slice(end));
      if (candidate) {
        rawCandidates.push(candidate);
      }
    }

    for (const match of page.matchAll(PRESENTATION_ANCHOR)) {
      const end = (match.index ?? 0) + match[0].length;
      rawCandidates.push(...readPresentationNames(page.slice(end)));
    }
  }

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const item of rawCandidates) {
    const key = item.toLowerCase().replace(WHITESPACE, " ");
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(item);
    }
  }
  return unique;
}

function readSecretaryNames(page: string): string[] {
  const statement = SECRETARY_STATEMENT.exec(page);
  const introEnd = statement ? statement.index : page.length;
  const introduction = page.slice(0, introEnd).slice(0, 2500);
  const found: string[] = [];

  for (const role of introduction.matchAll(SECRETARY_ROLE)) {
    const end = (role.index ?? 0) + role[0].length;
    const tail = introduction.slice(end);
    const alias = COMPANY_ALIAS.exec(tail);
    const nameBlock = alias ? tail.slice(0, alias.index) : tail;
    const candidate = readDirectName(nameBlock);
    if (candidate) {
      found.push(candidate);
    }
  }
  return found;
}

function readDirectName(region: string): string | null {
  const collected: string[] = [];
  for (const raw of splitLines(region)) {
    const line = raw.trim();
    if (!line || FORMERLY_PAREN.test(line)) {
      continue;
    }
    const terminator = CLAUSE_END.exec(line);
    const part = (terminator ? line.slice(0, terminator.index) : line)
      .trim()
      .replace(/[,;]+$/, "");
    if (part) {
      collected.push(separateFusedLegalSuffix(part));
    }
    const name = collected.join(" ");
    if (
      terminator ||
      LEGAL_SUFFIX.test(name) ||
      name.length > 180 ||
      collected.length >= 4
    ) {
      break;
    }
  }
  const candidate = collected.join(" ").replace(WHITESPACE, " ").trim();
  return plausibleName(candidate) ? candidate : null;
}

function readPresentationNames(region: string): string[] {
  const found: string[] = [];
  const collected: string[] = [];
  const lines = splitLines(region).slice(0, 8);

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      continue;
    }
    const terminator = CLAUSE_END.exec(line);
    const part = (terminator ? line.slice(0, terminator.index) : line)
      .trim()
      .replace(/[,;]+$/, "");

    let letterCount = 0;
    let upperCount = 0;
    for (const ch of part) {
      if (LETTER_RE.test(ch)) {
        letterCount += 1;
        if (UPPER_LETTER_RE.test(ch)) {
          upperCount += 1;
        }
      }
    }
    const displayBlock = letterCount > 0 && upperCount / letterCount >= 0.8;

    if (!displayBlock || part.length > 180) {
      collected.length = 0;
    } else {
      collected.push(separateFusedLegalSuffix(part));
      const value = collected.join(" ");
      if (plausibleName(value)) {
        found.push(value);
        collected.length = 0;
      } else if (collected.length >= 4 || value.length > 180) {
        collected.length = 0;
      }
    }

    if (terminator) {
      break;
    }
  }
  return found;
}

export function plausibleName(value: string): boolean {
  if (value.length < 4 || value.length > 180 || !LEGAL_SUFFIX.test(value)) {
    return false;
  }
  if (ARTICLES_PHRASE.test(value) || !isBusinessLine(value)) {
    return false;
  }
  const stem = value.replace(LEGAL_SUFFIX, "").trim();
  return ALNUM_RE.test(stem) && !PROSE_NOISE.test(value);
}

/**
 * Sanitize a document stem for safe cross-platform filenames.
 */
export function safeStem(name: string): string {
  let cleaned = "";
  for (const ch of name) {
    const code = ch.charCodeAt(0);
    cleaned += code < 32 || INVALID_FILENAME_CHARS.has(ch) ? " " : ch;
  }
  let value = cleaned.replace(WHITESPACE, " ").trim().replace(/[. ]+$/, "");
  if (!value) {
    throw new Error("Enter a verified company name.");
  }
  if (value.length > 140) {
    throw new Error("Shorten the output name to 140 characters or fewer.");
  }
  if (WINDOWS_RESERVED.test(value)) {
    value = `_${value}`;
  }
  return value;
}

/**
 * Allocate a collision-free filename using deterministic (1), (2) suffixes.
 */
export function allocateFilename(
  name: string,
  extension: string,
  existing: Iterable<string>,
  documentDate?: string | null,
): string {
  let stem = safeStem(name);
  if (!extension.startsWith(".") || !/^[a-z0-9]+$/i.test(extension.slice(1))) {
    throw new Error("Unsupported file extension.");
  }
  if (documentDate != null && !isDocumentDate(documentDate)) {
    throw new Error("Invalid document date.");
  }
  const occupied = new Set<string>();
  for (const item of existing) {
    occupied.add(item.toLowerCase());
  }
  if (documentDate && occupied.has((stem + extension).toLowerCase())) {
    stem += ` - ${documentDate}`;
  }
  for (let index = 0; index < 100_000; index += 1) {
    const proposal =
      index === 0 ? `${stem}${extension}` : `${stem} (${index})${extension}`;
    if (!occupied.has(proposal.toLowerCase())) {
      return proposal;
    }
  }
  throw new Error("Too many numbered filenames in the export batch.");
}
