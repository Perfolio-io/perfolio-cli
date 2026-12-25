import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  buildServerEntry,
  formatInstallSummary,
  installExitCode,
  installForClients,
  installMcpConfigFile,
  McpBackupError,
  McpConfigParseError,
  mergeMcpConfig,
  parseClientList,
  resolveClientConfigPath,
  runMcpInstall,
} from "./mcpInstall";
import { parseArgs } from "../lib/args";
import type { Host } from "../lib/host";
import type { Runner } from "../lib/claudeCode";

function withTempDir(run: (directory: string) => void): void {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "perfolio-mcp-test-"));
  try {
    run(directory);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function mode(filePath: string): number {
  return fs.statSync(filePath).mode & 0o777;
}

test("buildServerEntry produces the remote HTTP + bearer shape", () => {
  const entry = buildServerEntry("https://perfolio.io/api/mcp", "pfl_live_abc");
  assert.deepEqual(entry, {
    url: "https://perfolio.io/api/mcp",
    headers: { Authorization: "Bearer pfl_live_abc" },
  });
});

test("mergeMcpConfig adds perfolio to an empty/absent config", () => {
  const entry = buildServerEntry("https://perfolio.io/api/mcp", "t");
  const { config, replaced } = mergeMcpConfig(null, entry);
  assert.equal(replaced, false);
  assert.deepEqual((config.mcpServers as Record<string, unknown>).perfolio, entry);
});

test("mergeMcpConfig preserves other servers and top-level keys", () => {
  const existing = {
    someTopLevel: 1,
    mcpServers: { other: { command: "x" } },
  };
  const entry = buildServerEntry("https://perfolio.io/api/mcp", "t");
  const { config, replaced } = mergeMcpConfig(existing, entry);
  assert.equal(replaced, false);
  assert.equal(config.someTopLevel, 1);
  const servers = config.mcpServers as Record<string, unknown>;
  assert.deepEqual(servers.other, { command: "x" });
  assert.deepEqual(servers.perfolio, entry);
});

test("mergeMcpConfig reports and performs replacement of an existing perfolio entry", () => {
  const existing = { mcpServers: { perfolio: { url: "old" } } };
  const entry = buildServerEntry("https://perfolio.io/api/mcp", "new");
  const { config, replaced } = mergeMcpConfig(existing, entry);
  assert.equal(replaced, true);
  assert.deepEqual((config.mcpServers as Record<string, unknown>).perfolio, entry);
});

test("mergeMcpConfig tolerates a corrupt mcpServers value", () => {
  const existing = { mcpServers: "not an object" };
  const entry = buildServerEntry("https://perfolio.io/api/mcp", "t");
  const { config } = mergeMcpConfig(existing, entry);
  const servers = config.mcpServers as Record<string, unknown>;
  assert.deepEqual(servers.perfolio, entry);
});

test("resolveClientConfigPath points cursor at ~/.cursor/mcp.json", () => {
  const p = resolveClientConfigPath("cursor");
  assert.ok(p && p.endsWith(path.join(".cursor", "mcp.json")));
});

test("installMcpConfigFile creates private config and parent without temp files", () => {
  withTempDir((directory) => {
    const filePath = path.join(directory, "client", "mcp.json");
    const entry = buildServerEntry("https://perfolio.io/api/mcp", "secret");
    installMcpConfigFile(filePath, entry);

    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    assert.deepEqual(parsed.mcpServers.perfolio, entry);
    if (process.platform !== "win32") {
      assert.equal(mode(filePath), 0o600);
      assert.equal(mode(path.dirname(filePath)), 0o700);
    }
    assert.deepEqual(fs.readdirSync(path.dirname(filePath)), ["mcp.json"]);
  });
});

test("installMcpConfigFile atomically replaces a private backup", () => {
  withTempDir((directory) => {
    const filePath = path.join(directory, "client", "mcp.json");
    fs.mkdirSync(path.dirname(filePath));
    const original = '{"mcpServers":{"other":{"command":"local"}}}\n';
    fs.writeFileSync(filePath, original, { mode: 0o644 });
    fs.writeFileSync(`${filePath}.bak`, "stale bearer", { mode: 0o644 });

    installMcpConfigFile(
      filePath,
      buildServerEntry("https://perfolio.io/api/mcp", "new-secret")
    );

    assert.equal(fs.readFileSync(`${filePath}.bak`, "utf8"), original);
    const config = JSON.parse(fs.readFileSync(filePath, "utf8"));
    assert.equal(config.mcpServers.other.command, "local");
    assert.equal(config.mcpServers.perfolio.headers.Authorization, "Bearer new-secret");
    if (process.platform !== "win32") {
      assert.equal(mode(filePath), 0o600);
      assert.equal(mode(`${filePath}.bak`), 0o600);
      assert.equal(mode(path.dirname(filePath)), 0o700);
    }
    assert.equal(
      fs.readdirSync(path.dirname(filePath)).some((name) => name.endsWith(".tmp")),
      false
    );
  });
});

test("installMcpConfigFile secures invalid config and refuses overwrite without force", () => {
  withTempDir((directory) => {
    const filePath = path.join(directory, "client", "mcp.json");
    fs.mkdirSync(path.dirname(filePath));
    fs.writeFileSync(filePath, "{ invalid", { mode: 0o644 });
    fs.writeFileSync(`${filePath}.bak`, "old secret", { mode: 0o644 });

    assert.throws(
      () => installMcpConfigFile(filePath, buildServerEntry("https://example.test/mcp", "t")),
      McpConfigParseError
    );
    assert.equal(fs.readFileSync(filePath, "utf8"), "{ invalid");
    assert.equal(fs.readFileSync(`${filePath}.bak`, "utf8"), "old secret");
    if (process.platform !== "win32") {
      assert.equal(mode(filePath), 0o600);
      assert.equal(mode(`${filePath}.bak`), 0o600);
    }
  });
});

test("installMcpConfigFile removes a stale backup when no config exists", () => {
  withTempDir((directory) => {
    const filePath = path.join(directory, "client", "mcp.json");
    fs.mkdirSync(path.dirname(filePath));
    fs.writeFileSync(`${filePath}.bak`, "stale bearer", { mode: 0o644 });

    installMcpConfigFile(filePath, buildServerEntry("https://example.test/mcp", "new"));

    assert.equal(fs.existsSync(`${filePath}.bak`), false);
    assert.match(fs.readFileSync(filePath, "utf8"), /Bearer new/);
  });
});

test("installMcpConfigFile fails closed when a backup cannot be replaced", () => {
  withTempDir((directory) => {
    const filePath = path.join(directory, "client", "mcp.json");
    fs.mkdirSync(path.dirname(filePath));
    const original = '{"mcpServers":{"other":{}}}\n';
    fs.writeFileSync(filePath, original, { mode: 0o644 });
    fs.mkdirSync(`${filePath}.bak`);

    assert.throws(
      () => installMcpConfigFile(filePath, buildServerEntry("https://example.test/mcp", "t")),
      /non-regular config path/
    );
    assert.equal(fs.readFileSync(filePath, "utf8"), original);
    if (process.platform !== "win32") assert.equal(mode(filePath), 0o600);
  });
});

test("installMcpConfigFile refuses symlink config and backup paths", () => {
  if (process.platform === "win32") return;
  withTempDir((directory) => {
    const filePath = path.join(directory, "client", "mcp.json");
    const target = path.join(directory, "target.json");
    fs.mkdirSync(path.dirname(filePath));
    fs.writeFileSync(target, "{}", { mode: 0o600 });
    fs.symlinkSync(target, filePath);

    assert.throws(
      () => installMcpConfigFile(filePath, buildServerEntry("https://example.test/mcp", "t")),
      /non-regular config path/
    );
    assert.equal(fs.readFileSync(target, "utf8"), "{}");
  });
});

function tempFiles(directory: string): string[] {
  return fs.readdirSync(directory).filter((name) => name.endsWith(".tmp"));
}

test("installMcpConfigFile aborts before touching the config when the backup write fails", () => {
  withTempDir((directory) => {
    const filePath = path.join(directory, "client", "mcp.json");
    fs.mkdirSync(path.dirname(filePath));
    const original = '{"mcpServers":{"other":{"command":"local"}}}\n';
    fs.writeFileSync(filePath, original, { mode: 0o600 });
    fs.writeFileSync(`${filePath}.bak`, "previous backup", { mode: 0o600 });

    assert.throws(
      () =>
        installMcpConfigFile(filePath, buildServerEntry("https://example.test/mcp", "t"), {
          backupWriteHooks: {
            beforeRename: () => {
              throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
            },
          },
        }),
      (cause: unknown) => cause instanceof McpBackupError && /config left unchanged/.test(cause.message)
    );
    assert.equal(fs.readFileSync(filePath, "utf8"), original);
    assert.equal(fs.readFileSync(`${filePath}.bak`, "utf8"), "previous backup");
    assert.deepEqual(tempFiles(path.dirname(filePath)), []);
  });
});

test("installMcpConfigFile leaves the original intact when the atomic rename fails", () => {
  withTempDir((directory) => {
    const filePath = path.join(directory, "client", "mcp.json");
    fs.mkdirSync(path.dirname(filePath));
    const original = '{"mcpServers":{}}\n';
    fs.writeFileSync(filePath, original, { mode: 0o600 });

    assert.throws(
      () =>
        installMcpConfigFile(filePath, buildServerEntry("https://example.test/mcp", "t"), {
          destinationWriteHooks: {
            beforeRename: (tempPath) => {
              // The staged file is private and already durable before rename.
              if (process.platform !== "win32") assert.equal(mode(tempPath), 0o600);
              throw new Error("rename failed");
            },
          },
        }),
      /rename failed/
    );
    assert.equal(fs.readFileSync(filePath, "utf8"), original);
    assert.equal(fs.readFileSync(`${filePath}.bak`, "utf8"), original);
    assert.deepEqual(tempFiles(path.dirname(filePath)), []);
  });
});

const FAKE_HOST: Host = {
  home: "/home/dev",
  platform: "linux",
  env: {},
  execPath: "/usr/bin/node",
  exists: () => false,
  which: (binary) => (binary === "npx" ? "/usr/bin/npx" : null),
};

test("installForClients reports partial --client all completion as a non-zero exit", () => {
  const credentials = { mcpUrl: "https://example.test/mcp", token: "secret-token" };
  const results = installForClients(["cursor", "claude"], credentials, false, {
    host: FAKE_HOST,
    resolvePath: (client) => `/fake/${client}.json`,
    install: (filePath) => {
      if (filePath.includes("claude")) throw new Error("EACCES: permission denied");
      return { replaced: true };
    },
  });

  assert.deepEqual(
    results.map((result) => [result.client, result.status]),
    [
      ["cursor", "updated"],
      ["claude", "failed"],
    ]
  );
  assert.equal(installExitCode(results), 1);
  const summary = formatInstallSummary(results);
  assert.equal(summary[0], "Summary: 1 of 2 client(s) configured.");
  assert.match(summary[1], /Cursor: updated at \/fake\/cursor\.json/);
  assert.match(summary[2], /Claude Desktop: FAILED at \/fake\/claude\.json \(EACCES/);
  assert.equal(summary.join("\n").includes("secret-token"), false);
});

test("installForClients treats unsupported platforms and invalid JSON as failures", () => {
  const credentials = { mcpUrl: "https://example.test/mcp", token: "t" };
  const results = installForClients(["cursor", "claude"], credentials, false, {
    host: FAKE_HOST,
    resolvePath: (client) => (client === "claude" ? null : "/fake/cursor.json"),
    install: (filePath) => {
      throw new McpConfigParseError(filePath);
    },
  });
  assert.deepEqual(
    results.map((result) => result.status),
    ["invalid_json", "unsupported"]
  );
  assert.equal(installExitCode(results), 1);
  assert.match(formatInstallSummary(results)[2], /Claude Desktop: skipped/);
});

test("installForClients succeeds only when every client is configured", () => {
  const credentials = { mcpUrl: "https://example.test/mcp", token: "t" };
  const results = installForClients(["cursor", "claude"], credentials, false, {
    host: FAKE_HOST,
    resolvePath: (client) => `/fake/${client}.json`,
    install: () => ({ replaced: false }),
  });
  assert.equal(installExitCode(results), 0);
  assert.equal(installExitCode([]), 1);
});

test("a client that cannot run (no npx) is skipped, not written broken, and fails the exit code", () => {
  const writes: string[] = [];
  const results = installForClients(
    ["claude"],
    { mcpUrl: "https://example.test/mcp", token: "t" },
    false,
    {
      host: { ...FAKE_HOST, which: () => null },
      resolvePath: () => "/fake/claude.json",
      install: (filePath) => {
        writes.push(filePath);
        return { replaced: false };
      },
    }
  );
  assert.deepEqual(writes, []);
  assert.equal(results[0].status, "missing_tool");
  assert.equal(installExitCode(results), 1);
  assert.match(formatInstallSummary(results)[1], /Claude Desktop: skipped/);
});

test("each JSON client is written under its own root key", () => {
  const seen: Record<string, unknown> = {};
  installForClients(
    ["cursor", "vscode", "gemini"],
    { mcpUrl: "https://example.test/mcp", token: "t" },
    true,
    {
      host: FAKE_HOST,
      resolvePath: (client) => `/fake/${client}.json`,
      install: (filePath, entry, options) => {
        seen[filePath] = { entry, options };
        return { replaced: false };
      },
    }
  );
  assert.deepEqual((seen["/fake/vscode.json"] as { entry: unknown }).entry, {
    type: "http",
    url: "https://example.test/mcp",
    headers: { Authorization: "Bearer t" },
    tools: ["*"],
  });
  assert.deepEqual((seen["/fake/vscode.json"] as { options: unknown }).options, {
    force: true,
    rootKey: "mcpServers",
  });
  // Gemini's file also holds the user's settings, so --force is not passed on.
  assert.deepEqual((seen["/fake/gemini.json"] as { options: unknown }).options, {
    force: false,
    rootKey: "mcpServers",
  });
});

test("--force replaces an unparseable MCP-only file but never a shared settings file", () => {
  withTempDir((home) => {
    const cursor = path.join(home, ".cursor", "mcp.json");
    const gemini = path.join(home, ".gemini", "settings.json");
    fs.mkdirSync(path.dirname(cursor), { recursive: true });
    fs.mkdirSync(path.dirname(gemini), { recursive: true });
    fs.writeFileSync(cursor, "{ nope");
    // Valid for Gemini CLI itself (comments), invalid as strict JSON.
    const settings = '{\n  // my theme\n  "theme": "dark"\n}\n';
    fs.writeFileSync(gemini, settings);

    const results = installForClients(
      ["cursor", "gemini"],
      { mcpUrl: "https://perfolio.io/api/mcp", token: VALID_TOKEN },
      true,
      { host: hostAt(home) }
    );

    assert.deepEqual(results.map((r) => r.status), ["added", "invalid_json"]);
    assert.equal(results[1].forceBlocked, true);
    assert.equal(fs.readFileSync(gemini, "utf8"), settings, "the settings file is untouched");
    assert.equal(fs.existsSync(`${gemini}.bak`), false);
    assert.equal(fs.readFileSync(`${cursor}.bak`, "utf8"), "{ nope");
  });
});

test("parseClientList accepts ids, aliases, commas, spaces and 'all'; rejects the rest", () => {
  assert.deepEqual(parseClientList("cursor,codex"), { ids: ["cursor", "codex"] });
  assert.deepEqual(parseClientList("cursor codex cursor"), { ids: ["cursor", "codex"] });
  assert.deepEqual(parseClientList("Copilot, claude-desktop"), { ids: ["vscode", "claude"] });
  const all = parseClientList("cursor,all");
  assert.ok("ids" in all && all.ids.length === 8 && all.ids.includes("claude-code"));
  const unknown = parseClientList("cursor,emacs");
  assert.ok("error" in unknown && /Unknown client "emacs"/.test(unknown.error) && /windsurf/.test(unknown.error));
  assert.ok("error" in parseClientList(" , "));
});

// --- Codex's TOML goes through the same private, backed-up, atomic write ----

const VALID_TOKEN = "pfl_live_abcdefghijkl_0123456789abcdefghijklmnopqrstuv";

function hostAt(home: string, overrides: Partial<Host> = {}): Host {
  return {
    home,
    platform: process.platform,
    env: {},
    execPath: process.execPath,
    exists: fs.existsSync,
    which: (binary) => (binary === "claude" ? "/usr/local/bin/claude" : binary === "npx" ? "/usr/bin/npx" : null),
    ...overrides,
  };
}

test("Codex's config.toml is backed up verbatim, edited in place and kept private", () => {
  withTempDir((home) => {
    const configPath = path.join(home, ".codex", "config.toml");
    fs.mkdirSync(path.dirname(configPath));
    const original = '# mine\nmodel = "gpt-5"\n\n[mcp_servers.other]\ncommand = "x"\n';
    fs.writeFileSync(configPath, original, { mode: 0o644 });
    fs.writeFileSync(`${configPath}.bak`, "stale bearer", { mode: 0o644 });

    const results = installForClients(
      ["codex"],
      { mcpUrl: "https://perfolio.io/api/mcp", token: VALID_TOKEN },
      false,
      { host: hostAt(home) }
    );

    assert.equal(results[0].status, "added");
    assert.equal(fs.readFileSync(`${configPath}.bak`, "utf8"), original);
    const written = fs.readFileSync(configPath, "utf8");
    assert.ok(written.startsWith(original.trimEnd()));
    assert.match(written, /\[mcp_servers\.perfolio\.http_headers\]\nAuthorization = "Bearer pfl_live_/);
    if (process.platform !== "win32") {
      assert.equal(mode(configPath), 0o600);
      assert.equal(mode(`${configPath}.bak`), 0o600);
    }
    assert.equal(fs.readdirSync(path.dirname(configPath)).some((name) => name.endsWith(".tmp")), false);
  });
});

test("a Codex config that cannot be edited safely is left byte-for-byte unchanged", () => {
  withTempDir((home) => {
    const configPath = path.join(home, ".codex", "config.toml");
    fs.mkdirSync(path.dirname(configPath));
    const original = 'mcp_servers = { other = { command = "x" } }\n';
    fs.writeFileSync(configPath, original);

    const results = installForClients(
      ["codex"],
      { mcpUrl: "https://perfolio.io/api/mcp", token: VALID_TOKEN },
      false,
      { host: hostAt(home) }
    );

    assert.equal(results[0].status, "conflict");
    assert.equal(fs.readFileSync(configPath, "utf8"), original);
    assert.equal(fs.existsSync(`${configPath}.bak`), false);
    assert.equal(installExitCode(results), 1);
    assert.equal(formatInstallSummary(results).join("\n").includes(VALID_TOKEN), false);
  });
});

// --- runMcpInstall guard rails --------------------------------------------

function filesUnder(directory: string): string[] {
  return fs.readdirSync(directory, { recursive: true }).map(String);
}

const URL_FLAGS = ["--api-url", "https://perfolio.io"];

test("a token that is not a Perfolio token is rejected before anything is written", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "perfolio-mcp-test-"));
  try {
    for (const bad of ['x"\n[evil]', "pfl_live_short", `${VALID_TOKEN}\nextra`]) {
      const code = await runMcpInstall(
        parseArgs(["--token", bad, "--client", "cursor,codex", ...URL_FLAGS]),
        { host: hostAt(home) }
      );
      assert.equal(code, 1);
    }
    assert.deepEqual(filesUnder(home), []);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("with no --client/--all and no terminal it refuses instead of guessing", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "perfolio-mcp-test-"));
  try {
    const code = await runMcpInstall(parseArgs(["--token", VALID_TOKEN, ...URL_FLAGS]), {
      host: hostAt(home),
      interactive: () => false,
    });
    assert.equal(code, 1);
    assert.deepEqual(filesUnder(home), []);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("an unknown or valueless --client fails before anything is written", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "perfolio-mcp-test-"));
  try {
    for (const flags of [["--client", "emacs"], ["--client"]]) {
      const code = await runMcpInstall(parseArgs(["--token", VALID_TOKEN, ...URL_FLAGS, ...flags]), {
        host: hostAt(home),
        interactive: () => true,
        pick: async () => {
          throw new Error("must not prompt when --client is given");
        },
      });
      assert.equal(code, 1);
    }
    assert.deepEqual(filesUnder(home), []);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("--client with several clients writes each in its own format and exits 0", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "perfolio-mcp-test-"));
  try {
    const code = await runMcpInstall(
      parseArgs(["--token", VALID_TOKEN, ...URL_FLAGS, "--client", "cursor,vscode,codex"]),
      { host: hostAt(home) }
    );
    assert.equal(code, 0);
    const cursor = JSON.parse(fs.readFileSync(path.join(home, ".cursor", "mcp.json"), "utf8"));
    assert.equal(cursor.mcpServers.perfolio.url, "https://perfolio.io/api/mcp");
    const copilot = JSON.parse(fs.readFileSync(path.join(home, ".copilot", "mcp-config.json"), "utf8"));
    assert.equal(copilot.mcpServers.perfolio.type, "http");
    assert.match(fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8"), /\[mcp_servers\.perfolio\]/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("--all (and --client all) configure only the tools found on this machine", async () => {
  for (const flags of [["--all"], ["--client", "all"]]) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "perfolio-mcp-test-"));
    try {
      fs.mkdirSync(path.join(home, ".cursor"));
      const code = await runMcpInstall(parseArgs(["--token", VALID_TOKEN, ...URL_FLAGS, ...flags]), {
        host: hostAt(home, { which: () => null }),
      });
      assert.equal(code, 0, "tools that are not installed do not fail the run");
      assert.deepEqual(filesUnder(home).filter((file) => file.endsWith(".json") || file.endsWith(".toml")), [
        path.join(".cursor", "mcp.json"),
      ]);
      assert.equal(fs.existsSync(path.join(home, ".codex")), false, "no config is created for a tool that is not there");
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  }
});

