import { test } from "node:test";
import assert from "node:assert/strict";
import { tomlString, upsertCodexServer } from "./toml";

const URL = "https://perfolio.io/api/mcp";
const TOKEN = "pfl_live_abcdefghijkl_0123456789abcdefghijklmnopqrstuv";

function upsert(existing: string) {
  const result = upsertCodexServer(existing, "perfolio", URL, TOKEN);
  assert.ok(result.ok, result.ok ? "" : result.reason);
  return result;
}

const BLOCK =
  `[mcp_servers.perfolio]\nurl = "${URL}"\n\n` +
  `[mcp_servers.perfolio.http_headers]\nAuthorization = "Bearer ${TOKEN}"\n`;

test("adds the block to an empty file", () => {
  const result = upsert("");
  assert.equal(result.text, BLOCK);
  assert.equal(result.replaced, false);
});

test("keeps every other line byte-for-byte, comments included", () => {
  const original =
    '# my codex config\nmodel = "gpt-5"\n\n[profiles.work]\nmodel = "o3"  # inline comment\n\n[mcp_servers.other]\ncommand = "npx"\nargs = ["-y", "thing"]\n';
  const result = upsert(original);
  assert.ok(result.text.startsWith(original.trimEnd() + "\n\n"));
  assert.ok(result.text.endsWith(BLOCK));
  assert.equal(result.replaced, false);
});

