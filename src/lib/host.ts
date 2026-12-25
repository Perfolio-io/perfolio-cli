import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/**
 * Everything the installer needs to know about the machine it runs on. Path
 * resolvers, detectors and entry builders take a `Host` instead of reading
 * `os`/`process` directly, so tests can describe any OS and home directory
 * without touching the real one.
 */
export type Host = {
  home: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** The Node binary running this CLI; `npx` normally sits beside it. */
  execPath: string;
  exists(candidate: string): boolean;
  /** Absolute path of an executable found on PATH, or null. */
  which(binary: string): string | null;
};

function existsSafe(candidate: string): boolean {
  try {
    return fs.existsSync(candidate);
  } catch {
    return false;
  }
}

function whichOnPath(binary: string, platform: NodeJS.Platform): string | null {
  const finder = platform === "win32" ? "where" : "which";
  try {
    const found = execFileSync(finder, [binary], {
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    })
      .toString("utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && existsSafe(line));
    // On Windows `where` also lists the extensionless shell script, which
    // cannot be launched without a shell. Return only a real .cmd/.exe, so a
    // script-only result falls through to the caller's fallbacks rather than
    // handing back something that cannot be started.
    if (platform === "win32") {
      return found.find((line) => /\.(cmd|exe)$/i.test(line)) ?? null;
    }
    return found[0] ?? null;
  } catch {
    return null;
  }
}

export function realHost(): Host {
  return {
    home: os.homedir(),
    platform: process.platform,
    env: process.env,
    execPath: process.execPath,
    exists: existsSafe,
    which: (binary) => whichOnPath(binary, process.platform),
  };
}

/** Thrown by an entry builder or installer when a tool it needs is missing. */
export class ToolMissingError extends Error {
  constructor(
    readonly tool: "npx" | "claude",
    message: string
  ) {
    super(message);
    this.name = "ToolMissingError";
  }
}

/**
 * Absolute path to `npx`. Claude Desktop is a GUI app that does not inherit the
 * shell PATH, so a bare "npx" often fails to launch; an absolute path is far
 * more reliable. Prefers the one beside the Node running this CLI.
 */
export function resolveNpx(host: Host): string | null {
  const onPath = host.which("npx");
  if (onPath) return onPath;

  const npxName = host.platform === "win32" ? "npx.cmd" : "npx";
  const candidates =
    host.platform === "win32"
      ? [
          path.join(path.dirname(host.execPath), npxName),
          path.join(host.env.ProgramFiles || "C:/Program Files", "nodejs", npxName),
        ]
      : [
          path.join(path.dirname(host.execPath), npxName),
          "/opt/homebrew/bin/npx",
          "/usr/local/bin/npx",
          "/usr/bin/npx",
        ];
  return candidates.find((candidate) => host.exists(candidate)) ?? null;
}

/** Absolute path to the Claude Code CLI, or null when it is not installed. */
export function findClaude(host: Host): string | null {
  const onPath = host.which("claude");
  if (onPath) return onPath;

  const exe = host.platform === "win32" ? "claude.exe" : "claude";
  const candidates = [
    path.join(host.home, ".local", "bin", exe),
    path.join(host.home, ".claude", "local", exe),
    ...(host.platform === "win32" ? [] : ["/opt/homebrew/bin/claude", "/usr/local/bin/claude"]),
  ];
  return candidates.find((candidate) => host.exists(candidate)) ?? null;
}
