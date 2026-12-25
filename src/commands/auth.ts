import type { ParsedArgs } from "../lib/args";
import { getBoolFlag, getStringFlag } from "../lib/args";
import { resolveBaseUrlWithSource, TOKEN_FLAG_WARNING } from "../lib/context";
import { ensureTrustedOrigin } from "../lib/origin";
import { mcpEndpoint } from "../lib/config";
import { writeSettings } from "../lib/settings";
import {
  clearToken,
  getToken,
  isValidTokenFormat,
  saveToken,
} from "../lib/credentials";
import { postJson } from "../lib/http";
import { readSecret } from "../lib/prompt";
import { error, info, maskToken, style, success, warn } from "../lib/output";

const TOKEN_HELP =
  "Create one at Settings → MCP in the Perfolio web app (it looks like pfl_live_…).";

/**
 * `pfl auth`                → prompt for and store a token.
 * `echo $T | pfl auth`      → store a token non-interactively (stdin).
 * `PERFOLIO_TOKEN=… pfl auth` → same, from the environment.
 * `pfl auth --logout`       → remove the stored token.
 * `pfl auth --status`       → show whether a token is stored (masked).
 * `--token <value>` still works but leaves the secret in shell history and in
 * the process list, so it prints a warning.
 */
export async function runAuth(args: ParsedArgs): Promise<number> {
  // Persist a custom API URL if provided, so later commands pick it up. The
  // token is not bound to an origin, so a non-default origin needs an explicit
  // yes before it is remembered.
  const apiUrlFlag = getStringFlag(args, ["api-url", "apiUrl"]);
  if (apiUrlFlag) {
    const { url: baseUrl } = resolveBaseUrlWithSource(args); // validates the flag
    const trusted = await ensureTrustedOrigin(baseUrl, {
      action: "save it as your API URL",
      yes: getBoolFlag(args, ["yes", "y"]),
    });
    if (!trusted) return 1;
    writeSettings({ apiBaseUrl: baseUrl });
  }

  if (getBoolFlag(args, ["logout", "clear"])) {
    clearToken();
    success("Signed out. Stored Perfolio token removed.");
    return 0;
  }

  if (getBoolFlag(args, ["status"])) {
    const existing = getToken();
    if (existing) {
      info(`Signed in. Token: ${style.dim(maskToken(existing))}`);
    } else {
      info("Not signed in. Run `pfl auth` to add a token.");
    }
    return 0;
  }

  // Resolve the token: --token flag → env → prompt (hidden on a TTY, one line
  // from stdin when piped).
  const tokenFlag = getStringFlag(args, ["token"]);
  if (tokenFlag) warn(TOKEN_FLAG_WARNING);
  let token = tokenFlag || (process.env.PERFOLIO_TOKEN?.trim() ?? "");

  if (!token) {
    info(`Paste your Perfolio token. ${style.dim(TOKEN_HELP)}`);
    token = (await readSecret(`${style.cyan("Token")}: `)).trim();
  }

  if (!token) {
    error("No token provided.");
    return 1;
  }

  if (!isValidTokenFormat(token)) {
    error("That doesn't look like a Perfolio token.");
    info(style.dim(`Expected format: pfl_live_<12 chars>_<32 chars>. ${TOKEN_HELP}`));
    return 1;
  }

  // Verify the token actually works, unless explicitly skipped.
  if (!getBoolFlag(args, ["no-verify"])) {
    const { url: baseUrl } = resolveBaseUrlWithSource(args);
    const trusted = await ensureTrustedOrigin(baseUrl, {
      action: "send your token there to verify it",
      yes: getBoolFlag(args, ["yes", "y"]),
    });
    if (!trusted) return 1;
    const res = await postJson(
      mcpEndpoint(baseUrl),
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { token, retries: 1 }
    );

    if (res.status === 401 || res.status === 403) {
      error("That token was rejected by the server (invalid or revoked).");
      info(style.dim("Generate a fresh token in Settings → MCP and try again."));
      return 1;
    }
    if (res.networkError) {
      warn(`Couldn't reach ${baseUrl} to verify the token (${res.networkError}).`);
      warn("Saving it anyway. Re-run `pfl auth` if it turns out to be wrong.");
    } else if (!res.ok) {
      warn(`Unexpected response verifying the token (HTTP ${res.status}). Saving it anyway.`);
    }
  }

  const backend = saveToken(token);
  const where =
    backend === "keychain"
      ? "your OS keychain"
      : "a private file in ~/.config/perfolio (permissions 0600)";
  success(`Signed in. Token stored securely in ${where}.`);
  info(style.dim("Next: run `pfl mcp install` to connect your AI agent, or `pfl log \"...\"` to capture a win."));
  return 0;
}
