import { spawnSync } from "node:child_process";
import { findClaude, type Host } from "./host";
import { SERVER_KEY } from "./clients";

/**
 * Claude Code owns ~/.claude.json (a large file it rewrites constantly), so we
 * never edit it ourselves. We ask `claude mcp add` to do it. That command takes
 * the header as an argument, so the token is visible in the process list for
 * the moment it runs; this is the one place the CLI cannot avoid that, and the
 * README says so.
 */

export type RunResult = {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
};

/** Runs a program directly (never through a shell). Injected so tests can see the exact argv. */
export type Runner = (file: string, args: readonly string[]) => RunResult;

export const CLAUDE_COMMAND_TIMEOUT_MS = 15_000;

export function realRunner(file: string, args: readonly string[]): RunResult {
  const result = spawnSync(file, [...args], {
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    timeout: CLAUDE_COMMAND_TIMEOUT_MS,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    ...(result.error ? { error: result.error } : {}),
  };
}

export type ClaudeCodeResult =
  | { status: "added" | "updated" }
  | { status: "missing_tool" | "failed"; detail: string };

export function scrubToken(text: string, token: string): string {
  return token ? text.split(token).join("pfl_live_…") : text;
}

/** argv for `claude mcp remove`; targets the user scope only. */
export function claudeRemoveArgs(): string[] {
  return ["mcp", "remove", "--scope", "user", SERVER_KEY];
}

/**
 * argv for `claude mcp add`. The name and URL come BEFORE `--header` because
 * `-H, --header <header...>` is variadic and would swallow trailing positionals.
 */
export function claudeAddArgs(mcpUrl: string, token: string): string[] {
  return [
    "mcp",
    "add",
    "--scope",
    "user",
    "--transport",
    "http",
    SERVER_KEY,
    mcpUrl,
    "--header",
    `Authorization: Bearer ${token}`,
  ];
}

/** `claude mcp add` exits 1 with this text when the name is already registered. */
const ALREADY_EXISTS = /already exists/i;

function failureReason(result: RunResult, token: string): string {
  return scrubToken(
    (result.error?.message || result.stderr || result.stdout || `exit code ${result.status}`).trim(),
    token
  );
}

/**
 * Registers Perfolio with Claude Code (user scope). It tries `add` first, so a
 * timeout or an unexpected CLI change never touches a working entry. Only when
 * `claude` says the name already exists do we remove it and add again (so a
 * rotated token replaces the old one); that step is not atomic, and if the
 * second add fails the previous entry is gone and we say so.
 */
export function installClaudeCode(
  mcpUrl: string,
  token: string,
  deps: { host: Host; run?: Runner }
): ClaudeCodeResult {
  const { host } = deps;
  const run = deps.run ?? realRunner;

  const claude = findClaude(host);
  if (!claude) {
    return {
      status: "missing_tool",
      detail: "the `claude` command was not found; use the one-line command on your Perfolio MCP settings page",
    };
  }
  // Node cannot launch a .cmd shim without a shell, and we never use a shell
  // with a token in the arguments.
  if (host.platform === "win32" && /\.(cmd|bat)$/i.test(claude)) {
    return {
      status: "missing_tool",
      detail: "Claude Code is installed as a .cmd shim that cannot be run safely from here; use the one-line command on your Perfolio MCP settings page",
    };
  }

  const first = run(claude, claudeAddArgs(mcpUrl, token));
  if (!first.error && first.status === 0) return { status: "added" };
  if (first.error || !ALREADY_EXISTS.test(`${first.stderr}\n${first.stdout}`)) {
    return { status: "failed", detail: `\`claude mcp add\` failed (${failureReason(first, token)})` };
  }

  const removed = run(claude, claudeRemoveArgs());
  if (removed.error || removed.status !== 0) {
    return {
      status: "failed",
      detail: `could not replace the existing entry (${failureReason(removed, token)}); it was left as it was`,
    };
  }
  const second = run(claude, claudeAddArgs(mcpUrl, token));
  if (second.error || second.status !== 0) {
    return {
      status: "failed",
      detail: `\`claude mcp add\` failed (${failureReason(second, token)}); the previous entry was removed, so run it again or use the command on your Perfolio MCP settings page`,
    };
  }
  return { status: "updated" };
}
