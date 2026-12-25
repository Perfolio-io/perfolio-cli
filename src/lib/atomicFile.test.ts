import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { atomicWritePrivateFile } from "./atomicFile";

function withTempDir(run: (directory: string) => void): void {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "perfolio-atomic-test-"));
  try {
    run(directory);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test("atomicWritePrivateFile replaces an existing file with 0600 and no temp residue", () => {
  withTempDir((directory) => {
    const filePath = path.join(directory, "credentials.json");
    fs.writeFileSync(filePath, "old", { mode: 0o644 });
    atomicWritePrivateFile(filePath, "new");
    assert.equal(fs.readFileSync(filePath, "utf8"), "new");
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);
    }
    assert.deepEqual(fs.readdirSync(directory), ["credentials.json"]);
  });
});

test("atomicWritePrivateFile keeps the original and cleans up when replacement fails", () => {
  withTempDir((directory) => {
    const filePath = path.join(directory, "config.json");
    fs.writeFileSync(filePath, "original", { mode: 0o600 });
    assert.throws(
      () =>
        atomicWritePrivateFile(filePath, "replacement", {
          beforeRename: () => {
            throw new Error("simulated crash");
          },
        }),
      /simulated crash/
    );
    assert.equal(fs.readFileSync(filePath, "utf8"), "original");
    assert.deepEqual(fs.readdirSync(directory), ["config.json"]);
  });
});

test("atomicWritePrivateFile refuses to replace a symlink", () => {
  if (process.platform === "win32") return;
  withTempDir((directory) => {
    const target = path.join(directory, "target");
    const link = path.join(directory, "link.json");
    fs.writeFileSync(target, "keep");
    fs.symlinkSync(target, link);
    assert.throws(() => atomicWritePrivateFile(link, "x"), /non-regular config path/);
    assert.equal(fs.readFileSync(target, "utf8"), "keep");
  });
});
