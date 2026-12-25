import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyOrigin, ensureTrustedOrigin } from "./origin";

function captureStderr<T>(fn: () => Promise<T>): Promise<{ result: T; output: string }> {
  const original = process.stderr.write.bind(process.stderr);
  let output = "";
  process.stderr.write = ((chunk: string | Uint8Array) => {
    output += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  return fn()
    .then((result) => ({ result, output }))
    .finally(() => {
      process.stderr.write = original;
    });
}

test("classifyOrigin separates the default origin, loopback and everything else", () => {
  assert.equal(classifyOrigin("https://perfolio.io"), "default");
  assert.equal(classifyOrigin("http://localhost:3001"), "loopback");
  assert.equal(classifyOrigin("http://127.0.0.1:3000"), "loopback");
  assert.equal(classifyOrigin("https://staging.example.com"), "custom");
  assert.equal(classifyOrigin("https://www.perfolio.io"), "custom");
});

test("the default origin and loopback hosts need no confirmation", async () => {
  const never = async () => {
    throw new Error("must not prompt");
  };
  for (const url of ["https://perfolio.io", "http://localhost:3000"]) {
    const { result, output } = await captureStderr(() =>
      ensureTrustedOrigin(url, { action: "do it", yes: false, confirmFn: never })
    );
    assert.equal(result, true);
    assert.equal(output, "");
  }
});

test("a custom origin warns and proceeds only on an explicit yes", async () => {
  const asked: string[] = [];
  const yes = await captureStderr(() =>
    ensureTrustedOrigin("https://staging.example.com", {
      action: "save it",
      yes: false,
      confirmFn: async (question) => {
        asked.push(question);
        return true;
      },
    })
  );
  assert.equal(yes.result, true);
  assert.match(yes.output, /staging\.example\.com is not https:\/\/perfolio\.io/);
  assert.match(asked[0], /Continue and save it\?/);

  const no = await captureStderr(() =>
    ensureTrustedOrigin("https://staging.example.com", {
      action: "save it",
      yes: false,
      confirmFn: async () => false,
    })
  );
  assert.equal(no.result, false);
  assert.match(no.output, /Cancelled/);
});

test("--yes skips the question, and no terminal means refusal", async () => {
  const flagged = await captureStderr(() =>
    ensureTrustedOrigin("https://staging.example.com", {
      action: "save it",
      yes: true,
      confirmFn: async () => {
        throw new Error("must not prompt with --yes");
      },
    })
  );
  assert.equal(flagged.result, true);

  const headless = await captureStderr(() =>
    ensureTrustedOrigin("https://staging.example.com", {
      action: "save it",
      yes: false,
      confirmFn: async () => null,
    })
  );
  assert.equal(headless.result, false);
  assert.match(headless.output, /Refusing without confirmation.*--yes/);
});
