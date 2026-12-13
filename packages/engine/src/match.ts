import type { Match } from "./types.ts";

const escapeRegex = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
const glob = (s: string) => escapeRegex(s).replace(/\*/g, ".*");

export interface ParsedUrl {
  host: string;
  path: string;
}

/** Host (no port, lowercase) and path (no query or fragment). Null for URLs that cannot be parsed. */
export function parseUrl(url: string): ParsedUrl | null {
  try {
    const u = new URL(url);
    return { host: u.hostname.toLowerCase().replace(/\.$/, ""), path: u.pathname || "/" };
  } catch {
    return null;
  }
}

/**
 * Site pattern: `domain[/path]`.
 * - The domain matches itself and all subdomains.
 * - The path is a prefix.
 * - `*` matches any run of characters; `*` alone matches every page.
 * - Scheme, port, query and fragment are ignored.
 */
export function siteMatches(pattern: string, url: ParsedUrl): boolean {
  const p = pattern.trim().toLowerCase().replace(/^[a-z]+:\/\//, "");
  if (p === "*") return true;
  const slash = p.indexOf("/");
  const hostPattern = slash === -1 ? p : p.slice(0, slash);
  const pathPattern = slash === -1 ? "" : p.slice(slash);

  const hostOk = hostPattern.includes("*")
    ? new RegExp(`^(?:.*\\.)?${glob(hostPattern)}$`).test(url.host)
    : url.host === hostPattern || url.host.endsWith(`.${hostPattern}`);
  if (!hostOk) return false;
  if (!pathPattern || pathPattern === "/") return true;
  return new RegExp(`^${glob(pathPattern)}`, "i").test(url.path);
}

/** (any site or any keyword) and no except. */
export function matches(match: Match, url: string, title = ""): boolean {
  const parsed = parseUrl(url);
  if (!parsed) return false;
  if (match.except?.some((p) => siteMatches(p, parsed))) return false;
  if (match.sites?.some((p) => siteMatches(p, parsed))) return true;
  if (match.keywords?.length) {
    const haystack = `${url}\n${title}`.toLowerCase();
    return match.keywords.some((k) => haystack.includes(k.toLowerCase()));
  }
  return false;
}