test("--all with nothing installed fails and writes nothing", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "perfolio-mcp-test-"));
  try {
    const code = await runMcpInstall(parseArgs(["--token", VALID_TOKEN, ...URL_FLAGS, "--all"]), {
      host: hostAt(home, { which: () => null }),
    });
    assert.equal(code, 1);
    assert.deepEqual(filesUnder(home), []);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("the picker's choice is what gets installed; cancelling or choosing nothing writes nothing", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "perfolio-mcp-test-"));
  try {
    const base = { host: hostAt(home), interactive: () => true };
    const args = () => parseArgs(["--token", VALID_TOKEN, ...URL_FLAGS]);

    assert.equal(await runMcpInstall(args(), { ...base, pick: async () => null }), 0);
    assert.equal(await runMcpInstall(args(), { ...base, pick: async () => [] }), 0);
    assert.deepEqual(filesUnder(home), []);

    assert.equal(await runMcpInstall(args(), { ...base, pick: async () => ["windsurf"] }), 0);
    assert.deepEqual(filesUnder(home).filter((file) => file.endsWith(".json")), [
      path.join(".codeium", "windsurf", "mcp_config.json"),
    ]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("--client claude-code asks the claude CLI, not a file, and returns its outcome", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "perfolio-mcp-test-"));
  try {
    const calls: string[][] = [];
    const run: Runner = (_file, args) => {
      calls.push([...args]);
      return { status: 0, stdout: "", stderr: "" };
    };
    const code = await runMcpInstall(
      parseArgs(["--token", VALID_TOKEN, ...URL_FLAGS, "--client", "claude-code"]),
      { host: hostAt(home), run }
    );
    assert.equal(code, 0);
    assert.deepEqual(calls.map((args) => args.slice(0, 2).join(" ")), ["mcp add"]);
    assert.deepEqual(filesUnder(home), [], "Claude Code's own config is never edited directly");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
