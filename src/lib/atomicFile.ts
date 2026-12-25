import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Durable, private file replacement shared by every CLI writer that persists
 * bearer tokens or client configuration.
 *
 * Replacement is: create a randomized temp file in the destination directory
 * with O_EXCL and 0600, write, fsync, rename over the destination, then fsync
 * the directory. A crash therefore leaves either the old or the new file, never
 * a truncated one, and the secret is never readable by other users at any point.
 */

export function isMissingFile(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

export function lstatIfPresent(filePath: string): fs.Stats | null {
  try {
    return fs.lstatSync(filePath);
  } catch (cause) {
    if (isMissingFile(cause)) return null;
    throw cause;
  }
}

export function assertRegularFile(filePath: string, stats: fs.Stats): void {
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new Error(`refusing non-regular config path ${filePath}`);
  }
}

export function secureMode(filePath: string, mode: number): void {
  if (process.platform !== "win32") fs.chmodSync(filePath, mode);
}

/** Creates (if needed) and locks down a directory to 0700. */
export function ensurePrivateDirectory(directory: string): void {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  secureMode(directory, 0o700);
}

export function fsyncDirectory(directory: string): void {
  if (process.platform === "win32") return;
  let fd: number | undefined;
  try {
    fd = fs.openSync(directory, fs.constants.O_RDONLY);
    fs.fsyncSync(fd);
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    if (code !== "EINVAL" && code !== "ENOTSUP" && code !== "EISDIR") throw cause;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** Test seam: lets tests simulate a failing rename without monkey-patching fs. */
export type AtomicWriteHooks = {
  beforeRename?: (tempPath: string) => void;
};

/**
 * Atomically replaces `filePath` with `contents`, mode 0600.
 * Refuses to replace a symlink or other non-regular file. On any failure the
 * temp file is removed and the destination is left exactly as it was.
 */
export function atomicWritePrivateFile(
  filePath: string,
  contents: Buffer | string,
  hooks: AtomicWriteHooks = {}
): void {
  const directory = path.dirname(filePath);
  const existing = lstatIfPresent(filePath);
  if (existing) assertRegularFile(filePath, existing);

  const tempPath = path.join(
    directory,
    `.${path.basename(filePath)}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`
  );
  let fd: number | undefined;
  try {
    fd = fs.openSync(
      tempPath,
      fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
      0o600
    );
    fs.writeFileSync(fd, contents);
    if (process.platform !== "win32") fs.fchmodSync(fd, 0o600);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    hooks.beforeRename?.(tempPath);
    fs.renameSync(tempPath, filePath);
    secureMode(filePath, 0o600);
    fsyncDirectory(directory);
  } catch (cause) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Preserve the original failure.
      }
    }
    try {
      fs.unlinkSync(tempPath);
    } catch {
      // Already renamed or never created; the randomized path holds no secret
      // that outlives this process' failure either way.
    }
    throw cause;
  }
}
