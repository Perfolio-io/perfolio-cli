import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { atomicWritePrivateFile, ensurePrivateDirectory } from "./atomicFile";
import { configDir } from "./config";

/**
 * Credential storage for the `pfl_live_` bearer token.
 *
 * Preference order for writing:
 *   1. OS keychain (macOS `security`, Linux `secret-tool`) — never touches disk
 *      in plaintext.
 *   2. A `0600` file at <configDir>/credentials.json as a universal fallback
 *      (Windows, headless Linux, or when a keychain helper is unavailable).
 *
 * Every keychain interaction is wrapped so a missing/locked helper degrades to
 * the file fallback instead of crashing the CLI.
 */

const SERVICE = "perfolio-cli";
const ACCOUNT = "default";

export type CredentialBackend = "keychain" | "file";

const TOKEN_RE = /^pfl_live_[0-9a-z]{12}_[0-9a-z]{32}$/;

export function isValidTokenFormat(token: string): boolean {
  return TOKEN_RE.test((token || "").trim());
}

function credentialsFilePath(): string {
  return path.join(configDir(), "credentials.json");
}

// ---------------------------------------------------------------------------
// macOS keychain (via /usr/bin/security)
// ---------------------------------------------------------------------------

function macKeychainAvailable(): boolean {
  return process.platform === "darwin" && fs.existsSync("/usr/bin/security");
}

/** argv for `security`: interactive mode, so the secret travels on stdin and never in argv. */
export const MAC_SECURITY_INTERACTIVE_ARGS: readonly string[] = ["-i"];
/**
 * The command fed to `security -i` on stdin. A process's arguments are visible
 * to other local users (`ps`), so `-w <token>` must not be on the command line.
 * The tokenizer in interactive mode splits on whitespace and honours quotes, so
 * only a token made purely of the characters a real `pfl_live_` token contains
 * is ever interpolated; anything else returns null (callers fall back to the
 * 0600 file).
 */
export function macSecurityAddCommand(token: string): string | null {
  if (!TOKEN_RE.test(token)) return null;
  // -U updates the item if it already exists instead of erroring.
  return `add-generic-password -a ${ACCOUNT} -s ${SERVICE} -U -w ${token}\n`;
}
function macSet(token: string): boolean {
  const command = macSecurityAddCommand(token);
  if (!command) return false;
  try {
    execFileSync("/usr/bin/security", [...MAC_SECURITY_INTERACTIVE_ARGS], {
      input: command,
      stdio: ["pipe", "ignore", "ignore"],
    });
    // `security -i` can exit 0 after a failed command, so confirm the item is
    // really there before the file copy is discarded.
    return macGet() === token;
  } catch {
    return false;
  }
}
function macGet(): string | null {
  try {
    const out = execFileSync(
      "/usr/bin/security",
      ["find-generic-password", "-a", ACCOUNT, "-s", SERVICE, "-w"],
      { stdio: ["ignore", "pipe", "ignore"] }
    )
      .toString("utf8")
      .trim();
    return out || null;
  } catch {
    return null;
  }
}

function macDelete(): void {
  try {
    execFileSync(
      "/usr/bin/security",
      ["delete-generic-password", "-a", ACCOUNT, "-s", SERVICE],
      { stdio: ["ignore", "ignore", "ignore"] }
    );
  } catch {
    // Not present / already gone — fine.
  }
}

// ---------------------------------------------------------------------------
// Linux keychain (via secret-tool, if installed)
// ---------------------------------------------------------------------------

function linuxSecretToolAvailable(): boolean {
  if (process.platform !== "linux") return false;
  try {
    execFileSync("secret-tool", ["--version"], {
      stdio: ["ignore", "ignore", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
}

function linuxSet(token: string): boolean {
  try {
    execFileSync(
      "secret-tool",
      ["store", "--label", "Perfolio CLI", "service", SERVICE, "account", ACCOUNT],
      { input: token, stdio: ["pipe", "ignore", "ignore"] }
    );
    return true;
  } catch {
    return false;
  }
}

function linuxGet(): string | null {
  try {
    const out = execFileSync(
      "secret-tool",
      ["lookup", "service", SERVICE, "account", ACCOUNT],
      { stdio: ["ignore", "pipe", "ignore"] }
    )
      .toString("utf8")
      .trim();
    return out || null;
  } catch {
    return null;
  }
}

function linuxDelete(): void {
  try {
    execFileSync("secret-tool", ["clear", "service", SERVICE, "account", ACCOUNT], {
      stdio: ["ignore", "ignore", "ignore"],
    });
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// File fallback (0600)
// ---------------------------------------------------------------------------

function fileSet(token: string): void {
  ensurePrivateDirectory(configDir());
  // Atomic 0600 replacement: a crash mid-write can never leave a truncated
  // credentials file, and the token is never briefly world-readable.
  atomicWritePrivateFile(credentialsFilePath(), JSON.stringify({ token }, null, 2));
}

function fileGet(): string | null {
  try {
    const raw = fs.readFileSync(credentialsFilePath(), "utf8");
    const parsed = JSON.parse(raw) as { token?: unknown };
    return typeof parsed.token === "string" && parsed.token ? parsed.token : null;
  } catch {
    return null;
  }
}

function fileDelete(): void {
  try {
    fs.rmSync(credentialsFilePath(), { force: true });
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function saveToken(token: string): CredentialBackend {
  const value = token.trim();
  if (macKeychainAvailable() && macSet(value)) {
    // Remove any stale file copy so there's a single source of truth.
    fileDelete();
    return "keychain";
  }
  if (linuxSecretToolAvailable() && linuxSet(value)) {
    fileDelete();
    return "keychain";
  }
  fileSet(value);
  return "file";
}

export function getToken(): string | null {
  // An explicit env override always wins — handy for CI and scripting.
  const envToken = process.env.PERFOLIO_TOKEN;
  if (envToken && envToken.trim()) return envToken.trim();

  if (macKeychainAvailable()) {
    const t = macGet();
    if (t) return t;
  }
  if (linuxSecretToolAvailable()) {
    const t = linuxGet();
    if (t) return t;
  }
  return fileGet();
}

export function clearToken(): void {
  if (macKeychainAvailable()) macDelete();
  if (linuxSecretToolAvailable()) linuxDelete();
  fileDelete();
}
