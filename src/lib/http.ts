/**
 * Thin HTTP helper around the global fetch (Node 18+), adding: a hard timeout,
 * bounded retries for transient failures (network errors and 5xx/429), and a
 * normalized result shape so commands never deal with raw fetch/JSON errors.
 */

export type HttpResult<T = unknown> = {
  ok: boolean;
  status: number;
  data: T | null;
  /** Populated when the request never got an HTTP response (DNS, timeout, …). */
  networkError?: string;
};

export type PostOptions = {
  token?: string;
  timeoutMs?: number;
  retries?: number;
};

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_RETRIES = 2;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function once<T>(
  url: string,
  body: unknown,
  token: string | undefined,
  timeoutMs: number
): Promise<HttpResult<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "perfolio-cli",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body ?? {}),
      signal: controller.signal,
    });

    let data: T | null = null;
    const raw = await res.text();
    if (raw) {
      try {
        data = JSON.parse(raw) as T;
      } catch {
        data = null;
      }
    }
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    const message =
      err instanceof Error && err.name === "AbortError"
        ? `request timed out after ${timeoutMs}ms`
        : err instanceof Error
        ? err.message
        : "unknown network error";
    return { ok: false, status: 0, data: null, networkError: message };
  } finally {
    clearTimeout(timer);
  }
}

/** Whether a result is worth retrying (transient). 4xx (except 429) are not. */
function isRetryable(result: HttpResult): boolean {
  if (result.networkError) return true;
  if (result.status === 429) return true;
  if (result.status >= 500) return true;
  return false;
}

export async function postJson<T = unknown>(
  url: string,
  body: unknown,
  opts: PostOptions = {}
): Promise<HttpResult<T>> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = opts.retries ?? DEFAULT_RETRIES;

  let attempt = 0;
  let last: HttpResult<T> = { ok: false, status: 0, data: null };
  while (attempt <= maxRetries) {
    last = await once<T>(url, body, opts.token, timeoutMs);
    if (last.ok || !isRetryable(last)) return last;
    attempt++;
    if (attempt <= maxRetries) {
      // Exponential backoff with a small floor: 400ms, 800ms, …
      await sleep(400 * 2 ** (attempt - 1));
    }
  }
  return last;
}
