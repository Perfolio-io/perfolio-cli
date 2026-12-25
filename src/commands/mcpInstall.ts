import * as fs from "node:fs";
import * as path from "node:path";
import type { ParsedArgs } from "../lib/args";
import { getBoolFlag, getFlag, getStringFlag } from "../lib/args";
import { resolveBaseUrlWithSource, resolveToken } from "../lib/context";
import { isValidTokenFormat } from "../lib/credentials";
import { ensureTrustedOrigin } from "../lib/origin";
import { mcpEndpoint } from "../lib/config";
import {
  assertRegularFile,
  atomicWritePrivateFile,
  ensurePrivateDirectory,
  fsyncDirectory,
  lstatIfPresent,
  secureMode,
  type AtomicWriteHooks,
} from "../lib/atomicFile";
import {
  CLIENTS,
  CLIENT_IDS,
  getClient,
  MCP_REMOTE_VERSION,
  SERVER_KEY,
  type ClientId,
  type McpServerEntry,
} from "../lib/clients";
import { installClaudeCode, type Runner } from "../lib/claudeCode";
import { realHost, ToolMissingError, type Host } from "../lib/host";
import { isInteractive, multiSelect } from "../lib/multiselect";
import { upsertCodexServer } from "../lib/toml";
import { error, info, style, success, warn } from "../lib/output";

export { SERVER_KEY };
export type { McpServerEntry };
export type SupportedClient = ClientId;

type ConfigSnapshot = {
  raw: Buffer;
  stats: fs.Stats;
};

export class McpConfigParseError extends Error {
  constructor(readonly filePath: string) {
    super(`${filePath} contains invalid JSON`);
    this.name = "McpConfigParseError";
  }
}

/** The file exists but cannot be edited without breaking it (e.g. TOML inline table). */
export class McpConfigConflictError extends Error {
  constructor(
    readonly filePath: string,
    readonly reason: string
  ) {
    super(`${filePath} ${reason}`);
    this.name = "McpConfigConflictError";
  }
}

/** Builds the standard remote-HTTP Perfolio entry (used by Cursor-style configs). */
export function buildServerEntry(mcpUrl: string, token: string): McpServerEntry {
  return {
    url: mcpUrl,
    headers: { Authorization: `Bearer ${token}` },
  };
}

/**
 * Pure, non-destructive merge: preserves every other server and top-level key,
 * and reports whether an existing "perfolio" entry was replaced.
 */
export function mergeMcpConfig(
  existing: unknown,
  serverEntry: McpServerEntry,
  key: string = SERVER_KEY,
  rootKey: string = "mcpServers"
): { config: Record<string, unknown>; replaced: boolean } {
  const base: Record<string, unknown> =
    existing && typeof existing === "object" && !Array.isArray(existing)
      ? { ...(existing as Record<string, unknown>) }
      : {};

  const existingServers = base[rootKey];
  const servers: Record<string, unknown> =
    existingServers && typeof existingServers === "object" && !Array.isArray(existingServers)
      ? { ...(existingServers as Record<string, unknown>) }
      : {};

  const replaced = key in servers;
  servers[key] = serverEntry;
  base[rootKey] = servers;
  return { config: base, replaced };
}

/** Resolves the on-disk config path for a client, or null if it has none on this OS. */
export function resolveClientConfigPath(
  client: SupportedClient,
  host: Host = realHost()
): string | null {
  const spec = getClient(client);
  if (!spec || spec.kind === "command") return null;
  return spec.configPath(host);
}

function sameSnapshot(left: fs.Stats, right: fs.Stats): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs
  );
}

function assertSnapshotUnchanged(filePath: string, snapshot: ConfigSnapshot): void {
  const current = lstatIfPresent(filePath);
  if (!current || !current.isFile() || !sameSnapshot(current, snapshot.stats)) {
    throw new Error(`config changed while it was being updated: ${filePath}`);
  }
}

