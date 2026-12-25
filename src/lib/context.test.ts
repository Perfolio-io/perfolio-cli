import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseArgs } from "./args";
import { resolveBaseUrlWithSource } from "./context";

function withEnvironment<T>(values: Record<string, string | undefined>, fn: () => T): T {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function quietly<T>(fn: () => T): { result: T; output: string } {
  const original = process.stderr.write.bind(process.stderr);
  let output = "";
  process.stderr.write = ((chunk: string | Uint8Array) => {
    output += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    return { result: fn(), output };
  } finally {
    process.stderr.write = original;
  }
}

test("a cleartext remote PERFOLIO_API_URL is ignored with a warning, never used", () => {
  const config = fs.mkdtempSync(path.join(os.tmpdir(), "pfl-ctx-"));
  try {
    const { result, output } = quietly(() =>
      withEnvironment({ XDG_CONFIG_HOME: config, PERFOLIO_API_URL: "http://example.com" }, () =>
        resolveBaseUrlWithSource(parseArgs([]))
      )
    );
    assert.deepEqual(result, { url: "https://perfolio.io", source: "default" });
    assert.match(output, /Ignoring PERFOLIO_API_URL/);
  } finally {
    fs.rmSync(config, { recursive: true, force: true });
  }
});

test("a stored cleartext remote URL from an older version is ignored with a warning", () => {
  const config = fs.mkdtempSync(path.join(os.tmpdir(), "pfl-ctx-"));
  try {
    fs.mkdirSync(path.join(config, "perfolio"), { recursive: true });
    fs.writeFileSync(path.join(config, "perfolio", "config.json"), JSON.stringify({ apiBaseUrl: "http://example.com" }));
    const { result, output } = quietly(() =>
      withEnvironment({ XDG_CONFIG_HOME: config, PERFOLIO_API_URL: undefined }, () =>
        resolveBaseUrlWithSource(parseArgs([]))
      )
    );
    assert.equal(result.url, "https://perfolio.io");
    assert.match(output, /Ignoring the stored API URL/);
  } finally {
    fs.rmSync(config, { recursive: true, force: true });
  }
});

test("an explicit --api-url over cleartext HTTP to a remote host is a hard error", () => {
  withEnvironment({ PERFOLIO_API_URL: undefined }, () => {
    assert.throws(
      () => resolveBaseUrlWithSource(parseArgs(["--api-url", "http://example.com"])),
      /Invalid --api-url value.*http:\/\/ is accepted only for localhost/
    );
    assert.deepEqual(resolveBaseUrlWithSource(parseArgs(["--api-url", "http://localhost:3001"])), {
      url: "http://localhost:3001",
      source: "flag",
    });
  });
});
