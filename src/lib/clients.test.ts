import { test } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import {
  CLAUDE_BRIDGE_ENV_VAR,
  CLIENTS,
  CLIENT_IDS,
  MCP_REMOTE_VERSION,
  getClient,
  type JsonClientSpec,
} from "./clients";
import { ToolMissingError, resolveNpx, type Host } from "./host";

const URL = "https://perfolio.io/api/mcp";
const TOKEN = "pfl_live_abcdefghijkl_0123456789abcdefghijklmnopqrstuv";

function fakeHost(overrides: Partial<Host> & { present?: string[]; binaries?: Record<string, string> } = {}): Host {
  const present = new Set(overrides.present ?? []);
  const binaries = overrides.binaries ?? {};
  return {
    home: "/home/dev",
    platform: "linux",
    env: {},
    execPath: "/usr/bin/node",
    exists: (candidate) => present.has(candidate),
    which: (binary) => binaries[binary] ?? null,
    ...overrides,
  };
}

function json(id: string): JsonClientSpec {
  const spec = getClient(id);
  assert.ok(spec && spec.kind === "json", `${id} should be a JSON client`);
  return spec as JsonClientSpec;
}

test("every client has a unique id and no alias collides with another id or alias", () => {
  const names = CLIENTS.flatMap((spec) => [spec.id, ...spec.aliases]);
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual([...CLIENT_IDS], CLIENTS.map((spec) => spec.id));
});

test("aliases resolve to their client", () => {
  assert.equal(getClient("copilot")?.id, "vscode");
  assert.equal(getClient("Claude-Desktop")?.id, "claude");
  assert.equal(getClient("gemini-cli")?.id, "gemini");
  assert.equal(getClient("nope"), undefined);
});

test("config files and entry shapes match each client's documented format", () => {
  const host = fakeHost();
  const bearer = { Authorization: `Bearer ${TOKEN}` };

  assert.equal(json("cursor").configPath(host), path.join("/home/dev", ".cursor", "mcp.json"));
  assert.deepEqual(json("cursor").buildEntry(URL, TOKEN, host), { url: URL, headers: bearer });

  assert.equal(json("antigravity").configPath(host), path.join("/home/dev", ".gemini", "config", "mcp_config.json"));
  assert.deepEqual(json("antigravity").buildEntry(URL, TOKEN, host), { serverUrl: URL, headers: bearer });

  assert.equal(json("windsurf").configPath(host), path.join("/home/dev", ".codeium", "windsurf", "mcp_config.json"));
  assert.deepEqual(json("windsurf").buildEntry(URL, TOKEN, host), { serverUrl: URL, headers: bearer });

  assert.equal(json("gemini").configPath(host), path.join("/home/dev", ".gemini", "settings.json"));
  assert.deepEqual(json("gemini").buildEntry(URL, TOKEN, host), { httpUrl: URL, headers: bearer });

  assert.equal(json("vscode").configPath(host), path.join("/home/dev", ".copilot", "mcp-config.json"));
  assert.deepEqual(json("vscode").buildEntry(URL, TOKEN, host), {
    type: "http",
    url: URL,
    headers: bearer,
    tools: ["*"],
  });
});

test("COPILOT_HOME and CODEX_HOME relocate their config files", () => {
  const host = fakeHost({ env: { COPILOT_HOME: "/custom/copilot", CODEX_HOME: "/custom/codex" } });
  assert.equal(json("vscode").configPath(host), path.join("/custom/copilot", "mcp-config.json"));
  const codex = getClient("codex");
  assert.ok(codex && codex.kind === "toml");
  assert.equal(codex.configPath(host), path.join("/custom/codex", "config.toml"));
  assert.equal(codex.configPath(fakeHost()), path.join("/home/dev", ".codex", "config.toml"));
  // A blank override is ignored rather than resolving to the working directory.
  assert.equal(codex.configPath(fakeHost({ env: { CODEX_HOME: "  " } })), path.join("/home/dev", ".codex", "config.toml"));
});

test("Claude Desktop's file depends on the OS and is absent on unknown ones", () => {
  const spec = json("claude");
  assert.equal(
    spec.configPath(fakeHost({ platform: "darwin", home: "/Users/dev" })),
    path.join("/Users/dev", "Library", "Application Support", "Claude", "claude_desktop_config.json")
  );
  assert.equal(
    spec.configPath(fakeHost({ platform: "linux" })),
    path.join("/home/dev", ".config", "Claude", "claude_desktop_config.json")
  );
  assert.equal(
    spec.configPath(fakeHost({ platform: "win32", env: { APPDATA: "C:\\Users\\dev\\AppData\\Roaming" } })),
    path.join("C:\\Users\\dev\\AppData\\Roaming", "Claude", "claude_desktop_config.json")
  );
  assert.equal(spec.configPath(fakeHost({ platform: "freebsd" })), null);
});

