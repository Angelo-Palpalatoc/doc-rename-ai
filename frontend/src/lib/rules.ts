const CERTIFY_ANCHOR = /this\s+is\s+to\s+certify\s+that\s*[:.,-]*\s*/gi;
const ARTICLES_ANCHOR =
  /articles\s+of\s+(?:incorporation|partnership)(?:\s+(?:and|&)\s+by[\s-]*laws)?\s+of\s*[:.,-]*\s*/gi;
const ARTICLES_HEADING =
  /^\s*articles\s+of\s+(?:incorporation|partnership)\s*(?:of\s*:?)?\s*$/im;
const FIRST_CLAUSE =
  /\bfirst\s*[:.\-]?\s*(?:that\s+)?(?:the\s+)?name\s+of\s+(?:(?:the|said)\s+)?(?:corporation|company|partnership)\s+(?:shall\s+be|is)\s*[:.\-]?\s*/gi;
const GIS_HEADING = /general\s+information\s+sheet/i;
const CORPORATE_NAME_FIELD = /^\s*(?:\d+[.)]\s*)?corporate\s+name\s*:?\s*/gim;
const PRESENTATION_ANCHOR =
  /know\s+all\s+(?:persons|men)\s+by\s+these\s+presents\s*:?\s*/gi;
const CERTIFICATE_HEADING =
  /certificate\s+of\s+(?:incorporation|registration|partnership)\b/i;
const SECRETARY_HEADING = /secretary[’']?s?\s+certificate\b/i;
const SECRETARY_ROLE = /\b(?:assistant\s+)?(?:corporate\s+)?secretary\s+of\s+/gi;
const SECRETARY_STATEMENT =
  /\b(?:do\s+hereby\s+certify|resolved|in\s+witness|subscribed)\b/i;
const COMPANY_ALIAS = /\(\s*(?:the\s+)?["'“”‘’]*(?:corporation|company)\b/i;
const CLAUSE_END =
  /\b(which|has been|is hereby|was registered|having complied|a corporation|a partnership|were duly|this example|this sample)\b/i;
const LEGAL_SUFFIX =
  /\b(incorporated|corporation|company|inc\.?|corp\.?|co\.?|limited|ltd\.?|partnership|opc|llc|llp)\s*$/i;
const PROSE_NOISE =
  /[!?;:]|\b(?:certificate|certifies|certify|submitted|issued|registered)\b/i;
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
    if (!line) {
      continue;
    }
    const terminator = CLAUSE_END.exec(line);
    const part = (terminator ? line.slice(0, terminator.index) : line)
      .trim()
      .replace(/[,;]+$/, "");
    if (part) {
      collected.push(part);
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
      collected.push(part);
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

function plausibleName(value: string): boolean {
  if (value.length < 4 || value.length > 180 || !LEGAL_SUFFIX.test(value)) {
    return false;
  }
  if (ARTICLES_PHRASE.test(value)) {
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
  existing: Iterable<string>
): string {
  const stem = safeStem(name);
  if (!extension.startsWith(".") || !/^[a-z0-9]+$/i.test(extension.slice(1))) {
    throw new Error("Unsupported file extension.");
  }
  const occupied = new Set<string>();
  for (const item of existing) {
    occupied.add(item.toLowerCase());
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
