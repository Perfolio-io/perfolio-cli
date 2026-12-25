import { test } from "node:test";
import assert from "node:assert/strict";
import {
  claudeAddArgs,
  claudeRemoveArgs,
  installClaudeCode,
  scrubToken,
  type RunResult,
  type Runner,
} from "./claudeCode";
import type { Host } from "./host";

const URL = "https://perfolio.io/api/mcp";
const TOKEN = "pfl_live_abcdefghijkl_0123456789abcdefghijklmnopqrstuv";

function host(overrides: Partial<Host> = {}): Host {
  return {
    home: "/home/dev",
    platform: "linux",
    env: {},
    execPath: "/usr/bin/node",
    exists: () => false,
    which: (binary) => (binary === "claude" ? "/usr/local/bin/claude" : null),
    ...overrides,
  };
}

const ok: RunResult = { status: 0, stdout: "", stderr: "" };
// The exact text `claude mcp add` prints (exit 1) when the name is registered.
const exists: RunResult = { status: 1, stdout: "", stderr: "MCP server perfolio already exists in user config" };

function recorder(results: RunResult[]): { run: Runner; calls: { file: string; args: string[] }[] } {
  const calls: { file: string; args: string[] }[] = [];
  const queue = [...results];
  return {
    calls,
    run: (file, args) => {
      calls.push({ file, args: [...args] });
      return queue.shift() ?? ok;
    },
  };
}

const verbs = (calls: { args: string[] }[]) => calls.map((call) => call.args.slice(0, 2).join(" "));

test("the name and URL come before --header, which is variadic and would swallow them", () => {
  const args = claudeAddArgs(URL, TOKEN);
  assert.deepEqual(args, [
    "mcp", "add", "--scope", "user", "--transport", "http", "perfolio", URL,
    "--header", `Authorization: Bearer ${TOKEN}`,
  ]);
  assert.ok(args.indexOf("perfolio") < args.indexOf("--header"));
  assert.ok(args.indexOf(URL) < args.indexOf("--header"));
  assert.deepEqual(claudeRemoveArgs(), ["mcp", "remove", "--scope", "user", "perfolio"]);
});

test("a first install is a single add and reports 'added'", () => {
  const { run, calls } = recorder([ok]);
  assert.deepEqual(installClaudeCode(URL, TOKEN, { host: host(), run }), { status: "added" });
  assert.deepEqual(verbs(calls), ["mcp add"]);
  assert.ok(calls.every((call) => call.file === "/usr/local/bin/claude"));
});

test("an existing entry is replaced only after claude says it already exists", () => {
  const { run, calls } = recorder([exists, ok, ok]);
  assert.deepEqual(installClaudeCode(URL, TOKEN, { host: host(), run }), { status: "updated" });
  assert.deepEqual(verbs(calls), ["mcp add", "mcp remove", "mcp add"]);
});

test("any other add failure never removes a working entry", () => {
  for (const failure of [
    { status: 1, stdout: "", stderr: "unknown option '--transport'" },
    { status: null, stdout: "", stderr: "", error: new Error("spawnSync claude ETIMEDOUT") },
  ] satisfies RunResult[]) {
    const { run, calls } = recorder([failure]);
    const result = installClaudeCode(URL, TOKEN, { host: host(), run });
    assert.equal(result.status, "failed");
    assert.deepEqual(verbs(calls), ["mcp add"], "no remove was attempted");
    assert.doesNotMatch((result as { detail: string }).detail, /removed/);
  }
});

test("if the old entry cannot be removed it is left in place and we say so", () => {
  const { run, calls } = recorder([exists, { status: 1, stdout: "", stderr: "permission denied" }]);
  const result = installClaudeCode(URL, TOKEN, { host: host(), run });
  assert.equal(result.status, "failed");
  assert.match((result as { detail: string }).detail, /left it as it was|left as it was/);
  assert.deepEqual(verbs(calls), ["mcp add", "mcp remove"]);
});

test("if the second add fails the old entry is already gone and the message says so", () => {
  const { run } = recorder([exists, ok, { status: 1, stdout: "", stderr: "boom" }]);
  const result = installClaudeCode(URL, TOKEN, { host: host(), run });
  assert.equal(result.status, "failed");
  assert.match((result as { detail: string }).detail, /previous entry was removed/);
});

test("the token is only ever on `add` command lines and never in a returned message", () => {
  const leaky: RunResult = { status: 1, stdout: "", stderr: `bad header Authorization: Bearer ${TOKEN}` };
  for (const sequence of [[leaky], [exists, ok, leaky], [exists, leaky]]) {
    const { run, calls } = recorder(sequence);
    const result = installClaudeCode(URL, TOKEN, { host: host(), run });
    assert.equal(result.status, "failed");
    assert.equal(JSON.stringify(result).includes(TOKEN), false);
    for (const call of calls) {
      if (call.args.join(" ").includes(TOKEN)) assert.equal(call.args[1], "add");
    }
  }
});

test("a missing claude command is a skip with guidance, and nothing is run", () => {
  const { run, calls } = recorder([]);
  const result = installClaudeCode(URL, TOKEN, { host: host({ which: () => null }), run });
  assert.equal(result.status, "missing_tool");
  assert.equal(calls.length, 0);
});

test("a Windows .cmd shim is refused rather than run through a shell", () => {
  const { run, calls } = recorder([]);
  const result = installClaudeCode(URL, TOKEN, {
    host: host({ platform: "win32", which: () => "C:\\npm\\claude.cmd" }),
    run,
  });
  assert.equal(result.status, "missing_tool");
  assert.equal(calls.length, 0);
});

test("falls back to well-known install locations when claude is not on PATH", () => {
  const { run, calls } = recorder([ok]);
  const result = installClaudeCode(URL, TOKEN, {
    host: host({ which: () => null, exists: (p) => p.endsWith("/.local/bin/claude") }),
    run,
  });
  assert.equal(result.status, "added");
  assert.equal(calls[0].file, "/home/dev/.local/bin/claude");
});

test("scrubToken removes every occurrence", () => {
  assert.equal(scrubToken(`a ${TOKEN} b ${TOKEN}`, TOKEN).includes(TOKEN), false);
  assert.equal(scrubToken("nothing here", ""), "nothing here");
});
