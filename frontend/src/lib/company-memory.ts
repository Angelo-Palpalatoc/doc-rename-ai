import { normalizeCompanyName } from "./matcher";

const KEY = "docrename.verified-companies.v1";
const LIMIT = 500;

function valid(value: unknown): value is string {
  return typeof value === "string" && value.length <= 180 &&
    /[\p{L}\p{N}]/u.test(value) && !/\p{Cc}/u.test(value);
}

export function loadCompanies(): string[] {
  const raw = localStorage.getItem(KEY);
  if (raw === null) return [];
  const names: unknown = JSON.parse(raw);
  if (!Array.isArray(names) || names.length > LIMIT || !names.every(valid)) {
    throw new Error("Invalid saved company list.");
  }
  return names;
}

export function rememberCompany(value: string): string[] {
  const name = value.trim();
  if (!valid(name)) throw new Error("Invalid company name.");
  const key = normalizeCompanyName(name);
  const others = loadCompanies().filter(entry => normalizeCompanyName(entry) !== key);
  const names = [name, ...others].slice(0, LIMIT);
  localStorage.setItem(KEY, JSON.stringify(names));
  return names;
}

export function clearCompanies() {
  localStorage.removeItem(KEY);
}

export function confirmedCompany(form: FormData): string | null {
  const company = form.get("company");
  return form.has("confirmed") && typeof company === "string" ? company.trim() || null : null;
}
