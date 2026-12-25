import { resolveApiBaseUrl } from "./config";
import { getToken } from "./credentials";
import { warn } from "./output";
import { readSettings } from "./settings";
import type { ParsedArgs } from "./args";
import { getStringFlag } from "./args";

export type ResolvedBaseUrl = { url: string; source: "flag" | "env" | "stored" | "default" };

/**
 * Resolves the API base URL for a command run, applying precedence:
 *   --api-url flag > PERFOLIO_API_URL env > stored settings > default.
 * Throws a friendly error only when an explicit flag is malformed. An env or
 * stored value that is not usable (for example plain http to a remote host) is
 * ignored with a warning rather than silently, so nobody believes a command
 * ran against the host they configured.
 */
export function resolveBaseUrlWithSource(args: ParsedArgs): ResolvedBaseUrl {
  const flag = getStringFlag(args, ["api-url", "apiUrl"]);
  const env = process.env.PERFOLIO_API_URL;
  const stored = readSettings().apiBaseUrl;
  const { url, source } = resolveApiBaseUrl({ flag, env, stored });
  if (!url) {
    throw new Error(
      source === "flag"
        ? `Invalid --api-url value: "${flag}". Use an https:// URL (http:// is accepted only for localhost), e.g. https://perfolio.io`
        : "Could not resolve a valid Perfolio API URL."
    );
  }
  if (flag === undefined) {
    if (env?.trim() && source !== "env") {
      warn("Ignoring PERFOLIO_API_URL: it must be an https:// URL (http:// is accepted only for localhost).");
    }
    if (stored && source === "default") {
      warn("Ignoring the stored API URL: it must be an https:// URL (http:// is accepted only for localhost).");
    }
  }
  return { url, source };
}

export function resolveBaseUrl(args: ParsedArgs): string {
  return resolveBaseUrlWithSource(args).url;
}

export const TOKEN_FLAG_WARNING =
  "--token puts the secret in your shell history and process list. Prefer the hidden prompt in `pfl auth`, " +
  "`echo \"$PERFOLIO_TOKEN\" | pfl auth`, or the PERFOLIO_TOKEN environment variable.";

/**
 * The token for a command run: an explicit `--token` flag (still honoured for
 * existing scripts, with a warning because argv is visible to other local
 * users and lands in shell history), otherwise PERFOLIO_TOKEN or the stored
 * credential.
 */
export function resolveToken(args: ParsedArgs): string | null {
  const flag = getStringFlag(args, ["token"]);
  if (flag) {
    warn(TOKEN_FLAG_WARNING);
    return flag;
  }
  return getToken();
}
