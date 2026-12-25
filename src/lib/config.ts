import * as os from "node:os";
import * as path from "node:path";

export const DEFAULT_API_BASE_URL = "https://perfolio.io";

/**
 * True for hosts that can only be reached from this machine: `localhost` (and
 * `*.localhost`), the IPv4 loopback block 127.0.0.0/8, and `[::1]`. Plain
 * `http:` is accepted for these and nothing else.
 */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "[::1]") return true;
  const octets = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  return Boolean(octets && octets[1] === "127" && octets.slice(1).every((part) => Number(part) <= 255));
}
/**
 * Normalizes a base URL: trims, strips a trailing slash, and validates it is a
 * real origin. `https:` is accepted anywhere; `http:` only for loopback hosts,
 * because the bearer token is sent on every request and must never travel in
 * cleartext over a network. Returns null for anything invalid so callers can
 * fail with a clear message rather than sending requests into the void.
 */
export function normalizeBaseUrl(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol === "http:") {
    if (!isLoopbackHost(url.hostname)) return null;
  } else if (url.protocol !== "https:") {
    return null;
  }
  // Rebuild from origin so query strings / paths / trailing slashes can't leak in.
  return url.origin;
}

/**
 * Pure precedence resolver: explicit flag > env var > stored config > default.
 * Invalid values are skipped rather than throwing, except an explicitly-passed
 * flag, which is a user typo worth surfacing (returns null to signal that).
 */
export function resolveApiBaseUrl(sources: {
  flag?: string;
  env?: string;
  stored?: string;
}): { url: string | null; source: "flag" | "env" | "stored" | "default" } {
  if (sources.flag !== undefined) {
    return { url: normalizeBaseUrl(sources.flag), source: "flag" };
  }
  const fromEnv = normalizeBaseUrl(sources.env);
  if (fromEnv) return { url: fromEnv, source: "env" };
  const fromStored = normalizeBaseUrl(sources.stored);
  if (fromStored) return { url: fromStored, source: "stored" };
  return { url: DEFAULT_API_BASE_URL, source: "default" };
}

/** True when `baseUrl` is exactly the canonical Perfolio origin. */
export function isDefaultOrigin(baseUrl: string): boolean {
  return baseUrl === DEFAULT_API_BASE_URL;
}
/** Directory where the CLI stores its config + file-fallback credentials. */
export function configDir(): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  if (xdg && xdg.trim()) return path.join(xdg.trim(), "perfolio");
  return path.join(os.homedir(), ".config", "perfolio");
}

export function logEndpoint(baseUrl: string): string {
  return `${baseUrl}/api/log`;
}

export function mcpEndpoint(baseUrl: string): string {
  return `${baseUrl}/api/mcp`;
}
