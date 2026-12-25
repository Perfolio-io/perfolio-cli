import * as path from "node:path";
import { findClaude, resolveNpx, ToolMissingError, type Host } from "./host";

/**
 * The AI clients `pfl mcp install` can configure, and exactly how each one is
 * written. Every entry points at the remote MCP endpoint with the bearer token;
 * only the file, the key names and (for Claude Desktop) the transport differ.
 */

export const SERVER_KEY = "perfolio";

/**
 * The exact `mcp-remote` release Claude Desktop is bridged through. It receives
 * the token, so it is pinned (never a range, never `latest`) and bumped
 * deliberately: check `npm view mcp-remote@<version> dist.attestations` first.
 */
export const MCP_REMOTE_VERSION = "0.16.7";

/** Env var that carries the Authorization value to the mcp-remote bridge. */
export const CLAUDE_BRIDGE_ENV_VAR = "PERFOLIO_MCP_AUTH";

export type ClientId =
  | "cursor"
  | "claude"
  | "claude-code"
  | "codex"
  | "antigravity"
  | "vscode"
  | "windsurf"
  | "gemini";

export type McpServerEntry = Record<string, unknown>;

type SpecBase = {
  id: ClientId;
  label: string;
  /** Short note shown in the picker when the client was not detected. */
  hint?: string;
  /** Extra names accepted by `--client`. */
  aliases: readonly string[];
  detect(host: Host): boolean;
};

/** A JSON file holding `{ <rootKey>: { perfolio: <entry> } }`. */
export type JsonClientSpec = SpecBase & {
  kind: "json";
  rootKey: string;
  /**
   * The file also holds the user's other settings (not just MCP servers), so
   * `--force` must never replace it wholesale when it fails to parse; it may
   * simply contain comments or trailing commas.
   */
  sharedSettings?: boolean;
  /** null when this OS has no known location. */
  configPath(host: Host): string | null;
  buildEntry(mcpUrl: string, token: string, host: Host): McpServerEntry;
};

/** Codex: a TOML file edited in place. */
export type TomlClientSpec = SpecBase & {
  kind: "toml";
  configPath(host: Host): string | null;
};

/** Claude Code: configured through its own `claude mcp add`, no file of ours. */
export type CommandClientSpec = SpecBase & {
  kind: "command";
};

export type ClientSpec = JsonClientSpec | TomlClientSpec | CommandClientSpec;

function bearer(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}

function appData(host: Host): string {
  return host.env.APPDATA || path.join(host.home, "AppData", "Roaming");
}

/** Honors an absolute-or-relative override such as CODEX_HOME, else `~/<fallback>`. */
function homeDir(host: Host, envName: string, fallback: string): string {
  const override = host.env[envName]?.trim();
  return override ? path.resolve(override) : path.join(host.home, fallback);
}

