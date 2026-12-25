import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs, getStringFlag, getBoolFlag } from "./args";

test("parses positionals", () => {
  const a = parseArgs(["shipped", "the", "thing"]);
  assert.deepEqual(a.positionals, ["shipped", "the", "thing"]);
  assert.deepEqual(a.flags, {});
});

test("parses --key value and --key=value", () => {
  assert.equal(parseArgs(["--client", "cursor"]).flags.client, "cursor");
  assert.equal(parseArgs(["--client=claude"]).flags.client, "claude");
});

test("parses short flags with value", () => {
  assert.equal(parseArgs(["-m", "hello world"]).flags.m, "hello world");
  assert.equal(parseArgs(["-m=hi"]).flags.m, "hi");
});

test("treats known boolean flags as booleans even before a positional", () => {
  const a = parseArgs(["--force", "text"]);
  assert.equal(a.flags.force, true);
  assert.deepEqual(a.positionals, ["text"]);
});

test("--all is a boolean and never swallows the next argument", () => {
  const a = parseArgs(["--all", "--yes"]);
  assert.equal(getBoolFlag(a, ["all"]), true);
  const b = parseArgs(["--all", "extra"]);
  assert.equal(b.flags.all, true);
  assert.deepEqual(b.positionals, ["extra"]);
});

test("--json and --help are boolean", () => {
  assert.equal(parseArgs(["--json"]).flags.json, true);
  assert.equal(parseArgs(["--help"]).flags.help, true);
});

test("-- terminator forces the rest to positionals", () => {
  const a = parseArgs(["log", "--", "--not-a-flag", "-m"]);
  assert.deepEqual(a.positionals, ["log", "--not-a-flag", "-m"]);
});

test("getStringFlag reads aliases and trims", () => {
  const a = parseArgs(["--api-url", "  https://x.dev  "]);
  assert.equal(getStringFlag(a, ["api-url", "apiUrl"]), "https://x.dev");
  assert.equal(getStringFlag(a, ["missing"]), undefined);
});

test("getStringFlag returns undefined for boolean-only flags", () => {
  const a = parseArgs(["--force"]);
  assert.equal(getStringFlag(a, ["force"]), undefined);
});

test("getBoolFlag interprets presence and truthy strings", () => {
  assert.equal(getBoolFlag(parseArgs(["--force"]), ["force"]), true);
  assert.equal(getBoolFlag(parseArgs(["--force=true"]), ["force"]), true);
  assert.equal(getBoolFlag(parseArgs(["--force=false"]), ["force"]), false);
  assert.equal(getBoolFlag(parseArgs([]), ["force"]), false);
});
