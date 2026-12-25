import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAC_SECURITY_INTERACTIVE_ARGS,
  getToken,
  isValidTokenFormat,
  macSecurityAddCommand,
} from "./credentials";

test("isValidTokenFormat accepts the pfl_live_ shape", () => {
  const ok = `pfl_live_${"a".repeat(12)}_${"b".repeat(32)}`;
  assert.equal(isValidTokenFormat(ok), true);
  assert.equal(isValidTokenFormat(`  ${ok}  `), true);
});

test("isValidTokenFormat rejects malformed tokens", () => {
  assert.equal(isValidTokenFormat(""), false);
  assert.equal(isValidTokenFormat("pfl_live_short"), false);
  assert.equal(isValidTokenFormat("sk-1234567890"), false);
  assert.equal(isValidTokenFormat(`pfl_test_${"a".repeat(12)}_${"b".repeat(32)}`), false);
  // wrong segment lengths
  assert.equal(isValidTokenFormat(`pfl_live_${"a".repeat(10)}_${"b".repeat(32)}`), false);
});

test("getToken prefers the PERFOLIO_TOKEN env override (no keychain touch)", () => {
  const prev = process.env.PERFOLIO_TOKEN;
  process.env.PERFOLIO_TOKEN = "pfl_live_env_override";
  try {
    assert.equal(getToken(), "pfl_live_env_override");
  } finally {
    if (prev === undefined) delete process.env.PERFOLIO_TOKEN;
    else process.env.PERFOLIO_TOKEN = prev;
  }
});

test("the macOS keychain write passes the token on stdin, never in argv", () => {
  const token = `pfl_live_${"a".repeat(12)}_${"b".repeat(32)}`;
  const command = macSecurityAddCommand(token);
  assert.equal(
    command,
    `add-generic-password -a default -s perfolio-cli -U -w ${token}\n`
  );
  // argv is exactly ["-i"]: nothing secret for `ps` to show.
  assert.deepEqual([...MAC_SECURITY_INTERACTIVE_ARGS], ["-i"]);
  assert.ok(MAC_SECURITY_INTERACTIVE_ARGS.every((arg) => !arg.includes("pfl_live_")));
});
test("only a well-formed token is ever interpolated into the keychain command", () => {
  for (const hostile of [
    "pfl_live_aaaaaaaaaaaa_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb extra",
    `pfl_live_${"a".repeat(12)}_${"b".repeat(32)}\nadd-generic-password -s evil`,
    `pfl_live_${"a".repeat(12)}_"${"b".repeat(31)}`,
    "",
    "not a token",
  ]) {
    assert.equal(macSecurityAddCommand(hostile), null, JSON.stringify(hostile));
  }
});
