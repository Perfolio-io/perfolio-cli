import { DEFAULT_API_BASE_URL, isDefaultOrigin, isLoopbackHost } from "./config";
import { confirm } from "./prompt";
import { error, info, style, warn } from "./output";
/**
 * The bearer token is not bound to the origin it was issued for, so a mistyped
 * `--api-url` or a stale `PERFOLIO_API_URL` would send it to another host.
 * These helpers make the destination explicit before the CLI persists the
 * origin or copies the token into another program's configuration.
 */
export type OriginClass = "default" | "loopback" | "custom";
export function classifyOrigin(baseUrl: string): OriginClass {
  if (isDefaultOrigin(baseUrl)) return "default";
  try {
    return isLoopbackHost(new URL(baseUrl).hostname) ? "loopback" : "custom";
  } catch {
    return "custom";
  }
}
/** `true`/`false` for an answer, `null` when no human can be asked (no TTY). */
export type ConfirmFn = (question: string) => Promise<boolean | null>;
export type TrustOptions = {
  /** What is about to happen, e.g. "save this API URL" (used in the prompt). */
  action: string;
  /** `--yes`: confirmed non-interactively. */
  yes: boolean;
  confirmFn?: ConfirmFn;
};
/**
 * Resolves true when it is fine to proceed with `baseUrl`:
 *  - the canonical origin and loopback hosts need no confirmation;
 *  - any other https origin needs an interactive "y" or `--yes`; without a TTY
 *    and without `--yes` it is refused with instructions.
 */
export async function ensureTrustedOrigin(baseUrl: string, options: TrustOptions): Promise<boolean> {
  if (classifyOrigin(baseUrl) !== "custom") return true;
  warn(`${baseUrl} is not ${DEFAULT_API_BASE_URL}. Your Perfolio token will be sent there.`);
  if (options.yes) return true;
  const answer = await (options.confirmFn ?? confirm)(`${style.cyan("?")} Continue and ${options.action}? [y/N] `);
  if (answer === null) {
    error("Refusing without confirmation. Re-run interactively, or pass --yes if you trust this origin.");
    return false;
  }
  if (!answer) info("Cancelled.");
  return answer;
}
/** One-line notice for commands that only use the origin (no confirmation). */
export function noteCustomOrigin(baseUrl: string): void {
  if (classifyOrigin(baseUrl) === "custom") {
    warn(`Using ${baseUrl} instead of ${DEFAULT_API_BASE_URL}; your token is sent there.`);
  }
}