function readPrivateSnapshot(filePath: string): ConfigSnapshot | null {
  ensurePrivateDirectory(path.dirname(filePath));
  const backupPath = `${filePath}.bak`;
  const stats = lstatIfPresent(filePath);
  const backupStats = lstatIfPresent(backupPath);

  if (!stats) {
    if (backupStats) {
      if (backupStats.isDirectory()) {
        throw new Error(`refusing backup directory ${backupPath}`);
      }
      // unlink removes a stale symlink itself; it never follows its target.
      fs.unlinkSync(backupPath);
      fsyncDirectory(path.dirname(filePath));
    }
    return null;
  }

  assertRegularFile(filePath, stats);
  secureMode(filePath, 0o600);
  if (backupStats) {
    assertRegularFile(backupPath, backupStats);
    secureMode(backupPath, 0o600);
  }

  const noFollow = fs.constants.O_NOFOLLOW ?? 0;
  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | noFollow);
  try {
    if (process.platform !== "win32") fs.fchmodSync(fd, 0o600);
    const raw = fs.readFileSync(fd);
    const securedStats = fs.fstatSync(fd);
    assertRegularFile(filePath, securedStats);
    return { raw, stats: securedStats };
  } finally {
    fs.closeSync(fd);
  }
}

export type InstallMcpConfigOptions = {
  force?: boolean;
  /** Key holding the server map; "mcpServers" unless a client says otherwise. */
  rootKey?: string;
  /** Test seams for simulating backup or destination write failures. */
  backupWriteHooks?: AtomicWriteHooks;
  destinationWriteHooks?: AtomicWriteHooks;
};

/**
 * Writes the private `.bak` and proves it holds exactly the snapshotted bytes.
 * Any failure aborts the install before the destination is touched: replacing a
 * config whose previous contents were not durably preserved is not recoverable.
 */
