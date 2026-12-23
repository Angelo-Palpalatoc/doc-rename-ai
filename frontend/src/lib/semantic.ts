import { isBusinessLine, plausibleName } from "./rules";

// Small offline entity classifier. Combine issuer context, organization vocabulary
// and name shape. Only return verbatim spans anchored on the same page.
const ISSUER = /^(?:issuer|employer|provider|service provider|payee|manufacturer|exporter|organization|organisation|operated by|published by|prepared by|distributed by|trading as)[ \t]*(?:[:-][ \t]*|$)([^\r\n\f]*)$/i;
const INDUSTRY = /\b(?:holdings|industries|enterprises|logistics|trading|solutions|technologies|systems|construction|bank|foundation|university|hospital|clinic|pharmacy|foods|manufacturing|partners|group|services|cooperative)\.?$/i;
const RECIPIENT = /^(?:bill(?:ed)? to|ship to|sold to|deliver to|customer|buyer|client|recipient|attn|to)\b/i;
const PROSE = /\b(?:is|was|are|has|shall|will|hereby|from|for|by|your|our|terms|conditions|summary|details|list of|cost of|fee|fees)\b/i;

export function organizationCandidates(text: string, known: (name: string) => boolean): string[] {
  const names: string[] = [];
  for (const [pageIndex, page] of text.split("\f").entries()) {
    const lines = page.split(/[\r\n]+/).map(line => line.trim()).filter(Boolean);
    for (const [index, line] of lines.entries()) {
      if (RECIPIENT.test(line)) break;
      const role = ISSUER.exec(line);
      if (!role && (pageIndex !== 0 || index !== 0)) continue;
      const name = role ? role[1] || lines[index + 1] : line;
      if (!name || /[\r\n\f]/.test(name) || !isBusinessLine(name) || RECIPIENT.test(name) || PROSE.test(name)) continue;
      if (known(name)) {
        names.push(name);
        continue;
      }
      const words = name.split(/\s+/);
      if (words.length < 2 || words.length > 10) continue;
      const named = words.every(word => /^(?:[\p{Lu}\d]|&$|of$|and$|the$)/u.test(word));
      const score = (role ? 2 : 1) +
        (plausibleName(name) || INDUSTRY.test(name) ? 2 : 0) + Number(named);
      if (score >= 4) names.push(name);
    }
  }
  return names;
}
