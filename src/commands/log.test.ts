import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../lib/args";
import { resolveLogText } from "./log";

test("resolveLogText joins positionals", async () => {
  const text = await resolveLogText(parseArgs(["shipped", "the", "failover"]));
  assert.equal(text, "shipped the failover");
});

test("resolveLogText prefers -m/--message over positionals", async () => {
  const text = await resolveLogText(parseArgs(["-m", "from flag", "ignored"]));
  assert.equal(text, "from flag");
});

test("resolveLogText reads --message alias", async () => {
  const text = await resolveLogText(parseArgs(["--message=hello there"]));
  assert.equal(text, "hello there");
});
