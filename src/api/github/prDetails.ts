import { SETTINGS_EVENT, accountIdentity, loadSettings } from "../../services/config";
import { githubGraphql } from "../http/github";
import { OWN_PR_COMMENTS_BY_ID_QUERY, PR_DETAILS_QUERY, PR_LIGHT_SEARCH_QUERY } from "./queries";

/**
 * PRs per request for the lookups that carry full PR detail (own open PRs, their
 * comments, and the review plate). Each node drags in checks, reviews, threads
 * and comments, and a bigger request runs past GitHub's ~10s gateway timeout
 * (502/504). The browser never sees that status — the gateway's error response
 * carries no CORS headers, so fetch rejects with a bare "Failed to fetch" — so
 * the only symptom is an unexplained failure once you have enough open PRs.
 * Keep every full-detail request on this one number.
 */
export const PR_SEARCH_PAGE_SIZE = 10;

const LIGHT_PAGE_SIZE = 100;
const MAX_CONCURRENT_REQUESTS = 6;
/** An identical light search started within this long of one still shares its result. */
const LIGHT_SHARE_MS = 3000;

const DETAIL_CACHE_KEY = "dev-home-pr-detail-cache";
const DETAIL_CACHE_VERSION = 1;
const DETAIL_CACHE_MAX_ENTRIES = 200;
/** Cap on the saved copy's size, so it can't squeeze the app's other localStorage users out. */
const DETAIL_CACHE_MAX_CHARS = 1_500_000;

let active = 0;
const waiting: (() => void)[] = [];

