import * as fs from "node:fs";
import * as path from "node:path";
import { atomicWritePrivateFile, ensurePrivateDirectory } from "./atomicFile";
import { configDir } from "./config";

/** Non-secret CLI settings (the API base URL). Secrets live in credentials. */
export type Settings = {
  apiBaseUrl?: string;
};

function settingsPath(): string {
  return path.join(configDir(), "config.json");
}

export function readSettings(): Settings {
  try {
    const raw = fs.readFileSync(settingsPath(), "utf8");
    const parsed = JSON.parse(raw) as Settings;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function writeSettings(patch: Partial<Settings>): void {
  ensurePrivateDirectory(configDir());
  const next = { ...readSettings(), ...patch };
  atomicWritePrivateFile(settingsPath(), JSON.stringify(next, null, 2));
}
