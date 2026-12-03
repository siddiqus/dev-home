import { describe, it, expect, vi, afterEach } from "vitest";
import { ApiError, describeApiError, toApiError } from "./errors";

describe("ApiError", () => {
  it("constructs with message and status", () => {
    const err = new ApiError(404, "nope");
    expect(err.message).toBe("nope");
    expect(err.status).toBe(404);
    expect(err.response.status).toBe(404);
    expect(err.response.data.error).toBe("nope");
    expect(err instanceof Error).toBe(true);
  });
});

describe("toApiError", () => {
  it("returns same instance when given an ApiError", () => {
    const err = new ApiError(500, "original");
    expect(toApiError(err)).toBe(err);
  });

  it("picks response.data.error when present", () => {
    const err = {
      message: "outer",
      response: { status: 400, data: { error: "inner error" } },
    };
    const result = toApiError(err);
    expect(result.message).toBe("inner error");
    expect(result.status).toBe(400);
  });

  it("picks response.data.errorMessages[0] when error is absent", () => {
    const err = {
      message: "outer",
      response: { status: 422, data: { errorMessages: ["first msg", "second msg"] } },
    };
    const result = toApiError(err);
    expect(result.message).toBe("first msg");
    expect(result.status).toBe(422);
  });

  it("picks response.data.message when error and errorMessages are absent", () => {
    const err = {
      message: "outer",
      response: { status: 403, data: { message: "data message" } },
    };
    const result = toApiError(err);
    expect(result.message).toBe("data message");
    expect(result.status).toBe(403);
  });

  it("falls back to err.message when response.data has no known field", () => {
    const err = {
      message: "fallback message",
      response: { status: 500, data: {} },
    };
    const result = toApiError(err);
    expect(result.message).toBe("fallback message");
    expect(result.status).toBe(500);
  });

  it("uses status 0 when there is no response", () => {
    const err = { message: "network failure" };
    const result = toApiError(err);
    expect(result.status).toBe(0);
    expect(result.message).toBe("network failure");
  });

  it("handles unknown errors gracefully", () => {
    const result = toApiError(null);
    expect(result.status).toBe(0);
    expect(result.message).toBe("Request failed");
  });

  it("reads the rate-limit reset from x-ratelimit-reset (epoch seconds)", () => {
    const at = Math.floor(Date.now() / 1000) + 300;
    const result = toApiError({
      message: "limited",
      response: { status: 403, data: {}, headers: { "X-RateLimit-Reset": String(at) } },
    });
    expect(result.resetAt).toBe(at * 1000);
  });

  it("reads the rate-limit reset from retry-after (seconds from now)", () => {
    const result = toApiError({
      message: "limited",
      response: { status: 429, data: {}, headers: { "retry-after": "60" } },
    });
    expect(result.resetAt).toBeGreaterThan(Date.now() + 55_000);
    expect(result.resetAt).toBeLessThanOrEqual(Date.now() + 60_000);
  });
});

describe("describeApiError", () => {
  afterEach(() => vi.useRealTimers());

  it("explains a network failure instead of echoing 'Failed to fetch'", () => {
    expect(describeApiError(new ApiError(0, "Failed to fetch"))).toBe(
      "couldn't reach the server — check your connection, then retry",
    );
  });

  it("names a rate limit and when to come back", () => {
    const resetAt = Date.now() + 4 * 60 * 1000;
    const err = new ApiError(403, "API rate limit exceeded for user testuser", resetAt);
    expect(describeApiError(err)).toBe("API rate limit reached — retry in 4 min");
  });

  it("names a rate limit without a time when the response didn't say", () => {
    const err = new ApiError(429, "You have exceeded a secondary rate limit");
    expect(describeApiError(err)).toBe("API rate limit reached — retry in a few minutes");
  });

  it("treats a plain 403 as a permission problem, not a rate limit", () => {
    const err = new ApiError(403, "Resource not accessible by personal access token");
    expect(describeApiError(err)).toBe("Resource not accessible by personal access token");
  });

  it("points a 401 at Settings", () => {
    expect(describeApiError(new ApiError(401, "Bad credentials"))).toBe(
      "Bad credentials — check your tokens in Settings",
    );
  });

  it("says the service is unwell for a 5xx", () => {
    expect(describeApiError(new ApiError(504, "Request failed with status code 504"))).toBe(
      "the service is down or overloaded (HTTP 504) — retry shortly",
    );
  });

  it("passes through a message it can't improve on", () => {
    expect(describeApiError(new ApiError(400, "jql is required"))).toBe("jql is required");
  });
});
