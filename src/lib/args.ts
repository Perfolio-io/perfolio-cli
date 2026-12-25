/**
 * Minimal, dependency-free argument parser.
 *
 * Supports:
 *   - positionals:        pfl log some words
 *   - long flags:         --json            (boolean true)
 *   - long flags w/ value: --client cursor  or  --client=cursor
 *   - short flags:        -m "text"         or  -m="text"
 *   - the -- terminator:  everything after -- is treated as positional
 *
 * Kept pure (no process.argv access) so it is trivially unit-testable.
 */

export type ParsedArgs = {
  positionals: string[];
  flags: Record<string, string | boolean>;
};

/** Flags that must be treated as booleans even if followed by a positional. */
const KNOWN_BOOLEAN_FLAGS = new Set([
  "force",
  "json",
  "help",
  "version",
  "stdin",
  "no-verify",
  "yes",
  "all",
]);

function normalizeKey(key: string): string {
  return key.replace(/^-+/, "");
}

export function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  let terminatorSeen = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (terminatorSeen) {
      positionals.push(arg);
      continue;
    }
    if (arg === "--") {
      terminatorSeen = true;
      continue;
    }

    if (arg.startsWith("-") && arg !== "-") {
      // --key=value or -k=value
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        const key = normalizeKey(arg.slice(0, eq));
        flags[key] = arg.slice(eq + 1);
        continue;
      }

      const key = normalizeKey(arg);
      const next = argv[i + 1];
      const nextIsValue =
        next !== undefined && !(next.startsWith("-") && next !== "-");

      if (KNOWN_BOOLEAN_FLAGS.has(key) || !nextIsValue) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++; // consume the value
      }
      continue;
    }

    positionals.push(arg);
  }

  return { positionals, flags };
}

/**
 * Reads a flag by any of its aliases, returning the first present value.
 */
export function getFlag(
  args: ParsedArgs,
  names: string[]
): string | boolean | undefined {
  for (const name of names) {
    if (name in args.flags) return args.flags[name];
  }
  return undefined;
}

/** Reads a flag as a trimmed string, or undefined if absent / boolean-only. */
export function getStringFlag(
  args: ParsedArgs,
  names: string[]
): string | undefined {
  const value = getFlag(args, names);
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** Reads a flag as a boolean (present-as-true or explicit truthy string). */
export function getBoolFlag(args: ParsedArgs, names: string[]): boolean {
  const value = getFlag(args, names);
  if (value === true) return true;
  if (typeof value === "string") {
    return value.toLowerCase() === "true" || value === "1" || value === "yes";
  }
  return false;
}
