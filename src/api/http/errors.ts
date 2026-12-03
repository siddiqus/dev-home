/**
 * Error thrown by every API call. `response.data.error` mirrors the old server
 * error body so existing UI code (`err.response?.data?.error || err.message`)
 * keeps working unchanged.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly response: { status: number; data: { error: string } };
  /** Epoch ms when a rate limit lifts, when the response said so. */
  readonly resetAt?: number;

  constructor(status: number, message: string, resetAt?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.response = { status, data: { error: message } };
    this.resetAt = resetAt;
  }
}

/**
 * When a rate-limited response says the limit lifts, as epoch ms.
 * GitHub sends `x-ratelimit-reset` (epoch seconds) on a primary-limit 403, and
 * `retry-after` (delay in seconds) on a secondary one.
 */
function resetAtFrom(headers: Record<string, string> | undefined): number | undefined {
  if (!headers) return undefined;
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;

  const retryAfter = Number(lower["retry-after"]);
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Date.now() + retryAfter * 1000;

  const reset = Number(lower["x-ratelimit-reset"]);
  if (Number.isFinite(reset) && reset > 0) return reset * 1000;

  return undefined;
}

/** Normalize fetch / proxy / GitHub / Jira errors. Status 0 = network or CORS failure. */
export function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  const e = err as {
    message?: string;
    response?: { status?: number; data?: any; headers?: Record<string, string> };
  };
  const data = e?.response?.data;
  const fromBody =
    data && typeof data === "object"
      ? data.error ||
        (Array.isArray(data.errorMessages) ? data.errorMessages[0] : undefined) ||
        data.message
      : undefined;
  return new ApiError(
    e?.response?.status ?? 0,
    String(fromBody || e?.message || "Request failed"),
    resetAtFrom(e?.response?.headers),
  );
}

/** Rate limiting arrives as a 403 or 429 whose body says so; a plain 403 is a permission problem. */
function isRateLimit(status: number, message: string): boolean {
  if (status === 429) return true;
  return status === 403 && /rate limit|secondary limit|abuse/i.test(message);
}

/** "in 4 min" / "in 35s" until `at`, or null if it has passed. */
function timeUntil(at: number | undefined): string | null {
  if (!at) return null;
  const seconds = Math.ceil((at - Date.now()) / 1000);
  if (seconds <= 0) return null;
  return seconds < 60 ? `in ${seconds}s` : `in ${Math.ceil(seconds / 60)} min`;
}

/**
 * A message worth showing a user. Raw failures are opaque — a timed-out or
 * CORS-blocked request surfaces as the browser's bare "Failed to fetch", and a
 * rate limit as a wall of GitHub prose — so the cases we can recognize get
 * plain words and, where there is one, the thing to do about it. Anything we
 * don't recognize keeps its original message.
 */
export function describeApiError(err: unknown): string {
  const { status, message, resetAt } = toApiError(err);

  // Status 0: fetch itself rejected. No network, or a response the browser
  // refused to hand over — including gateway errors, which come back without
  // CORS headers, so a GitHub timeout lands here rather than as a 502.
  if (status === 0) return "couldn't reach the server — check your connection, then retry";

  if (isRateLimit(status, message)) {
    const when = timeUntil(resetAt);
    return `API rate limit reached${when ? ` — retry ${when}` : " — retry in a few minutes"}`;
  }

  if (status === 401) return `${message} — check your tokens in Settings`;

  if (status >= 500) return `the service is down or overloaded (HTTP ${status}) — retry shortly`;

  return message;
}
