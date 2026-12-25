import { randomUUID } from "node:crypto";
import type { ParsedArgs } from "../lib/args";
import { getBoolFlag, getStringFlag } from "../lib/args";
import { resolveBaseUrl, resolveToken } from "../lib/context";
import { noteCustomOrigin } from "../lib/origin";
import { logEndpoint } from "../lib/config";
import { postJson } from "../lib/http";
import { readStdin } from "../lib/prompt";
import { error, info, stdout, style, success, warn } from "../lib/output";

type LogResponse = {
  ok?: boolean;
  id?: string | null;
  duplicate?: boolean;
  /** Held back by one of the user's source rules (Connections). Not a duplicate. */
  suppressed?: boolean;
  suppressed_by_rule?: { id: string; label: string } | null;
  review_url?: string;
  error?: string;
  reason?: string;
  message?: string;
};

const MAX_TEXT_LENGTH = 1000;

/**
 * The absolute URL of the card a capture created, opened in the inbox. The
 * server's review_url is a path; it is anchored on the origin the CLI talked to,
 * and `item` opens the new card rather than the whole inbox.
 */
export function logItemUrl(baseUrl: string, data: Pick<LogResponse, "id" | "review_url">): string {
  const path = new URL(data.review_url || "/inbox", baseUrl).pathname;
  const url = new URL(path, baseUrl);
  if (data.id) url.searchParams.set("item", data.id);
  return url.toString();
}

/** Resolves the log text from positionals, --message, or piped stdin. */
export async function resolveLogText(args: ParsedArgs): Promise<string> {
  const fromFlag = getStringFlag(args, ["message", "m"]);
  if (fromFlag) return fromFlag;

  const fromPositionals = args.positionals.join(" ").trim();
  if (fromPositionals) return fromPositionals;

  if (getBoolFlag(args, ["stdin"]) || !process.stdin.isTTY) {
    return (await readStdin()).trim();
  }
  return "";
}

/**
 * `pfl log "shipped X"`  — capture a win in ~3 seconds.
 * Flags: -m/--message, --force (bypass significance coaching), --at <iso>,
 * --json, --api-url, --token (discouraged; prefer `pfl auth` or PERFOLIO_TOKEN).
 */
export async function runLog(args: ParsedArgs): Promise<number> {
  const token = resolveToken(args);
  if (!token) {
    error("Not signed in. Run `pfl auth` first.");
    return 1;
  }

  const text = await resolveLogText(args);
  if (!text) {
    error('Nothing to log. Try: pfl log "Shipped the new billing pipeline"');
    return 1;
  }
  if (text.length > MAX_TEXT_LENGTH) {
    error(`That log is too long (${text.length} chars). Keep it under ${MAX_TEXT_LENGTH}.`);
    return 1;
  }

  const baseUrl = resolveBaseUrl(args);
  noteCustomOrigin(baseUrl);
  const body: Record<string, unknown> = {
    text,
    force: getBoolFlag(args, ["force"]),
    // Stable per-invocation id → a network retry is idempotent, not a dupe.
    request_id: randomUUID(),
  };
  const at = getStringFlag(args, ["at", "date"]);
  if (at) body.occurred_at = at;

  const res = await postJson<LogResponse>(logEndpoint(baseUrl), body, { token });
  const asJson = getBoolFlag(args, ["json"]);

  if (res.networkError) {
    if (asJson) stdout(JSON.stringify({ ok: false, error: res.networkError }));
    error(`Couldn't reach ${baseUrl} (${res.networkError}).`);
    return 1;
  }

  if (asJson && res.data) {
    stdout(JSON.stringify(res.data));
  }

  if (res.ok && res.data?.ok) {
    if (res.data.suppressed) {
      const rule = res.data.suppressed_by_rule?.label;
      if (!asJson) {
        warn(
          rule
            ? `Not added: ${rule} is stopped by one of your rules (Connections).`
            : "Not added: stopped by one of your rules (Connections)."
        );
      }
    } else if (res.data.duplicate) {
      if (!asJson) info(style.dim("Already logged (duplicate ignored)."));
    } else if (!asJson) {
      success("Logged. It's waiting in your review inbox.");
      info(style.dim(`Review & file it: ${logItemUrl(baseUrl, res.data)}`));
    }
    return 0;
  }

  // Error paths ---------------------------------------------------------------
  const serverMsg = res.data?.message || res.data?.error;

  if (res.status === 401 || res.status === 403) {
    if (!asJson) {
      error("Your token was rejected (invalid or revoked). Run `pfl auth` to re-authenticate.");
    }
    return 1;
  }

  if (res.status === 422 && res.data?.error === "low_signal") {
    if (!asJson) {
      warn(res.data.message || "That log looks low-signal for a promotion case.");
      info(style.dim('Rephrase with the impact, or force it with:  pfl log --force "…"'));
    }
    return 1;
  }

  if (res.status === 429) {
    if (!asJson) error("Daily log limit reached. Try again tomorrow.");
    return 1;
  }

  if (!asJson) {
    error(serverMsg ? `Failed to log: ${serverMsg}` : `Failed to log (HTTP ${res.status}).`);
  }
  return 1;
}