export function claudeDesktopConfigPath(host: Host): string | null {
  if (host.platform === "darwin") {
    return path.join(host.home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
  }
  if (host.platform === "win32") {
    return path.join(appData(host), "Claude", "claude_desktop_config.json");
  }
  if (host.platform === "linux") {
    return path.join(host.home, ".config", "Claude", "claude_desktop_config.json");
  }
  return null;
}

/**
 * Antigravity moved its MCP config from ~/.gemini/antigravity/ to
 * ~/.gemini/config/ (vendor docs; a `.migrated` marker sits beside it). Use the
 * new location, unless only the old file exists, which means an older build
 * that still reads it.
 */
function antigravityConfigPath(host: Host): string {
  const modern = path.join(host.home, ".gemini", "config", "mcp_config.json");
  const legacy = path.join(host.home, ".gemini", "antigravity", "mcp_config.json");
  if (host.exists(path.dirname(modern))) return modern;
  return host.exists(legacy) ? legacy : modern;
}

function codexHome(host: Host): string {
  return homeDir(host, "CODEX_HOME", ".codex");
}

function copilotHome(host: Host): string {
  return homeDir(host, "COPILOT_HOME", ".copilot");
}

export const CLIENTS: readonly ClientSpec[] = [
  {
    id: "cursor",
    kind: "json",
    label: "Cursor",
    aliases: [],
    rootKey: "mcpServers",
    configPath: (host) => path.join(host.home, ".cursor", "mcp.json"),
    buildEntry: (mcpUrl, token) => ({ url: mcpUrl, headers: bearer(token) }),
    detect: (host) => host.exists(path.join(host.home, ".cursor")),
  },
  {
    id: "claude",
    kind: "json",
    label: "Claude Desktop",
    hint: "via mcp-remote bridge",
    aliases: ["claude-desktop"],
    rootKey: "mcpServers",
    sharedSettings: true,
    configPath: claudeDesktopConfigPath,
    /**
     * Claude Desktop only launches local (stdio) servers from this file, so
     * Perfolio is reached through the mcp-remote bridge. The Authorization
     * value travels in the child's environment and is referenced as
     * `${PERFOLIO_MCP_AUTH}`: that keeps the token out of the process list, and
     * the header argument has no spaces (Claude Desktop on Windows mangles
     * arguments that contain them; mcp-remote documents this exact form).
     */
    buildEntry: (mcpUrl, token, host) => {
      const npx = resolveNpx(host);
      if (!npx) {
        throw new ToolMissingError(
          "npx",
          "Node.js (npx) was not found; Claude Desktop needs it to run the mcp-remote bridge"
        );
      }
      return {
        command: npx,
        args: [
          "-y",
          `mcp-remote@${MCP_REMOTE_VERSION}`,
          mcpUrl,
          "--header",
          "Authorization:${" + CLAUDE_BRIDGE_ENV_VAR + "}",
        ],
        env: { [CLAUDE_BRIDGE_ENV_VAR]: `Bearer ${token}` },
      };
    },
    detect: (host) => {
      const file = claudeDesktopConfigPath(host);
      return file ? host.exists(path.dirname(file)) : false;
    },
  },
  {
    id: "claude-code",
    kind: "command",
    label: "Claude Code",
    hint: "runs `claude mcp add`",
    aliases: ["claudecode"],
    detect: (host) => findClaude(host) !== null,
  },
  {
    id: "codex",
    kind: "toml",
    label: "Codex",
    hint: "TOML config",
    aliases: [],
    configPath: (host) => path.join(codexHome(host), "config.toml"),
    detect: (host) => host.exists(codexHome(host)),
  },
  {
    id: "antigravity",
    kind: "json",
    label: "Google Antigravity",
    aliases: [],
    rootKey: "mcpServers",
    configPath: antigravityConfigPath,
    buildEntry: (mcpUrl, token) => ({ serverUrl: mcpUrl, headers: bearer(token) }),
    detect: (host) =>
      host.exists(path.join(host.home, ".gemini", "config")) ||
      host.exists(path.join(host.home, ".gemini", "antigravity")),
  },
  {
    id: "vscode",
    kind: "json",
    label: "VS Code / Copilot",
    hint: "Copilot harness",
    aliases: ["copilot"],
    rootKey: "mcpServers",
    configPath: (host) => path.join(copilotHome(host), "mcp-config.json"),
    buildEntry: (mcpUrl, token) => ({
      type: "http",
      url: mcpUrl,
      headers: bearer(token),
      tools: ["*"],
    }),
    // Only the Copilot home counts: a VS Code install on its own does not read
    // this file (its default harness uses a different one), so pre-ticking it
    // would report an install that does nothing.
    detect: (host) => host.exists(copilotHome(host)),
  },
  {
    id: "windsurf",
    kind: "json",
    label: "Windsurf",
    aliases: [],
    rootKey: "mcpServers",
    configPath: (host) => path.join(host.home, ".codeium", "windsurf", "mcp_config.json"),
    buildEntry: (mcpUrl, token) => ({ serverUrl: mcpUrl, headers: bearer(token) }),
    detect: (host) => host.exists(path.join(host.home, ".codeium", "windsurf")),
  },
  {
    id: "gemini",
    kind: "json",
    label: "Gemini CLI",
    aliases: ["gemini-cli"],
    rootKey: "mcpServers",
    sharedSettings: true,
    configPath: (host) => path.join(host.home, ".gemini", "settings.json"),
    buildEntry: (mcpUrl, token) => ({ httpUrl: mcpUrl, headers: bearer(token) }),
    detect: (host) =>
      host.exists(path.join(host.home, ".gemini", "settings.json")) || host.which("gemini") !== null,
  },
];

export const CLIENT_IDS: readonly ClientId[] = CLIENTS.map((spec) => spec.id);

/** Finds a client by id or alias (case-insensitive). */
export function getClient(name: string): ClientSpec | undefined {
  const wanted = name.trim().toLowerCase();
  return CLIENTS.find((spec) => spec.id === wanted || spec.aliases.includes(wanted));
}
