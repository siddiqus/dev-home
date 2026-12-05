import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { httpMock, useFetchAdapter } from "../../test/fetchAdapter";
import { answerPrGraphql, prNode } from "../../test/githubPrs";
import { saveSettings, type AppSettings } from "../../services/config";
import { clearRequiredContextsCache, getPrs, getReviews, resetPrDetailCache } from "./index";
import { forgetPrDetailMemory } from "./prDetails";

useFetchAdapter();

const BASE_SETTINGS: AppSettings = {
  jiraBaseUrl: "https://example.atlassian.net",
  jiraEmail: "user@example.com",
  jiraApiToken: "jira-token",
  githubToken: "gh-token",
  githubUsername: "testuser",
  githubOrg: "test-org",
  hiddenTabs: [],
};
const CACHE_KEY = "dev-home-pr-detail-cache";

let adapter: ReturnType<typeof vi.fn>;
/** Detail nodes by id; the light search lists them in `order`. */
let db: Map<string, any>;
let order: string[];
/** Search results for the review lists, by qualifier. */
let reviewLists: Record<string, string[]>;
let failDetails: boolean;
/** Ids the light search lists but GitHub can no longer return. */
let hidden: Set<string>;

function put(...nodes: any[]) {
  for (const n of nodes) {
    db.set(n.id, n);
    if (!order.includes(n.id)) order.push(n.id);
  }
}

function bodies(match: string): any[] {
  return adapter.mock.calls
    .map(([c]) => c)
    .filter((c: any) => String(c.url).endsWith("/graphql"))
    .map((c: any) => JSON.parse(c.data))
    .filter((b: any) => b.query.includes(match));
}

const detailRequests = (): string[][] => bodies("PRDetails").map((b) => b.variables.ids);
const detailIds = () => detailRequests().flat();
const lightRequests = () => bodies("PRFingerprints");

/** Move the clock past the window in which identical light searches are shared. */
function later() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 10_000);
}