test("Claude Desktop is bridged through a pinned mcp-remote with the token only in env", () => {
  const entry = json("claude").buildEntry(URL, TOKEN, fakeHost({ binaries: { npx: "/usr/local/bin/npx" } }));
  const args = entry.args as string[];

  assert.equal(entry.command, "/usr/local/bin/npx");
  assert.match(MCP_REMOTE_VERSION, /^\d+\.\d+\.\d+$/);
  assert.ok(args.includes(`mcp-remote@${MCP_REMOTE_VERSION}`));
  assert.ok(args.every((arg) => !/^mcp-remote(@(latest|\^|~|\*))?$/.test(arg)), "must not be unpinned");
  assert.equal(args[args.indexOf(URL) - 1], `mcp-remote@${MCP_REMOTE_VERSION}`);

  // The token never appears in the process arguments, and the header argument
  // has no spaces (Claude Desktop on Windows mangles arguments that contain them).
  assert.equal(args.join(" ").includes(TOKEN), false);
  const header = args[args.indexOf("--header") + 1];
  assert.equal(header, "Authorization:${" + CLAUDE_BRIDGE_ENV_VAR + "}");
  assert.equal(/\s/.test(header), false);
  assert.deepEqual(entry.env, { [CLAUDE_BRIDGE_ENV_VAR]: `Bearer ${TOKEN}` });
});

test("Claude Desktop reports a missing npx instead of writing a broken entry", () => {
  assert.throws(
    () => json("claude").buildEntry(URL, TOKEN, fakeHost()),
    (error: unknown) => error instanceof ToolMissingError && error.tool === "npx"
  );
});

test("resolveNpx prefers PATH, then the npx beside this Node, then well-known locations", () => {
  assert.equal(resolveNpx(fakeHost({ binaries: { npx: "/on/path/npx" } })), "/on/path/npx");
  assert.equal(
    resolveNpx(fakeHost({ execPath: "/opt/node/bin/node", present: ["/opt/node/bin/npx"] })),
    "/opt/node/bin/npx"
  );
  assert.equal(resolveNpx(fakeHost({ present: ["/opt/homebrew/bin/npx"] })), "/opt/homebrew/bin/npx");
  assert.equal(resolveNpx(fakeHost()), null);
});

test("detection looks only at each client's own footprint", () => {
  const host = fakeHost({ present: [path.join("/home/dev", ".cursor"), path.join("/home/dev", ".gemini", "config")] });
  const detected = CLIENTS.filter((spec) => spec.detect(host)).map((spec) => spec.id);
  assert.deepEqual(detected, ["cursor", "antigravity"]);
  // Gemini CLI is not "detected" just because Antigravity shares ~/.gemini.
  assert.equal(getClient("gemini")?.detect(host), false);
});

test("VS Code alone is not detected for the Copilot-harness file we write", () => {
  const vscodeOnly = fakeHost({
    platform: "darwin",
    home: "/Users/dev",
    present: [path.join("/Users/dev", "Library", "Application Support", "Code")],
  });
  assert.equal(getClient("vscode")?.detect(vscodeOnly), false);
  assert.equal(getClient("vscode")?.detect(fakeHost({ present: [path.join("/home/dev", ".copilot")] })), true);
});

test("Antigravity uses ~/.gemini/config, falling back to the old file only when that is all there is", () => {
  const spec = json("antigravity");
  const modern = path.join("/home/dev", ".gemini", "config", "mcp_config.json");
  const legacy = path.join("/home/dev", ".gemini", "antigravity", "mcp_config.json");
  assert.equal(spec.configPath(fakeHost()), modern, "fresh machine → new location");
  assert.equal(spec.configPath(fakeHost({ present: [path.dirname(modern), legacy] })), modern, "both → new location");
  assert.equal(spec.configPath(fakeHost({ present: [legacy] })), legacy, "only the old file → keep using it");
});

test("only the files that hold other settings are marked as shared", () => {
  const shared = CLIENTS.filter((spec) => spec.kind === "json" && spec.sharedSettings).map((spec) => spec.id);
  assert.deepEqual(shared, ["claude", "gemini"]);
});