/** Run `run` once fewer than MAX_CONCURRENT_REQUESTS detail requests are in flight. */
async function limited<T>(run: () => Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENT_REQUESTS)
    await new Promise<void>((resolve) => waiting.push(resolve));
  else active++;
  try {
    return await run();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

interface Flight<T> {
  promise: Promise<T>;
  controller: AbortController;
  waiters: number;
  settled: boolean;
  startedAt: number;
  abandon: () => void;
}

function startFlight<T>(run: (signal: AbortSignal) => Promise<T>, abandon: () => void): Flight<T> {
  const controller = new AbortController();
  const flight: Flight<T> = {
    controller,
    waiters: 0,
    settled: false,
    startedAt: Date.now(),
    abandon,
    promise: run(controller.signal),
  };
  const settle = () => {
    flight.settled = true;
  };
  flight.promise.then(settle, settle);
  return flight;
}

/**
 * Wait on a flight shared between callers. An aborting caller rejects at once,
 * but the request itself is only cancelled (and forgotten) when no caller is left.
 */
function waitFor<T>(flight: Flight<T>, signal?: AbortSignal): Promise<T> {
  flight.waiters++;
  if (!signal) return flight.promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      if (--flight.waiters === 0 && !flight.settled) {
        flight.abandon();
        flight.controller.abort();
      }
    };
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    flight.promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** The nodes `ids` resolved to by `query`; one that GitHub can't return (deleted, no access) is dropped. */
async function requestNodes(
  query: string,
  ids: string[],
  signal: AbortSignal | undefined,
): Promise<Map<string, any>> {
  const result = await githubGraphql<{ nodes: (any | null)[] }>(
    query,
    { ids },
    { signal, allowPartial: true },
  );
  const found = new Map<string, any>();
  for (const n of result.nodes || []) if (n?.id) found.set(n.id, n);
  return found;
}

async function searchPages(search: string, signal: AbortSignal): Promise<any[]> {
  const nodes: any[] = [];
  let after: string | null = null;
  do {
    const result: {
      search: { nodes: any[]; pageInfo?: { hasNextPage: boolean; endCursor: string | null } };
    } = await githubGraphql(
      PR_LIGHT_SEARCH_QUERY,
      { query: search, first: LIGHT_PAGE_SIZE, after },
      { signal },
    );
    nodes.push(...(result.search?.nodes || []).filter((n) => n?.id));
    after = result.search?.pageInfo?.hasNextPage ? result.search.pageInfo.endCursor : null;
  } while (after);
  return nodes;
}

const lightFlights = new Map<string, Flight<any[]>>();

/**
 * Every PR matching `search`, as fingerprint nodes (see PR_LIGHT_SEARCH_QUERY),
 * in search order. Concurrent and near-simultaneous identical searches (My PRs
 * and Mentions both list the user's open PRs) share one request; a failed or
 * abandoned one isn't kept. Callers must not mutate the result.
 */
export async function lightSearch(search: string, signal?: AbortSignal): Promise<any[]> {
  let flight = lightFlights.get(search);
  if (flight?.settled && Date.now() - flight.startedAt >= LIGHT_SHARE_MS) flight = undefined;
  if (!flight) {
    const forget = () => {
      if (lightFlights.get(search) === flight) lightFlights.delete(search);
    };
    flight = startFlight((s) => searchPages(search, s), forget);
    flight.promise.catch(forget);
    lightFlights.set(search, flight);
  }
  return waitFor(flight, signal);
}

const rollup = (n: any) => n.commits?.nodes?.[0]?.commit?.statusCheckRollup;
const rollupState = (n: any): string => rollup(n)?.state ?? "";

function rollupCounts(n: any): string {
  const c = rollup(n)?.contexts;
  if (!c) return "";
  const byState = (list: any[] | undefined) =>
    (list ?? [])
      .map((s) => `${s.state}:${s.count}`)
      .sort()
      .join(",");
  return [
    c.checkRunCount,
    c.statusContextCount,
    byState(c.checkRunCountsByState),
    byState(c.statusContextCountsByState),
  ].join("/");
}

function fingerprint(n: any): string {
  return [
    n.updatedAt,
    n.headRefOid,
    n.mergeable,
    n.reviewDecision,
    n.mergeQueueEntry ? "queued" : "",
    rollupState(n),
    rollupCounts(n),
  ].join("|");
}

/** These change without bumping `updatedAt`, so a PR in either state is always refetched. */
function isSettling(n: any): boolean {
  const state = rollupState(n);
  return state === "PENDING" || state === "EXPECTED" || n.mergeable === "UNKNOWN";
}

interface DetailEntry {
  fingerprint: string;
  node: any;
  seenAt: number;
}

let detailCache = new Map<string, DetailEntry>();
let detailCacheOwner: string | null = null;
let detailCacheDirty = false;

function readSavedDetails(owner: string): Map<string, DetailEntry> {
  try {
    const saved = JSON.parse(localStorage.getItem(DETAIL_CACHE_KEY) || "null");
    if (saved?.version === DETAIL_CACHE_VERSION && saved.owner === owner && saved.entries) {
      return new Map(Object.entries(saved.entries as Record<string, DetailEntry>));
    }
  } catch {
    // Garbled copy: start cold.
  }
  return new Map();
}

/** The detail cache for the current account, read back from storage on first use or after an account change. */
function details(): Map<string, DetailEntry> {
  const owner = accountIdentity(loadSettings());
  if (detailCacheOwner !== owner) {
    detailCache = readSavedDetails(owner);
    detailCacheOwner = owner;
  }
  return detailCache;
}

function pruneDetails(): void {
  const excess = detailCache.size - DETAIL_CACHE_MAX_ENTRIES;
  if (excess <= 0) return;
  const oldest = [...detailCache].sort((a, b) => a[1].seenAt - b[1].seenAt).slice(0, excess);
  for (const [id] of oldest) detailCache.delete(id);
}

function saveDetails(): void {
  if (!detailCacheDirty) return;
  detailCacheDirty = false;
  try {
    const entries: Record<string, DetailEntry> = {};
    let size = 0;
    for (const [id, entry] of [...detailCache].sort((a, b) => b[1].seenAt - a[1].seenAt)) {
      size += JSON.stringify(entry).length;
      if (size > DETAIL_CACHE_MAX_CHARS) break;
      entries[id] = entry;
    }
    localStorage.setItem(
      DETAIL_CACHE_KEY,
      JSON.stringify({ version: DETAIL_CACHE_VERSION, owner: detailCacheOwner, entries }),
    );
  } catch {
    // Quota or storage unavailable: memory stays the only copy.
  }
}

const detailFlights = new Map<string, Flight<Map<string, any>>>();

/**
 * Detail nodes for `ids`. An id already being fetched (by another list, or an
 * overlapping search) joins that request instead of starting its own; the rest
 * go PR_SEARCH_PAGE_SIZE per request, in parallel. A request that fails or is
 * abandoned caches nothing.
 */
async function fetchDetails(ids: string[], signal?: AbortSignal): Promise<Map<string, any>> {
  const joined = new Set<Flight<Map<string, any>>>();
  const fresh: string[] = [];
  for (const id of new Set(ids)) {
    const flight = detailFlights.get(id);
    if (flight) joined.add(flight);
    else fresh.push(id);
  }
  for (const batch of chunks(fresh, PR_SEARCH_PAGE_SIZE)) {
    const forget = () => {
      for (const id of batch) if (detailFlights.get(id) === flight) detailFlights.delete(id);
    };
    const flight: Flight<Map<string, any>> = startFlight(
      (s) =>
        limited(() => requestNodes(PR_DETAILS_QUERY, batch, s)).then((found) => {
          const store = details();
          const now = Date.now();
          for (const [id, node] of found) {
            store.set(id, { fingerprint: fingerprint(node), node, seenAt: now });
          }
          detailCacheDirty = true;
          pruneDetails();
          return found;
        }),
      forget,
    );
    flight.promise.then(forget, forget);
    for (const id of batch) detailFlights.set(id, flight);
    joined.add(flight);
  }
  const found = new Map<string, any>();
  for (const batch of await Promise.all([...joined].map((f) => waitFor(f, signal)))) {
    for (const [id, node] of batch) found.set(id, node);
  }
  return found;
}

/**
 * Full detail nodes for fingerprint nodes from lightSearch, in the same order.
 * A cached node is reused while its fingerprint matches, unless a pending check
 * or unknown mergeability means GitHub is still settling it; everything else is
 * fetched by id. A listed PR GitHub doesn't return fails the call (the
 * search just listed it, so that's an error such as a timeout, not a deletion).
 */
export async function getPrNodes(light: any[], signal?: AbortSignal): Promise<any[]> {
  const store = details();
  const now = Date.now();
  const byId = new Map<string, any>();
  const stale: string[] = [];
  for (const l of light) {
    const entry = store.get(l.id);
    if (entry && !isSettling(l) && entry.fingerprint === fingerprint(l)) {
      entry.seenAt = now;
      byId.set(l.id, entry.node);
    } else {
      stale.push(l.id);
    }
  }
  if (stale.length > 0) {
    try {
      for (const [id, node] of await fetchDetails(stale, signal)) byId.set(id, node);
    } finally {
      saveDetails();
    }
  }
  if (light.some((l) => !byId.has(l.id))) {
    throw new Error("GitHub didn't return every listed PR's details; try again.");
  }
  return light.map((l) => byId.get(l.id));
}

/**
 * Comment bodies on the user's open PRs (see OWN_PR_COMMENTS_BY_ID_QUERY), for
 * the fingerprint nodes of lightSearch, PR_SEARCH_PAGE_SIZE per request in
 * parallel. Not cached: editing a comment needn't bump the PR's `updatedAt`.
 */
export async function getOwnPrCommentNodes(light: any[], signal?: AbortSignal): Promise<any[]> {
  const found = new Map<string, any>();
  await Promise.all(
    chunks(
      light.map((l) => l.id),
      PR_SEARCH_PAGE_SIZE,
    ).map(async (batch) => {
      const nodes = await limited(() => requestNodes(OWN_PR_COMMENTS_BY_ID_QUERY, batch, signal));
      for (const [id, node] of nodes) found.set(id, node);
    }),
  );
  return light.map((l) => found.get(l.id)).filter(Boolean);
}

/** Drop every cached PR detail and shared search, in memory and saved (settings changed). */
export function resetPrDetailCache(): void {
  forgetPrDetailMemory();
  try {
    localStorage.removeItem(DETAIL_CACHE_KEY);
  } catch {
    // Storage unavailable: nothing saved.
  }
}

/** Test helper: drop the in-memory caches but keep the saved copy, as a page reload does. */
export function forgetPrDetailMemory(): void {
  detailCache = new Map();
  detailCacheOwner = null;
  detailCacheDirty = false;
  lightFlights.clear();
}

if (typeof window !== "undefined") {
  window.addEventListener(SETTINGS_EVENT, resetPrDetailCache);
}