beforeEach(() => {
  localStorage.clear();
  saveSettings(BASE_SETTINGS);
  clearRequiredContextsCache();
  resetPrDetailCache();
  db = new Map();
  order = [];
  reviewLists = {};
  failDetails = false;
  hidden = new Set();
  adapter = vi.fn(async (config: any) => {
    const answer = answerPrGraphql(config, {
      search: ({ query }) => {
        const kind = String(query).split(":")[0];
        const ids = kind in reviewLists ? reviewLists[kind] : kind === "author" ? order : [];
        return { nodes: ids.map((id) => db.get(id)) };
      },
      node: (id) => (hidden.has(id) ? null : (db.get(id) ?? null)),
    });
    if (answer) {
      if (failDetails && String(config.data).includes("PRDetails")) {
        throw Object.assign(new Error("boom"), { response: { status: 502, data: {} } });
      }
      return answer;
    }
    throw Object.assign(new Error("Not Found"), { response: { status: 404, data: {} }, config });
  });
  httpMock.adapter = adapter as any;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("PR detail cache", () => {
  it("makes no detail request on a poll where nothing changed", async () => {
    put(prNode(1), prNode(2), prNode(3));
    const first = await getPrs();
    expect(detailIds()).toEqual(["PR_test-org/app#1", "PR_test-org/app#2", "PR_test-org/app#3"]);

    later();
    adapter.mockClear();
    const second = await getPrs();
    expect(lightRequests()).toHaveLength(1);
    expect(detailRequests()).toEqual([]);
    expect(second).toEqual(first);
  });

  it("refetches only the PR whose updatedAt moved", async () => {
    put(prNode(1), prNode(2), prNode(3));
    await getPrs();

    later();
    adapter.mockClear();
    put(prNode(2, "test-org/app", { updatedAt: "2026-09-05T00:00:00Z", title: "Renamed" }));
    const { prs } = await getPrs();
    expect(detailIds()).toEqual(["PR_test-org/app#2"]);
    expect(prs.map((pr: any) => pr.title)).toEqual(["PR 1", "Renamed", "PR 3"]);
  });

  it.each([
    [
      "a pending check",
      {
        commits: { nodes: [{ commit: { statusCheckRollup: { state: "PENDING" } } }] },
      },
    ],
    [
      "an expected check",
      {
        commits: { nodes: [{ commit: { statusCheckRollup: { state: "EXPECTED" } } }] },
      },
    ],
    ["unknown mergeability", { mergeable: "UNKNOWN" }],
  ])("refetches a PR with %s even when its fingerprint matches", async (_name, extra) => {
    put(prNode(1), prNode(2, "test-org/app", extra));
    await getPrs();

    later();
    adapter.mockClear();
    await getPrs();
    expect(detailIds()).toEqual(["PR_test-org/app#2"]);
  });

  it("refetches a PR once a check finishes, though updatedAt didn't move", async () => {
    const rollup = (state: string) => ({
      commits: { nodes: [{ commit: { statusCheckRollup: { state } } }] },
    });
    put(prNode(1, "test-org/app", rollup("SUCCESS")));
    await getPrs();
    later();
    adapter.mockClear();
    await getPrs();
    expect(detailRequests()).toEqual([]);

    put(prNode(1, "test-org/app", rollup("FAILURE")));
    later();
    adapter.mockClear();
    await getPrs();
    expect(detailIds()).toEqual(["PR_test-org/app#1"]);
  });

  it("refetches a PR when a check re-runs, though the rollup state didn't change", async () => {
    const rollup = (checkRunCount: number) => ({
      commits: {
        nodes: [
          {
            commit: {
              statusCheckRollup: {
                state: "FAILURE",
                contexts: {
                  checkRunCount,
                  statusContextCount: 0,
                  checkRunCountsByState: [{ state: "FAILURE", count: 1 }],
                  statusContextCountsByState: [],
                  nodes: [],
                },
              },
            },
          },
        ],
      },
    });
    put(prNode(1, "test-org/app", rollup(3)));
    await getPrs();
    later();
    adapter.mockClear();
    await getPrs();
    expect(detailRequests()).toEqual([]);

    put(prNode(1, "test-org/app", rollup(4)));
    later();
    adapter.mockClear();
    await getPrs();
    expect(detailIds()).toEqual(["PR_test-org/app#1"]);
  });

  it("asks for ids PR_SEARCH_PAGE_SIZE at a time, in parallel, and returns search order", async () => {
    const nodes = Array.from({ length: 25 }, (_, i) => prNode(i + 1));
    put(...nodes.reverse());

    let arrived = 0;
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const answer = adapter.getMockImplementation() as (config: any) => Promise<any>;
    adapter.mockImplementation(async (config: any) => {
      if (String(config.data).includes("PRDetails")) {
        // Only opens once all three chunks are in flight; sequential requests would hang.
        if (++arrived === 3) open();
        await gate;
      }
      return answer(config);
    });

    const { prs } = await getPrs();
    expect(detailRequests().map((ids) => ids.length)).toEqual([10, 10, 5]);
    expect(prs.map((pr: any) => pr.number)).toEqual(Array.from({ length: 25 }, (_, i) => 25 - i));
  });

  it("keeps at most 6 detail requests in flight", async () => {
    put(...Array.from({ length: 100 }, (_, i) => prNode(i + 1)));
    let inFlight = 0;
    let peak = 0;
    const answer = adapter.getMockImplementation() as (config: any) => Promise<any>;
    adapter.mockImplementation(async (config: any) => {
      if (!String(config.data).includes("PRDetails")) return answer(config);
      peak = Math.max(peak, ++inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      return answer(config);
    });
    const { prs } = await getPrs();
    expect(prs).toHaveLength(100);
    expect(detailRequests()).toHaveLength(10);
    expect(peak).toBe(6);
  });

  it("fails the call when GitHub doesn't return a PR the search just listed", async () => {
    put(prNode(1), prNode(2));
    hidden.add("PR_test-org/app#1");
    await expect(getPrs()).rejects.toThrow(/didn't return every listed PR/);
  });
});

describe("shared requests", () => {
  it("fetches an id that overlapping review searches both return once", async () => {
    put(prNode(1), prNode(2), prNode(3));
    const id = (n: number) => `PR_test-org/app#${n}`;
    reviewLists = {
      "review-requested": [id(1), id(2)],
      "reviewed-by": [id(2), id(3)],
      commenter: [id(3), id(1)],
    };
    const { reviews, reviewing } = await getReviews();
    expect(detailIds().sort()).toEqual([id(1), id(2), id(3)]);
    expect(reviews.map((pr: any) => pr.number)).toEqual([1, 2]);
    expect(reviewing.map((pr: any) => pr.number).sort()).toEqual([1, 2, 3]);
  });

  it("shares one detail request between getPrs and getReviews running together", async () => {
    put(prNode(1), prNode(2));
    reviewLists = { "review-requested": ["PR_test-org/app#1", "PR_test-org/app#2"] };
    await Promise.all([getPrs(), getReviews()]);
    expect(detailIds().sort()).toEqual(["PR_test-org/app#1", "PR_test-org/app#2"]);
  });

  it("shares one light search between concurrent callers of the same search", async () => {
    put(prNode(1));
    await Promise.all([getPrs(), getPrs()]);
    expect(lightRequests()).toHaveLength(1);
    expect(detailRequests()).toHaveLength(1);
  });

  it("shares an identical light search issued a moment later, but not once it is stale", async () => {
    put(prNode(1));
    await getPrs();
    await getPrs();
    expect(lightRequests()).toHaveLength(1);
    later();
    await getPrs();
    expect(lightRequests()).toHaveLength(2);
  });
});

describe("failures and aborts", () => {
  it("fails the call when a detail request fails, and caches nothing from it", async () => {
    put(prNode(1), prNode(2));
    failDetails = true;
    await expect(getPrs()).rejects.toBeDefined();

    failDetails = false;
    later();
    adapter.mockClear();
    const { prs } = await getPrs();
    expect(prs).toHaveLength(2);
    expect(detailIds()).toHaveLength(2);
  });

  it("does not let an aborted call poison the next one", async () => {
    put(prNode(1), prNode(2));
    const answer = adapter.getMockImplementation() as (config: any) => Promise<any>;
    adapter.mockImplementation(async (config: any) => {
      if (String(config.data).includes("PRDetails") && config.signal) {
        await new Promise((_, reject) =>
          config.signal.addEventListener("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          ),
        );
      }
      return answer(config);
    });
    const controller = new AbortController();
    const aborted = getPrs(controller.signal);
    await vi.waitFor(() => expect(detailRequests()).toHaveLength(1));
    controller.abort();
    await expect(aborted).rejects.toBeDefined();

    adapter.mockImplementation(answer);
    later();
    adapter.mockClear();
    const { prs } = await getPrs();
    expect(prs.map((pr: any) => pr.number)).toEqual([1, 2]);
    expect(detailIds()).toHaveLength(2);
  });

  it("keeps a shared request alive while another caller still wants it", async () => {
    put(prNode(1));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const answer = adapter.getMockImplementation() as (config: any) => Promise<any>;
    adapter.mockImplementation(async (config: any) => {
      if (String(config.data).includes("PRDetails")) {
        const cancelled = new Promise<never>((_, reject) =>
          config.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
        );
        await Promise.race([gate, cancelled]);
      }
      return answer(config);
    });
    const controller = new AbortController();
    const first = getPrs(controller.signal);
    const second = getPrs();
    await vi.waitFor(() => expect(detailRequests()).toHaveLength(1));
    controller.abort();
    await expect(first).rejects.toBeDefined();
    release();
    expect((await second).prs).toHaveLength(1);
    expect(detailRequests()).toHaveLength(1);
  });
});

describe("saved detail cache", () => {
  it("is reused after the in-memory copy is lost, as on a page reload", async () => {
    put(prNode(1), prNode(2));
    const first = await getPrs();
    expect(localStorage.getItem(CACHE_KEY)).not.toBeNull();

    forgetPrDetailMemory();
    adapter.mockClear();
    const second = await getPrs();
    expect(detailRequests()).toEqual([]);
    expect(second).toEqual(first);
  });

  it.each([
    ["another account", (saved: any) => ({ ...saved, owner: "someone|else|entirely" })],
    ["another version", (saved: any) => ({ ...saved, version: saved.version + 1 })],
  ])("is ignored when saved for %s", async (_name, change) => {
    put(prNode(1));
    await getPrs();
    localStorage.setItem(
      CACHE_KEY,
      JSON.stringify(change(JSON.parse(localStorage.getItem(CACHE_KEY)!))),
    );

    forgetPrDetailMemory();
    adapter.mockClear();
    await getPrs();
    expect(detailIds()).toEqual(["PR_test-org/app#1"]);
  });

  it("starts cold when the saved copy is garbled", async () => {
    put(prNode(1));
    localStorage.setItem(CACHE_KEY, "{not json");
    await getPrs();
    expect(detailIds()).toEqual(["PR_test-org/app#1"]);
  });

  it("is dropped when settings change", async () => {
    put(prNode(1));
    await getPrs();
    saveSettings({ ...BASE_SETTINGS, githubToken: "other" });
    expect(localStorage.getItem(CACHE_KEY)).toBeNull();
    adapter.mockClear();
    await getPrs();
    expect(detailIds()).toHaveLength(1);
  });

  it("keeps at most 200 PRs, dropping the least recently seen", async () => {
    put(...Array.from({ length: 210 }, (_, i) => prNode(i + 1)));
    await getPrs();
    const saved = JSON.parse(localStorage.getItem(CACHE_KEY)!);
    expect(Object.keys(saved.entries)).toHaveLength(200);
  });

  it("works when the saved copy can't be written", async () => {
    put(prNode(1));
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    const { prs } = await getPrs();
    expect(prs).toHaveLength(1);
    vi.restoreAllMocks();
  });
});