test("replaces a stale perfolio block and its headers subtable, nothing else", () => {
  const original =
    '[mcp_servers.perfolio]\nurl = "https://old.example/mcp"\n\n[mcp_servers.perfolio.http_headers]\nAuthorization = "Bearer old"\n\n# keep me\n[mcp_servers.other]\ncommand = "x"\n';
  const result = upsert(original);
  assert.equal(result.replaced, true);
  assert.equal(result.text.includes("old.example"), false);
  assert.equal(result.text.includes("Bearer old"), false);
  // The comment above the next table survives, as does that table.
  assert.match(result.text, /# keep me\n\[mcp_servers\.other\]\ncommand = "x"\n/);
  assert.equal(result.text.split("[mcp_servers.perfolio]").length - 1, 1);
});

test("is idempotent", () => {
  const once = upsert('model = "x"\n').text;
  const twice = upsert(once);
  assert.equal(twice.text, once);
  assert.equal(twice.replaced, true);
});

test("recognises quoted and spaced table headers as the same table", () => {
  const original =
    '[ mcp_servers . "perfolio" ]\nurl = "https://old.example/mcp"\n[mcp_servers."perfolio".http_headers]\nAuthorization = "Bearer old"\n';
  const result = upsert(original);
  assert.equal(result.replaced, true);
  assert.equal(result.text, BLOCK);
});

test("lines inside multi-line strings are never mistaken for tables", () => {
  const original =
    'notes = """\n[mcp_servers.perfolio]\nurl = "inside a string"\n"""\n\n[mcp_servers.other]\ncommand = "x"\n';
  const result = upsert(original);
  assert.ok(result.text.startsWith(original.trimEnd() + "\n\n"));
  assert.equal(result.replaced, false);
});

test("preserves CRLF line endings and a byte-order mark", () => {
  const original = '﻿model = "x"\r\n[profiles.a]\r\nk = 1\r\n';
  const result = upsert(original);
  assert.ok(result.text.startsWith("﻿model"));
  assert.equal(/[^\r]\n/.test(result.text), false, "no bare LF in a CRLF file");
  assert.ok(result.text.endsWith(`Authorization = "Bearer ${TOKEN}"\r\n`));
});

test("refuses, leaving the caller's text alone, when perfolio is defined as dotted keys", () => {
  const result = upsertCodexServer(
    'mcp_servers.perfolio.url = "https://x.example/mcp"\n',
    "perfolio",
    URL,
    TOKEN
  );
  assert.equal(result.ok, false);
});

test("refuses when mcp_servers is an inline table (appending would break the file)", () => {
  const result = upsertCodexServer(
    'mcp_servers = { other = { command = "x" } }\n',
    "perfolio",
    URL,
    TOKEN
  );
  assert.equal(result.ok, false);
});

test("refuses when perfolio is an inline table under [mcp_servers]", () => {
  const result = upsertCodexServer(
    '[mcp_servers]\nperfolio = { url = "https://x.example/mcp" }\n',
    "perfolio",
    URL,
    TOKEN
  );
  assert.equal(result.ok, false);
});

test("does not refuse a different server defined with dotted keys", () => {
  const result = upsert('[mcp_servers]\nother.command = "x"\n');
  assert.ok(result.text.includes("[mcp_servers.perfolio]"));
});

test("refuses a file that ends inside a multi-line string", () => {
  const result = upsertCodexServer('x = """\nnever closed\n', "perfolio", URL, TOKEN);
  assert.equal(result.ok, false);
});

test("a triple quote inside a trailing comment or a string does not start a multi-line string", () => {
  const original =
    'a = 1 # """ not a string\nb = "say \\"\\"\\" hi"\n[profiles.x]\nk = 1\n';
  const result = upsert(original);
  assert.ok(result.text.startsWith(original.trimEnd() + "\n\n"));
});

test("array elements that look like table headers are not tables", () => {
  const original =
    'matrix = [\n  ["a"],\n  ["b"]\n]\n\n[profiles.z]\nk = 1\n';
  const result = upsert(original);
  assert.ok(result.text.startsWith(original.trimEnd() + "\n\n"));
  assert.equal(result.replaced, false);
});

test("a stale block whose array ends in a header-looking line is removed completely", () => {
  const original =
    '[mcp_servers.perfolio]\nurl = "https://old.example/mcp"\nargs = [\n  ["x"]\n]\n\n[profiles.z]\nk = 1\n';
  const result = upsert(original);
  assert.equal(result.replaced, true);
  assert.equal(result.text.includes("old.example"), false);
  assert.equal(result.text.includes("args"), false, "no leftover keys from the old block");
  assert.equal(result.text.includes('["x"]'), false);
  assert.match(result.text, /\[profiles\.z\]\nk = 1\n$/);
});

test("an existing block is replaced where it stands, so its comment stays attached", () => {
  const original =
    'model = "x"\n\n# Perfolio MCP (work account)\n[mcp_servers.perfolio]\nurl = "https://old.example/mcp"\n\n[mcp_servers.other]\ncommand = "y"\n';
  const result = upsert(original);
  const lines = result.text.split("\n");
  const comment = lines.indexOf("# Perfolio MCP (work account)");
  assert.equal(lines[comment + 1], "[mcp_servers.perfolio]");
  assert.equal(lines[comment + 2], `url = "${URL}"`);
  assert.ok(result.text.indexOf("[mcp_servers.other]") > result.text.indexOf("[mcp_servers.perfolio.http_headers]"));
  assert.ok(result.text.startsWith('model = "x"\n\n# Perfolio'));
  // Running it again changes nothing, so the position is stable.
  assert.equal(upsert(result.text).text, result.text);
});

test("refuses a file with an unclosed array", () => {
  assert.equal(upsertCodexServer('list = [\n  "a",\n', "perfolio", URL, TOKEN).ok, false);
});

test("tomlString escapes quotes, backslashes and control characters", () => {
  assert.equal(tomlString('a"b\\c'), '"a\\"b\\\\c"');
  assert.equal(tomlString("line1\nline2"), '"line1\\u000aline2"');
  assert.equal(tomlString("tab\there"), '"tab\\u0009here"');
  assert.equal(tomlString("\u007f"), '"\\u007f"');
});

test("a hostile token cannot break out of its string", () => {
  const result = upsertCodexServer("", "perfolio", URL, 'x"\n[evil]\nk = "y');
  assert.ok(result.ok);
  if (result.ok) {
    assert.equal(result.text.includes("\n[evil]"), false);
    assert.equal(result.text.split("\n").filter((line) => line.startsWith("[")).length, 2);
  }
});
