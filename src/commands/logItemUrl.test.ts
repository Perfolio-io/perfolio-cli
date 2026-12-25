import { test } from "node:test";
import assert from "node:assert/strict";
import { logItemUrl, runLog } from "./log";
import { parseArgs } from "../lib/args";

const ITEM = "9b1d6f0e-2c4a-4e8b-8f3a-1a2b3c4d5e6f";

test("K-18: the item URL is absolute and opens the new card", () => {
  assert.equal(
    logItemUrl("https://perfolio.io", { id: ITEM, review_url: "/inbox" }),
    `https://perfolio.io/inbox?item=${ITEM}`
  );
});

test("K-18: an absolute review_url is re-anchored on the origin the CLI talked to", () => {
  assert.equal(
    logItemUrl("http://localhost:3000", { id: ITEM, review_url: "https://perfolio.io/inbox" }),
    `http://localhost:3000/inbox?item=${ITEM}`
  );
});

test("K-18: without an id it links to the inbox itself", () => {
  assert.equal(logItemUrl("https://perfolio.io", { id: null, review_url: "/inbox" }), "https://perfolio.io/inbox");
});

test("K-18: runLog prints the absolute item URL on success, not a bare /inbox", async () => {
  const realFetch = globalThis.fetch;
  const realWrite = process.stderr.write.bind(process.stderr);
  const stderr: string[] = [];
  process.env.PERFOLIO_TOKEN = "pfl_live_test_token";
  (process.stderr as { write: (chunk: string) => boolean }).write = (chunk: string) => {
    stderr.push(String(chunk));
    return true;
  };
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ ok: true, id: ITEM, duplicate: false, review_url: "/inbox" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
  try {
    const code = await runLog(
      parseArgs(["--api-url", "https://perfolio.io", "--message", "Shipped the billing ledger"])
    );
    assert.equal(code, 0);
  } finally {
    globalThis.fetch = realFetch;
    (process.stderr as { write: (chunk: string) => boolean }).write = realWrite;
    delete process.env.PERFOLIO_TOKEN;
  }
  const output = stderr.join("");
  assert.ok(output.includes(`https://perfolio.io/inbox?item=${ITEM}`), output);
  assert.ok(!/→ \/inbox/.test(output));
});
