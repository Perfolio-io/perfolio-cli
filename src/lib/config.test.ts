import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_API_BASE_URL,
  isDefaultOrigin,
  isLoopbackHost,
  normalizeBaseUrl,
  resolveApiBaseUrl,
  logEndpoint,
  mcpEndpoint,
} from "./config";

test("normalizeBaseUrl strips trailing slash / path and validates protocol", () => {
  assert.equal(normalizeBaseUrl("https://perfolio.io/"), "https://perfolio.io");
  assert.equal(normalizeBaseUrl("https://perfolio.io/api/x"), "https://perfolio.io");
  assert.equal(normalizeBaseUrl("http://localhost:3000"), "http://localhost:3000");
  assert.equal(normalizeBaseUrl("  https://a.dev  "), "https://a.dev");
});

test("normalizeBaseUrl allows plain http only for loopback hosts", () => {
  for (const ok of [
    "http://localhost:3001",
    "http://127.0.0.1:3000",
    "http://127.8.9.10",
    "http://[::1]:3000",
    "http://app.localhost:3000",
  ]) {
    assert.equal(normalizeBaseUrl(ok), new URL(ok).origin, ok);
  }
  for (const bad of [
    "http://example.com",
    "http://perfolio.io",
    "http://192.168.1.10:3000",
    "http://10.0.0.5",
    "http://128.0.0.1",
    "http://localhost.evil.example",
    "http://127.0.0.1.evil.example",
    "http://0.0.0.0:3000",
  ]) {
    assert.equal(normalizeBaseUrl(bad), null, bad);
  }
  assert.equal(normalizeBaseUrl("https://example.com"), "https://example.com");
});
test("isLoopbackHost / isDefaultOrigin", () => {
  assert.equal(isLoopbackHost("LOCALHOST"), true);
  assert.equal(isLoopbackHost("127.256.0.1"), false);
  assert.equal(isLoopbackHost("example.com"), false);
  assert.equal(isDefaultOrigin("https://perfolio.io"), true);
  assert.equal(isDefaultOrigin("https://www.perfolio.io"), false);
});
test("normalizeBaseUrl rejects junk", () => {
  assert.equal(normalizeBaseUrl(""), null);
  assert.equal(normalizeBaseUrl("not a url"), null);
  assert.equal(normalizeBaseUrl("ftp://perfolio.io"), null);
  assert.equal(normalizeBaseUrl(undefined), null);
  assert.equal(normalizeBaseUrl(null), null);
});

test("resolveApiBaseUrl precedence: flag > env > stored > default", () => {
  assert.deepEqual(
    resolveApiBaseUrl({ flag: "https://flag.dev", env: "https://env.dev", stored: "https://stored.dev" }),
    { url: "https://flag.dev", source: "flag" }
  );
  assert.deepEqual(
    resolveApiBaseUrl({ env: "https://env.dev", stored: "https://stored.dev" }),
    { url: "https://env.dev", source: "env" }
  );
  assert.deepEqual(
    resolveApiBaseUrl({ stored: "https://stored.dev" }),
    { url: "https://stored.dev", source: "stored" }
  );
  assert.deepEqual(resolveApiBaseUrl({}), { url: DEFAULT_API_BASE_URL, source: "default" });
});

test("resolveApiBaseUrl surfaces an invalid explicit flag as null", () => {
  assert.deepEqual(resolveApiBaseUrl({ flag: "nonsense" }), { url: null, source: "flag" });
});

test("resolveApiBaseUrl skips invalid env/stored and falls through", () => {
  assert.equal(resolveApiBaseUrl({ env: "bad", stored: "https://ok.dev" }).url, "https://ok.dev");
  assert.equal(resolveApiBaseUrl({ env: "bad", stored: "also bad" }).url, DEFAULT_API_BASE_URL);
  // A cleartext remote URL left in the environment or an old config file is
  // ignored instead of being sent the bearer token.
  assert.equal(resolveApiBaseUrl({ env: "http://example.com" }).source, "default");
  assert.equal(resolveApiBaseUrl({ stored: "http://example.com" }).url, DEFAULT_API_BASE_URL);
  assert.deepEqual(resolveApiBaseUrl({ flag: "http://example.com" }), { url: null, source: "flag" });
});

test("endpoint builders", () => {
  assert.equal(logEndpoint("https://perfolio.io"), "https://perfolio.io/api/log");
  assert.equal(mcpEndpoint("https://perfolio.io"), "https://perfolio.io/api/mcp");
});
