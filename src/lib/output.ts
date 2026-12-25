/**
 * Tiny, dependency-free console styling.
 *
 * Human-facing messages go to stderr so that machine-readable output (e.g.
 * `pfl log --json`) can own stdout cleanly and be piped without noise. Colors
 * are disabled automatically when stdout is not a TTY or when NO_COLOR is set
 * (https://no-color.org).
 */

const useColor = Boolean(process.stderr.isTTY) && !process.env.NO_COLOR;

function paint(code: string, s: string): string {
  return useColor ? `\x1b[${code}m${s}\x1b[0m` : s;
}

export const style = {
  bold: (s: string) => paint("1", s),
  dim: (s: string) => paint("2", s),
  red: (s: string) => paint("31", s),
  green: (s: string) => paint("32", s),
  yellow: (s: string) => paint("33", s),
  cyan: (s: string) => paint("36", s),
};

export function info(msg: string): void {
  process.stderr.write(`${msg}\n`);
}

export function success(msg: string): void {
  process.stderr.write(`${style.green("✓")} ${msg}\n`);
}

export function warn(msg: string): void {
  process.stderr.write(`${style.yellow("!")} ${msg}\n`);
}

export function error(msg: string): void {
  process.stderr.write(`${style.red("✗")} ${msg}\n`);
}

/** Machine-readable output → stdout. */
export function stdout(msg: string): void {
  process.stdout.write(`${msg}\n`);
}

/** Masks a secret for display, keeping only a recognizable prefix. */
export function maskToken(token: string): string {
  if (!token) return "";
  if (token.length <= 16) return `${token.slice(0, 4)}…`;
  return `${token.slice(0, 13)}…${token.slice(-4)}`;
}
