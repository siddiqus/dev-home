import { toApiError } from "./errors";

export interface RequestConfig {
  params?: Record<string, string | number | boolean | null | undefined>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** Statuses that resolve instead of reject. Default: 2xx. */
  validateStatus?: (status: number) => boolean;
  /** Retry a transient failure? Default: GETs yes, POSTs no (see retryPolicy). */
  retry?: boolean;
}

export interface HttpResponse<T = any> {
  data: T;
  status: number;
  /** Response headers, keys lower-cased. */
  headers: Record<string, string>;
}

export interface HttpClient {
  get<T = any>(url: string, config?: RequestConfig): Promise<HttpResponse<T>>;
  post<T = any>(url: string, data?: unknown, config?: RequestConfig): Promise<HttpResponse<T>>;
}

/**
 * Failures worth one more try: a flaky connection (status 0, which also covers
 * CORS-blocked gateway errors) and the upstream being briefly unwell. A 429 or
 * rate-limited 403 is deliberately absent — retrying those digs the hole
 * deeper; the caller is told to wait instead (see describeApiError).
 */
const RETRYABLE_STATUSES = new Set([0, 502, 503, 504]);

/**
 * One extra attempt, after a short pause. Tuned for the common case on a phone:
 * a single dropped request on mobile data, which succeeds immediately after.
 * Tests set `delayMs` to 0 so failure paths don't sit in a timer.
 */
export const retryPolicy = { attempts: 2, delayMs: 600 };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Minimal fetch wrapper. Absolute URLs bypass `baseURL`; null/undefined params
 * are dropped; JSON bodies are parsed (text otherwise). Every failure, HTTP or
 * network, rejects with an ApiError via toApiError. Transient failures are
 * retried per retryPolicy; see `retry` on RequestConfig.
 */
export async function request<T = any>(
  method: string,
  url: string,
  config: RequestConfig & { data?: unknown } = {},
): Promise<HttpResponse<T>> {
  // POSTs are not retried by default: most are writes, and a merge or an
  // approval replayed after a response we never saw is not idempotent.
  const mayRetry = config.retry ?? method.toLowerCase() === "get";

  for (let attempt = 1; ; attempt++) {
    try {
      return await attemptRequest<T>(method, url, config);
    } catch (err) {
      const apiError = toApiError(err);
      const lastAttempt = attempt >= retryPolicy.attempts;
      // An aborted request rejects like a network failure; a new tab or a
      // refresh superseded it, so there is nothing to retry.
      if (!mayRetry || lastAttempt || config.signal?.aborted) throw apiError;
      if (!RETRYABLE_STATUSES.has(apiError.status)) throw apiError;
      await sleep(retryPolicy.delayMs);
      if (config.signal?.aborted) throw apiError;
    }
  }
}

/** One round trip. Throws the raw failure; `request` normalizes and retries. */
async function attemptRequest<T>(
  method: string,
  url: string,
  { params, headers, signal, validateStatus, data }: RequestConfig & { data?: unknown },
): Promise<HttpResponse<T>> {
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v !== undefined && v !== null) query.append(k, String(v));
  }
  const qs = query.toString();
  const fullUrl = qs ? `${url}${url.includes("?") ? "&" : "?"}${qs}` : url;
  const hasBody = data !== undefined;
  const reqHeaders: Record<string, string> = {
    ...(hasBody ? { "Content-Type": "application/json" } : {}),
    ...headers,
  };

  let status: number;
  let body: any;
  let resHeaders: Record<string, string>;
  try {
    const res = await fetch(fullUrl, {
      method: method.toUpperCase(),
      headers: reqHeaders,
      body: hasBody ? JSON.stringify(data) : undefined,
      signal,
    });
    status = res.status;
    resHeaders = Object.fromEntries(res.headers.entries());
    const text = await res.text();
    try {
      body = text ? JSON.parse(text) : "";
    } catch {
      body = text;
    }
  } catch (err) {
    throw toApiError(err);
  }
  const ok = validateStatus ? validateStatus(status) : status >= 200 && status < 300;
  if (!ok) {
    throw toApiError({
      response: { status, data: body, headers: resHeaders },
      message: `Request failed with status code ${status}`,
    });
  }
  return { data: body as T, status, headers: resHeaders };
}

/** A client bound to a base URL and default headers (per-call headers win). */
export function createClient(baseURL: string, defaultHeaders: Record<string, string>): HttpClient {
  const resolve = (url: string) => (/^https?:\/\//i.test(url) ? url : `${baseURL}${url}`);
  const merge = (config: RequestConfig = {}) => ({
    ...config,
    headers: { ...defaultHeaders, ...config.headers },
  });
  return {
    get: (url, config) => request("get", resolve(url), merge(config)),
    post: (url, data, config) => request("post", resolve(url), { ...merge(config), data }),
  };
}