function writeVerifiedBackup(
  filePath: string,
  snapshot: ConfigSnapshot,
  hooks?: AtomicWriteHooks
): void {
  const backupPath = `${filePath}.bak`;
  try {
    atomicWritePrivateFile(backupPath, snapshot.raw, hooks);
    const noFollow = fs.constants.O_NOFOLLOW ?? 0;
    const fd = fs.openSync(backupPath, fs.constants.O_RDONLY | noFollow);
    try {
      assertRegularFile(backupPath, fs.fstatSync(fd));
      if (!fs.readFileSync(fd).equals(snapshot.raw)) {
        throw new Error("backup contents do not match the current config");
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch (cause) {
    throw new McpBackupError(filePath, cause);
  }
}

export class McpBackupError extends Error {
  constructor(readonly filePath: string, readonly reason: unknown) {
    super(
      `could not back up ${filePath} (${(reason as Error)?.message ?? String(reason)}); config left unchanged`
    );
    this.name = "McpBackupError";
  }
}

/** Turns the file's current text (null if absent) into the text to write. */
type Transform = (raw: string | null) => { text: string; replaced: boolean };

/**
 * The one safe path every bearer-bearing client config goes through, whatever
 * its format. The existing file is snapshotted to a private, atomically
 * replaced and read-back-verified `.bak` before the destination is changed; if
 * the backup cannot be written the destination is never touched. The
 * destination itself is replaced atomically (same-directory 0600 temp file,
 * fsync, rename, dir fsync). Files use 0600, the direct parent uses 0700, and
 * stale backups are removed when there is no current config.
 */
function installConfigFile(
  filePath: string,
  transform: Transform,
  options: InstallMcpConfigOptions
): { replaced: boolean } {
  const snapshot = readPrivateSnapshot(filePath);
  const { text, replaced } = transform(snapshot ? snapshot.raw.toString("utf8") : null);

  if (snapshot) {
    assertSnapshotUnchanged(filePath, snapshot);
    writeVerifiedBackup(filePath, snapshot, options.backupWriteHooks);
    assertSnapshotUnchanged(filePath, snapshot);
  } else if (lstatIfPresent(filePath)) {
    throw new Error(`config appeared while it was being created: ${filePath}`);
  }
  atomicWritePrivateFile(filePath, text, options.destinationWriteHooks);
  return { replaced };
}

/** Merge and durably replace one JSON client config. */
export function installMcpConfigFile(
  filePath: string,
  entry: McpServerEntry,
  forceOrOptions: boolean | InstallMcpConfigOptions = false
): { replaced: boolean } {
  const options: InstallMcpConfigOptions =
    typeof forceOrOptions === "boolean" ? { force: forceOrOptions } : forceOrOptions;
  return installConfigFile(
    filePath,
    (raw) => {
      let existing: unknown = null;
      let parseError = false;
      if (raw !== null && raw.trim()) {
        try {
          existing = JSON.parse(raw);
        } catch {
          parseError = true;
        }
      }
      if (parseError && !options.force) throw new McpConfigParseError(filePath);

      const { config, replaced } = mergeMcpConfig(
        parseError ? null : existing,
        entry,
        SERVER_KEY,
        options.rootKey ?? "mcpServers"
      );
      return { text: `${JSON.stringify(config, null, 2)}\n`, replaced };
    },
    options
  );
}

/** Edit Codex's config.toml through the same backup-and-atomic-write path. */
export function installCodexConfigFile(
  filePath: string,
  mcpUrl: string,
  token: string,
  options: InstallMcpConfigOptions = {}
): { replaced: boolean } {
  return installConfigFile(
    filePath,
    (raw) => {
      const result = upsertCodexServer(raw ?? "", SERVER_KEY, mcpUrl, token);
      if (!result.ok) throw new McpConfigConflictError(filePath, result.reason);
      return { text: result.text, replaced: result.replaced };
    },
    options
  );
}

export type ClientInstallStatus =
  | "added"
  | "updated"
  | "unsupported"
  | "missing_tool"
  | "invalid_json"
  | "conflict"
  | "failed";

export type ClientInstallResult = {
  client: SupportedClient;
  label: string;
  status: ClientInstallStatus;
  filePath: string | null;
  /** Human-readable failure detail; never contains the bearer token. */
  detail?: string;
  /** Extra line shown after a success (e.g. which bridge Claude Desktop uses). */
  note?: string;
  /** The file also holds other settings, so `--force` is not offered for it. */
  forceBlocked?: boolean;
};

export function clientLabel(client: SupportedClient): string {
  return getClient(client)?.label ?? client;
}

export function isSuccessfulInstall(result: ClientInstallResult): boolean {
  return result.status === "added" || result.status === "updated";
}

export type InstallCredentials = { mcpUrl: string; token: string };

export type InstallDependencies = {
  host?: Host;
  resolvePath?: (client: SupportedClient) => string | null;
  install?: typeof installMcpConfigFile;
  installToml?: typeof installCodexConfigFile;
  /** Runs `claude`; injected so tests can see the exact arguments. */
  run?: Runner;
};

/** Attempts every target independently and reports a result for each. */
export function installForClients(
  targets: readonly SupportedClient[],
  credentials: InstallCredentials,
  force: boolean,
  deps: InstallDependencies = {}
): ClientInstallResult[] {
  const host = deps.host ?? realHost();
  const resolvePath = deps.resolvePath ?? ((client) => resolveClientConfigPath(client, host));
  const install = deps.install ?? installMcpConfigFile;
  const installToml = deps.installToml ?? installCodexConfigFile;
  const { mcpUrl, token } = credentials;

  return targets.map((client): ClientInstallResult => {
    const spec = getClient(client);
    const label = clientLabel(client);
    if (!spec) return { client, label, status: "failed", filePath: null, detail: "unknown client" };

    if (spec.kind === "command") {
      const outcome = installClaudeCode(mcpUrl, token, { host, run: deps.run });
      if ("detail" in outcome) {
        return { client, label, status: outcome.status, filePath: null, detail: outcome.detail };
      }
      return { client, label, status: outcome.status, filePath: null, note: "user scope" };
    }

    const filePath = resolvePath(client);
    if (!filePath) {
      return {
        client,
        label,
        status: "unsupported",
        filePath: null,
        detail: `unsupported platform (${host.platform})`,
      };
    }
    try {
      if (spec.kind === "toml") {
        const { replaced } = installToml(filePath, mcpUrl, token, { force });
        return { client, label, status: replaced ? "updated" : "added", filePath };
      }
      const entry = spec.buildEntry(mcpUrl, token, host);
      // A settings file that also holds other preferences is never replaced
      // wholesale, even with --force: it may merely contain comments.
      const { replaced } = install(filePath, entry, {
        force: force && !spec.sharedSettings,
        rootKey: spec.rootKey,
      });
      return {
        client,
        label,
        status: replaced ? "updated" : "added",
        filePath,
        ...(client === "claude" ? { note: `bridged through mcp-remote@${MCP_REMOTE_VERSION}` } : {}),
      };
    } catch (cause) {
      if (cause instanceof McpConfigParseError) {
        return {
          client,
          label,
          status: "invalid_json",
          filePath,
          detail: "contains invalid JSON",
          ...("sharedSettings" in spec && spec.sharedSettings ? { forceBlocked: true } : {}),
        };
      }
      if (cause instanceof McpConfigConflictError) {
        return { client, label, status: "conflict", filePath, detail: cause.reason };
      }
      if (cause instanceof ToolMissingError) {
        return { client, label, status: "missing_tool", filePath, detail: cause.message };
      }
      return {
        client,
        label,
        status: "failed",
        filePath,
        detail: (cause as Error)?.message ?? String(cause),
      };
    }
  });
}

/** Exit status: success only when every requested client was configured. */
export function installExitCode(results: readonly ClientInstallResult[]): number {
  return results.length > 0 && results.every(isSuccessfulInstall) ? 0 : 1;
}

/** One summary line per client, plus a totals line. */
export function formatInstallSummary(results: readonly ClientInstallResult[]): string[] {
  const configured = results.filter(isSuccessfulInstall).length;
  const lines = [`Summary: ${configured} of ${results.length} client(s) configured.`];
  for (const result of results) {
    const outcome = isSuccessfulInstall(result)
      ? result.status
      : result.status === "unsupported" || result.status === "missing_tool"
        ? "skipped"
        : "FAILED";
    const where = result.filePath ? ` at ${result.filePath}` : "";
    const detail = !isSuccessfulInstall(result) && result.detail ? ` (${result.detail})` : "";
    lines.push(`  ${result.label}: ${outcome}${where}${detail}`);
  }
  return lines;
}

function reportClientResult(result: ClientInstallResult): void {
  const where = result.filePath ? ` ${style.dim(`→ ${result.filePath}`)}` : "";
  switch (result.status) {
    case "added":
    case "updated": {
      const verb = result.status === "updated" ? "Updated" : "Added";
      const note = result.note ? ` ${style.dim(`(${result.note})`)}` : "";
      success(`${result.label}: ${verb} the "${SERVER_KEY}" MCP server${where}${note}`);
      return;
    }
    case "unsupported":
      warn(`${result.label}: ${result.detail}; skipping.`);
      return;
    case "missing_tool":
      warn(`${result.label}: ${result.detail}.`);
      return;
    case "invalid_json":
      error(`${result.label}: ${result.filePath} contains invalid JSON; refusing to overwrite.`);
      info(
        style.dim(
          result.forceBlocked
            ? "This file also holds your other settings, so --force will not replace it. Fix the JSON (comments and trailing commas are not allowed here) and re-run."
            : "Fix or remove the file, or re-run with --force to replace it (a private .bak is kept)."
        )
      );
      return;
    case "conflict":
      error(`${result.label}: ${result.filePath} ${result.detail}; left unchanged.`);
      info(style.dim(`Add the "${SERVER_KEY}" server by hand (see your Perfolio MCP settings page), or remove that definition and re-run.`));
      return;
    case "failed":
      error(`${result.label}: failed${result.filePath ? ` to write ${result.filePath}` : ""} (${result.detail}).`);
      return;
  }
}

/** Parses a --client value ("all", or a comma/space list of ids and aliases). */
export function parseClientList(raw: string): { ids: ClientId[] } | { error: string } {
  const tokens = raw
    .split(/[\s,]+/)
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.includes("all")) return { ids: [...CLIENT_IDS] };

  const ids: ClientId[] = [];
  for (const token of tokens) {
    const spec = getClient(token);
    if (!spec) {
      return { error: `Unknown client "${token}". Valid: ${CLIENT_IDS.join(", ")}, all.` };
    }
    if (!ids.includes(spec.id)) ids.push(spec.id);
  }
  return ids.length > 0 ? { ids } : { error: "No clients specified." };
}

type TargetFlags =
  | { ids: ClientId[] }
  | { all: true }
  | { pick: true }
  | { exitCode: number };

/**
 * Reads --all / --client. `--all` (and `--client all`) means every tool found on
 * this machine, so a script is not failed, and no config is created, for tools
 * nobody installed; name a tool with `--client` to set it up regardless. With
 * neither flag the caller must ask (or refuse).
 */
function parseTargetFlags(args: ParsedArgs): TargetFlags {
  if (getBoolFlag(args, ["all"])) return { all: true };

  const raw = getFlag(args, ["client"]);
  if (raw === undefined) return { pick: true };
  const value = getStringFlag(args, ["client"]);
  if (!value) {
    error(`--client needs a value. Use one or more of: ${CLIENT_IDS.join(", ")}, or all.`);
    return { exitCode: 1 };
  }
  const parsed = parseClientList(value);
  if ("error" in parsed) {
    error(parsed.error);
    return { exitCode: 1 };
  }
  if (value.toLowerCase().split(/[\s,]+/).includes("all")) return { all: true };
  return { ids: parsed.ids };
}

/** Interactive multi-select; detected clients start ticked. null = cancelled. */
export async function pickTargets(host: Host): Promise<ClientId[] | null> {
  const items = CLIENTS.map((spec) => {
    const detected = spec.detect(host);
    return {
      id: spec.id,
      label: spec.label,
      hint: [detected ? "detected" : null, spec.hint ?? null].filter(Boolean).join(" · ") || undefined,
      checked: detected,
    };
  });
  const picked = await multiSelect({
    title: "Select the tools you use (Perfolio MCP will be added to each):",
    items,
  });
  return picked as ClientId[] | null;
}

/** Seams so tests never depend on the developer's real terminal or machine. */
export type RunMcpInstallDependencies = {
  host?: Host;
  run?: Runner;
  interactive?: () => boolean;
  pick?: (host: Host) => Promise<ClientId[] | null>;
};

/**
 * `pfl mcp install [--client cursor,codex,... | --all] [--force]`
 * Adds the Perfolio MCP server to one or more AI clients, reusing the token
 * from `pfl auth`. With no --client/--all it shows a picker on a terminal and
 * refuses otherwise (it never guesses where to put a token). Exits non-zero
 * unless every requested client was configured.
 */
export async function runMcpInstall(
  args: ParsedArgs,
  deps: RunMcpInstallDependencies = {}
): Promise<number> {
  const token = resolveToken(args);
  if (!token) {
    error("Not signed in. Run `pfl auth` first, then `pfl mcp install`.");
    return 1;
  }
  // The token is written into other programs' config files; a value that is not
  // a real Perfolio token must never reach them (it could inject keys or lines).
  if (!isValidTokenFormat(token)) {
    error("That doesn't look like a Perfolio token (expected pfl_live_<12 chars>_<32 chars>). Run `pfl auth` again.");
    return 1;
  }

  const flagged = parseTargetFlags(args);
  if ("exitCode" in flagged) return flagged.exitCode;
  if ("pick" in flagged && !(deps.interactive ?? isInteractive)()) {
    error("No interactive terminal. Pass --client <id,id,...> or --all.");
    info(style.dim(`Available: ${CLIENT_IDS.join(", ")}`));
    return 1;
  }

  const { url: baseUrl } = resolveBaseUrlWithSource(args);
  // The URL and the bearer token are copied into other programs' config files,
  // so a non-default origin needs an explicit yes.
  const trusted = await ensureTrustedOrigin(baseUrl, {
    action: "write it and your token into your AI clients' config",
    yes: getBoolFlag(args, ["yes", "y"]),
  });
  if (!trusted) return 1;

  const host = deps.host ?? realHost();
  let targets: ClientId[];
  if ("ids" in flagged) {
    targets = flagged.ids;
  } else if ("all" in flagged) {
    const found = CLIENTS.filter((spec) => spec.detect(host));
    if (found.length === 0) {
      error("No supported AI tools were found on this machine.");
      info(style.dim(`Name the ones you use instead: pfl mcp install --client cursor,codex (tools: ${CLIENT_IDS.join(", ")}).`));
      return 1;
    }
    targets = found.map((spec) => spec.id);
    const skipped = CLIENTS.filter((spec) => !found.includes(spec)).map((spec) => spec.label);
    if (skipped.length > 0) {
      info(style.dim(`Not found, so skipped: ${skipped.join(", ")}. Use --client to set one up anyway.`));
    }
  } else {
    const picked = await (deps.pick ?? pickTargets)(host);
    if (picked === null) {
      info("Cancelled. No changes made.");
      return 0;
    }
    if (picked.length === 0) {
      info("Nothing selected. No changes made.");
      return 0;
    }
    targets = picked;
  }

  if (targets.includes("claude-code")) {
    info(style.dim("Claude Code: the token is passed to `claude mcp add` as an argument, so it is briefly visible in the process list."));
  }

  const results = installForClients(
    targets,
    { mcpUrl: mcpEndpoint(baseUrl), token },
    getBoolFlag(args, ["force"]),
    { host, run: deps.run }
  );
  for (const result of results) reportClientResult(result);
  const exitCode = installExitCode(results);

  if (targets.length > 1) {
    info("");
    for (const line of formatInstallSummary(results)) info(line);
  }
  const configured = results.filter(isSuccessfulInstall);
  if (configured.length > 0) {
    info("");
    if (configured.some((result) => result.client === "vscode")) {
      info(style.dim("VS Code: in Copilot Chat, choose the Copilot harness so it reads this file."));
    }
    info(
      style.dim(
        exitCode === 0
          ? "Restart your AI clients (or reload MCP servers) to pick up the change."
          : "Some clients were configured; restart those to pick up the change, then fix the failures above and re-run."
      )
    );
  }
  return exitCode;
}
