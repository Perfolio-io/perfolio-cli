// Runs every compiled test (dist/**/*.test.js) with `node --test`.
//
// The files are listed here instead of passing the glob "dist/**/*.test.js" to
// `node --test`, because Node only expands globs itself from v21 (and an
// unquoted glob depends on the invoking shell). The CLI supports Node >=20, so
// the test script must not depend on either.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");

function findTests(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return findTests(full);
    return entry.name.endsWith(".test.js") ? [full] : [];
  });
}

const files = findTests(root).sort();
if (files.length === 0) {
  console.error(`No compiled tests found under ${root}. Run \`tsc -p tsconfig.json\` first.`);
  process.exit(1);
}
const result = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit" });
process.exit(result.status ?? 1);
