import { useState, useEffect, useCallback, useRef } from "react";
import { JiraIssue, JiraComment, GitHubPR, GitHubComment, GitHubReviewRequest } from "../types";
import { fetchAssignedIssues, fetchIssuesByKeys, fetchRecentMentions } from "../services/jira";
import { fetchOpenPRs, fetchReviewRequests, fetchMentions } from "../services/github";
import {
  accountIdentity,
  credentialsFingerprint,
  loadSettings,
  SETTINGS_EVENT,
} from "../services/config";
import { describeApiError } from "../api/http/errors";
import { ticketKeyOf } from "../utils/tickets";
import { DataSource, isRemoteSource } from "../config/tabData";
import { prNoteKey } from "../utils/prNotes";
import { readCached, writeCached } from "../lib/ttlCache";

const POLLING_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes
const CACHE_KEY = "dev-home-dashboard-cache";
/** Saved data paints at once (labelled with its age) while it refetches; older than this is dropped. */
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** A source that failed, with the line shown for it in the error banner. */
export interface SourceFailure {
  source: DataSource;
  message: string;
}

interface DashboardData {
  /** Issues assigned to the user (fetchAssignedIssues only). */
  assignedJiraIssues: JiraIssue[];
  /** Non-assigned issues referenced by PRs/reviews, fetched for enrichment. */
  extraJiraIssues: JiraIssue[];
  jiraComments: JiraComment[];
  githubMentions: GitHubComment[];
  openPRs: GitHubPR[];
  reviewRequests: GitHubReviewRequest[];
  reviewingPRs: GitHubPR[];
}

interface DashboardCacheData extends Partial<DashboardData> {
  /** Pre-split caches stored assigned ∪ extras here; read as assigned for compat. */
  jiraIssues?: JiraIssue[];
  /** accountIdentity() of the settings the cache was written under. */
  owner?: string;
  /** When each source's data was fetched; caches without it seed no source as saved. */
  sourceAt?: Partial<Record<DataSource, number>>;
  timestamp: number;
}

interface LoadedCache {
  data: DashboardData;
  sourceAt: Map<DataSource, number>;
}

const EMPTY_DATA: DashboardData = {
  assignedJiraIssues: [],
  extraJiraIssues: [],
  jiraComments: [],
  githubMentions: [],
  openPRs: [],
  reviewRequests: [],
  reviewingPRs: [],
};

function loadCache(): LoadedCache | null {
  // Discard stale caches and caches written for another account.
  const parsed = readCached<DashboardCacheData>(CACHE_KEY, CACHE_TTL_MS);
  if (!parsed) return null;
  if (parsed.owner !== undefined && parsed.owner !== accountIdentity(loadSettings())) {
    return null;
  }
  const list = <T>(v: T[] | undefined): T[] => (Array.isArray(v) ? v : []);
  const sourceAt = new Map<DataSource, number>();
  for (const [source, at] of Object.entries(parsed.sourceAt ?? {})) {
    if (typeof at === "number" && isRemoteSource(source as DataSource)) {
      sourceAt.set(source as DataSource, at);
    }
  }
  const data: DashboardData = {
    assignedJiraIssues: list(parsed.assignedJiraIssues ?? parsed.jiraIssues),
    extraJiraIssues: list(parsed.extraJiraIssues),
    jiraComments: list(parsed.jiraComments),
    githubMentions: list(parsed.githubMentions),
    openPRs: list(parsed.openPRs),
    reviewRequests: list(parsed.reviewRequests),
    reviewingPRs: list(parsed.reviewingPRs),
  };
  return { data, sourceAt };
}

function saveCache(data: DashboardData, sourceAt: Map<DataSource, number>): void {
  writeCached(CACHE_KEY, {
    ...data,
    owner: accountIdentity(loadSettings()),
    sourceAt: Object.fromEntries(sourceAt),
  });
}

/** Assigned issues followed by enrichment extras not already assigned. */
function mergeIssues(assigned: JiraIssue[], extras: JiraIssue[]): JiraIssue[] {
  const seen = new Set(assigned.map((i) => i.key.toUpperCase()));
  const merged = [...assigned];
  for (const issue of extras) {
    const key = issue.key.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(issue);
  }
  return merged;
}

interface UseDashboardReturn {
  jiraIssues: JiraIssue[];
  assignedJiraIssues: JiraIssue[];
  jiraComments: JiraComment[];
  githubMentions: GitHubComment[];
  openPRs: GitHubPR[];
  reviewRequests: GitHubReviewRequest[];
  reviewingPRs: GitHubPR[];
  /** Remote sources that have completed a fetch (cache-seeded data doesn't count). */
  loadedSources: ReadonlySet<DataSource>;
  /** When each source last completed a fetch (ms since epoch). */
  fetchedAt: ReadonlyMap<DataSource, number>;
  /**
   * Sources showing data saved by an earlier session, with when it was fetched.
   * A source drops out once it fetches this session (it moves to fetchedAt).
   */
  savedAt: ReadonlyMap<DataSource, number>;
  loading: boolean;
  jiraIssuesLoading: boolean;
  jiraCommentsLoading: boolean;
  githubMentionsLoading: boolean;
  openPRsLoading: boolean;
  reviewRequestsLoading: boolean;
  /** Every failure as one line, joined with "; " (views parse this by prefix). */
  error: string | null;
  /** The same failures, per source, so the banner can retry just those. */
  failedSources: readonly SourceFailure[];
  ensure: (sources: DataSource[], opts?: { force?: boolean }) => void;
  refresh: (sources?: DataSource[]) => void;
  /** Swap one refetched PR into the PR lists (see refreshPR); nothing else reloads. */
  patchPR: (pr: GitHubPR) => void;
  refreshKey: number;
  /**
   * Bumps each time polling refetches (the interval, or catching up when the
   * window shows again). Unlike refreshKey it doesn't retire caches, so a view
   * opened later reuses what it had; an open view refreshes its own extras on it.
   */
  pollKey: number;
}

export function useDashboard(active: boolean): UseDashboardReturn {
  const cachedRef = useRef(loadCache());
  const initial = cachedRef.current?.data ?? EMPTY_DATA;
  // Issues strictly assigned to the current user. Unlike jiraIssues, this is
  // never merged with PR-referenced tickets, so it stays clean for "My Tasks".
  const [assignedJiraIssues, setAssignedJiraIssues] = useState<JiraIssue[]>(
    initial.assignedJiraIssues,
  );
  const [jiraIssues, setJiraIssues] = useState<JiraIssue[]>(() =>
    mergeIssues(initial.assignedJiraIssues, initial.extraJiraIssues),
  );
  const [jiraComments, setJiraComments] = useState<JiraComment[]>(initial.jiraComments);
  const [githubMentions, setGithubMentions] = useState<GitHubComment[]>(initial.githubMentions);
  const [openPRs, setOpenPRs] = useState<GitHubPR[]>(initial.openPRs);
  const [reviewRequests, setReviewRequests] = useState<GitHubReviewRequest[]>(
    initial.reviewRequests,
  );
  const [reviewingPRs, setReviewingPRs] = useState<GitHubPR[]>(initial.reviewingPRs);
  const [loadedSources, setLoadedSources] = useState<ReadonlySet<DataSource>>(() => new Set());
  const [fetchedAt, setFetchedAt] = useState<ReadonlyMap<DataSource, number>>(() => new Map());
  const [savedAt, setSavedAt] = useState<ReadonlyMap<DataSource, number>>(
    () => new Map(cachedRef.current?.sourceAt),
  );
  const [loading, setLoading] = useState<boolean>(false);
  const [jiraIssuesLoading, setJiraIssuesLoading] = useState<boolean>(false);
  const [jiraCommentsLoading, setJiraCommentsLoading] = useState<boolean>(false);
  const [githubMentionsLoading, setGithubMentionsLoading] = useState<boolean>(false);
  const [openPRsLoading, setOpenPRsLoading] = useState<boolean>(false);
  const [reviewRequestsLoading, setReviewRequestsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  // The same failures as `error`, kept apart so the banner can retry just the
  // sources that failed instead of everything loaded.
  const [failedSources, setFailedSources] = useState<readonly SourceFailure[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);
  const [pollKey, setPollKey] = useState(0);

  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Keep `active` readable from stable callbacks without re-creating them.
  const activeRef = useRef(active);
  activeRef.current = active;

  // Per-source lifecycle tracking. These are refs so repeated ensure() calls on
  // every render / tab change stay idempotent and never refire in-flight work.
  const loadedRef = useRef<Set<DataSource>>(new Set());
  const inFlightRef = useRef<Map<DataSource, AbortController>>(new Map());
  const lastFetchedRef = useRef<Map<DataSource, number>>(new Map());
  // When each source's data on hand was fetched, this session or an earlier one (saved with the cache).
  const sourceAtRef = useRef<Map<DataSource, number>>(new Map(cachedRef.current?.sourceAt));
  // True while at least one requested source is in flight (drives `loading`).
  const anyInFlight = () => inFlightRef.current.size > 0;
  // Bumped when the account changes; work started under an older generation
  // (e.g. enrichment, which has no per-source controller) is discarded.
  const generationRef = useRef(0);

  // Latest per-source data, kept in refs so cross-source enrichment/dedup and
  // cache writes always see current values regardless of React batching.
  const dataRef = useRef<DashboardData>({ ...initial });
  // Enrichment keys currently being fetched, so overlapping triggers don't
  // request the same issues twice.
  const enrichingRef = useRef<Set<string>>(new Set());

  // Mentions (notifications + comments on the user's PRs), retained so the dedup
  // can re-run as review requests arrive.
  const notificationMentionsRef = useRef<GitHubComment[] | null>(null);

  // Per-source error strings, aggregated into the `error` output. A source's
  // entry is cleared on its next success so stale failures don't linger.
  const errorsRef = useRef<Map<DataSource, string>>(new Map());

  const persistCache = useCallback(() => {
    saveCache(dataRef.current, sourceAtRef.current);
  }, []);

  const publishError = useCallback(() => {
    const entries = [...errorsRef.current.entries()];
    setError(entries.length > 0 ? entries.map(([, msg]) => msg).join("; ") : null);
    setFailedSources(entries.map(([source, message]) => ({ source, message })));
  }, []);

  const setSourceError = useCallback(
    (source: DataSource, message: string | null) => {
      if (message === null) {
        errorsRef.current.delete(source);
      } else {
        errorsRef.current.set(source, message);
      }
      publishError();
    },
    [publishError],
  );

  const markLoaded = useCallback((source: DataSource) => {
    const now = Date.now();
    lastFetchedRef.current.set(source, now);
    sourceAtRef.current.set(source, now);
    setFetchedAt(new Map(lastFetchedRef.current));
    setSavedAt((prev) => {
      if (!prev.has(source)) return prev;
      const next = new Map(prev);
      next.delete(source);
      return next;
    });
    if (loadedRef.current.has(source)) return;
    loadedRef.current.add(source);
    setLoadedSources(new Set(loadedRef.current));
  }, []);

  const publishJiraIssues = useCallback(() => {
    const { assignedJiraIssues: assigned, extraJiraIssues: extras } = dataRef.current;
    setJiraIssues(mergeIssues(assigned, extras));
  }, []);

  // Cross-source enrichment: once jiraIssues and a PR source have loaded, fetch
  // Jira tickets referenced by PRs/reviews that aren't assigned to the user.
  // They're kept apart from the assigned list so re-fetching either side never
  // duplicates or drops the other. `refetch` re-requests extras already held
  // (used when the jiraIssues source itself refreshes); otherwise only keys not
  // yet fetched are requested.
  const enrichJiraIssues = useCallback(
    (opts: { refetch?: boolean } = {}) => {
      const loaded = loadedRef.current;
      if (!loaded.has("jiraIssues")) return;
      if (!loaded.has("openPRs") && !loaded.has("reviewRequests")) return;

      const data = dataRef.current;
      const assignedKeys = new Set(data.assignedJiraIssues.map((i) => i.key.toUpperCase()));
      const referenced = new Set<string>();
      for (const pr of [...data.openPRs, ...data.reviewRequests, ...data.reviewingPRs]) {
        const key = ticketKeyOf(pr);
        if (key && !assignedKeys.has(key.toUpperCase())) referenced.add(key.toUpperCase());
      }

      // Drop extras no PR references any more (or that are now assigned).
      const kept = data.extraJiraIssues.filter((i) => referenced.has(i.key.toUpperCase()));
      if (kept.length !== data.extraJiraIssues.length) {
        data.extraJiraIssues = kept;
        publishJiraIssues();
        persistCache();
      }

      const held = new Set(kept.map((i) => i.key.toUpperCase()));
      const missing = [...referenced].filter(
        (k) => !enrichingRef.current.has(k) && (opts.refetch || !held.has(k)),
      );
      if (missing.length === 0) return;

      const generation = generationRef.current;
      for (const k of missing) enrichingRef.current.add(k);
      fetchIssuesByKeys(missing, { withDetail: false })
        .then((fetched) => {
          if (generationRef.current !== generation) return;
          const fresh = new Map(fetched.map((i) => [i.key.toUpperCase(), i]));
          dataRef.current.extraJiraIssues = [
            ...dataRef.current.extraJiraIssues.filter((i) => !fresh.has(i.key.toUpperCase())),
            ...fresh.values(),
          ];
          publishJiraIssues();
          persistCache();
        })
        .catch(() => {})
        .finally(() => {
          if (generationRef.current !== generation) return;
          for (const k of missing) enrichingRef.current.delete(k);
        });
    },
    [persistCache, publishJiraIssues],
  );

  // Drop review_requested notifications for PRs already listed as review
  // requests, and dedupe by comment ID. Runs once mentions are in; review
  // requests re-run it as they arrive.
  const deduplicateMentions = useCallback(() => {
    if (notificationMentionsRef.current === null) return;

    const reviews = dataRef.current.reviewRequests;
    const merged = notificationMentionsRef.current;
    const reviewPRKeys = new Set(reviews.map(prNoteKey));
    const seen = new Set<number | string>();
    const filtered = merged.filter((m) => {
      if (
        m.reason === "review_requested" &&
        reviewPRKeys.has(`${m.repo_full_name}#${m.pr_number}`)
      ) {
        return false;
      }
      if (seen.has(m.id)) return false;
      seen.add(m.id);
      return true;
    });
    dataRef.current.githubMentions = filtered;
    setGithubMentions(filtered);
    persistCache();
  }, [persistCache]);

  // Individual per-source fetchers. Each owns its own AbortController, loading
  // flag, loaded/in-flight bookkeeping, error entry, and cache update. They are
  // invoked exclusively through `ensure`, which handles the skip/force gating.
  const fetchers = useRef<Record<DataSource, (signal: AbortSignal) => Promise<void>>>(
    {} as Record<DataSource, (signal: AbortSignal) => Promise<void>>,
  );

  fetchers.current.jiraIssues = async (signal) => {
    setJiraIssuesLoading(true);
    try {
      const data = await fetchAssignedIssues(signal);
      if (signal.aborted) return;
      setAssignedJiraIssues(data);
      dataRef.current.assignedJiraIssues = data;
      publishJiraIssues();
      markLoaded("jiraIssues");
      setSourceError("jiraIssues", null);
      persistCache();
      enrichJiraIssues({ refetch: true });
    } catch (err) {
      if (signal.aborted) return;
      setSourceError("jiraIssues", `JIRA Issues: ${errMsg(err)}`);
    } finally {
      if (!signal.aborted) setJiraIssuesLoading(false);
    }
  };

  fetchers.current.jiraComments = async (signal) => {
    setJiraCommentsLoading(true);
    try {
      const data = await fetchRecentMentions(signal);
      if (signal.aborted) return;
      setJiraComments(data);
      dataRef.current.jiraComments = data;
      markLoaded("jiraComments");
      setSourceError("jiraComments", null);
      persistCache();
    } catch (err) {
      if (signal.aborted) return;
      setSourceError("jiraComments", `JIRA Mentions: ${errMsg(err)}`);
    } finally {
      if (!signal.aborted) setJiraCommentsLoading(false);
    }
  };

  fetchers.current.openPRs = async (signal) => {
    setOpenPRsLoading(true);
    try {
      const prs = await fetchOpenPRs(signal);
      if (signal.aborted) return;
      setOpenPRs(prs);
      dataRef.current.openPRs = prs;
      markLoaded("openPRs");
      setSourceError("openPRs", null);
      persistCache();
      enrichJiraIssues();
    } catch (err) {
      if (signal.aborted) return;
      setSourceError("openPRs", `GitHub PRs: ${errMsg(err)}`);
    } finally {
      if (!signal.aborted) setOpenPRsLoading(false);
    }
  };

  fetchers.current.reviewRequests = async (signal) => {
    setReviewRequestsLoading(true);
    try {
      const { reviews, reviewing } = await fetchReviewRequests(signal);
      if (signal.aborted) return;
      setReviewRequests(reviews);
      setReviewingPRs(reviewing);
      dataRef.current.reviewRequests = reviews;
      dataRef.current.reviewingPRs = reviewing;
      markLoaded("reviewRequests");
      setSourceError("reviewRequests", null);
      persistCache();
      enrichJiraIssues();
      deduplicateMentions();
    } catch (err) {
      if (signal.aborted) return;
      setSourceError("reviewRequests", `GitHub Reviews: ${errMsg(err)}`);
    } finally {
      if (!signal.aborted) setReviewRequestsLoading(false);
    }
  };

  fetchers.current.githubMentions = async (signal) => {
    setGithubMentionsLoading(true);
    try {
      const data = await fetchMentions(signal);
      if (signal.aborted) return;
      // Store raw mentions; review-request dupes are dropped in deduplicateMentions.
      notificationMentionsRef.current = data;
      markLoaded("githubMentions");
      setSourceError("githubMentions", null);
      deduplicateMentions();
    } catch (err) {
      if (signal.aborted) return;
      setSourceError("githubMentions", `GitHub Mentions: ${errMsg(err)}`);
    } finally {
      if (!signal.aborted) setGithubMentionsLoading(false);
    }
  };

  // Fetch a single remote source, wiring up its abort controller and updating
  // the aggregate `loading` flag. Assumes the caller (ensure) has already
  // decided this source should run.
  const runSource = useCallback((source: DataSource) => {
    // Cancel only this source's own in-flight request; siblings are untouched.
    inFlightRef.current.get(source)?.abort();
    const controller = new AbortController();
    inFlightRef.current.set(source, controller);
    setLoading(true);

    void fetchers.current[source](controller.signal).finally(() => {
      // Only clear if this exact controller is still the current one (a newer
      // force-refetch may have replaced it).
      if (inFlightRef.current.get(source) === controller) {
        inFlightRef.current.delete(source);
      }
      if (!anyInFlight()) setLoading(false);
    });
  }, []);

  // Lazily fetch the requested remote sources on demand. Idempotent and safe to
  // call on every render / tab change: already-loaded or in-flight sources are
  // skipped unless `opts.force` is set. Local sources are silently ignored.
  const ensure = useCallback(
    (sources: DataSource[], opts?: { force?: boolean }) => {
      if (!activeRef.current) return;
      const force = opts?.force ?? false;
      for (const source of sources) {
        if (!isRemoteSource(source)) continue;
        const isLoaded = loadedRef.current.has(source);
        const isInFlight = inFlightRef.current.has(source);
        if (!force && (isLoaded || isInFlight)) continue;
        runSource(source);
      }
    },
    [runSource],
  );

  // Refetch loaded sources last fetched at least `maxAgeMs` ago (0 = all of
  // them). Used by polling and manual refresh so we only re-hit services the
  // user has actually viewed. Says whether anything was refetched.
  const refetchLoaded = useCallback(
    (maxAgeMs = 0): boolean => {
      const now = Date.now();
      const due = [...loadedRef.current].filter(
        (s) => now - (lastFetchedRef.current.get(s) ?? 0) >= maxAgeMs,
      );
      if (due.length === 0) return false;
      ensure(due, { force: true });
      return true;
    },
    [ensure],
  );

  // Visibility-aware polling. No eager fetch on mount — data loads only via
  // ensure() — but once sources are loaded we keep them fresh on an interval.
  useEffect(() => {
    if (!active) return;

    const poll = (maxAgeMs = 0) => {
      if (refetchLoaded(maxAgeMs)) setPollKey((k) => k + 1);
    };
    intervalRef.current = setInterval(() => poll(), POLLING_INTERVAL_MS);

    // Pause polling when the window is hidden. On return, refetch only what
    // went stale while away, so quick tab switches don't cost a full refresh.
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        if (intervalRef.current) {
          clearInterval(intervalRef.current);
          intervalRef.current = null;
        }
      } else if (!intervalRef.current) {
        poll(POLLING_INTERVAL_MS);
        intervalRef.current = setInterval(() => poll(), POLLING_INTERVAL_MS);
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      // Cancel every in-flight source and drop the controllers.
      for (const controller of inFlightRef.current.values()) {
        controller.abort();
      }
      inFlightRef.current.clear();
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [active, refetchLoaded]);

  // When credentials change, everything held belongs to the old account:
  // cancel in-flight work, drop data and cache, then reload what was in use.
  // UI-only settings changes (e.g. hidden tabs) leave the data alone.
  const fingerprintRef = useRef(credentialsFingerprint(loadSettings()));
  useEffect(() => {
    const onSettingsChange = () => {
      const fingerprint = credentialsFingerprint(loadSettings());
      if (fingerprint === fingerprintRef.current) return;
      fingerprintRef.current = fingerprint;

      const wanted = [...new Set([...loadedRef.current, ...inFlightRef.current.keys()])];
      generationRef.current += 1;
      for (const controller of inFlightRef.current.values()) controller.abort();
      inFlightRef.current.clear();
      loadedRef.current.clear();
      lastFetchedRef.current.clear();
      sourceAtRef.current.clear();
      setFetchedAt(new Map());
      setSavedAt(new Map());
      enrichingRef.current.clear();
      errorsRef.current.clear();
      setFailedSources([]);
      notificationMentionsRef.current = null;
      dataRef.current = { ...EMPTY_DATA };
      try {
        localStorage.removeItem(CACHE_KEY);
      } catch {
        // Ignore storage errors.
      }

      setLoadedSources(new Set());
      setAssignedJiraIssues([]);
      setJiraIssues([]);
      setJiraComments([]);
      setGithubMentions([]);
      setOpenPRs([]);
      setReviewRequests([]);
      setReviewingPRs([]);
      setError(null);
      setLoading(false);
      setJiraIssuesLoading(false);
      setJiraCommentsLoading(false);
      setGithubMentionsLoading(false);
      setOpenPRsLoading(false);
      setReviewRequestsLoading(false);

      ensure(wanted);
    };
    window.addEventListener(SETTINGS_EVENT, onSettingsChange);
    return () => window.removeEventListener(SETTINGS_EVENT, onSettingsChange);
  }, [ensure]);

  // One refetched PR replaces its entries in the PR lists, without a refetch or a
  // refreshKey bump. A PR no longer open stays as listed until the next refresh,
  // which moves it to the merged list.
  const patchPR = useCallback(
    (fresh: GitHubPR) => {
      if (fresh.state !== "open") return;
      const swap = <T extends GitHubPR>(list: T[], merge: (old: T) => T): T[] =>
        list.some((p) => p.html_url === fresh.html_url)
          ? list.map((p) => (p.html_url === fresh.html_url ? merge(p) : p))
          : list;
      const data = dataRef.current;
      const openPRs = swap(data.openPRs, () => fresh);
      const reviewRequests = swap(data.reviewRequests, (old) => ({
        ...fresh,
        viewer_engaged: !!(old.viewer_engaged || fresh.viewer_engaged),
      }));
      const reviewingPRs = swap(data.reviewingPRs, () => fresh);
      if (
        openPRs === data.openPRs &&
        reviewRequests === data.reviewRequests &&
        reviewingPRs === data.reviewingPRs
      )
        return;
      dataRef.current = { ...data, openPRs, reviewRequests, reviewingPRs };
      setOpenPRs(openPRs);
      setReviewRequests(reviewRequests);
      setReviewingPRs(reviewingPRs);
      persistCache();
    },
    [persistCache],
  );

  // Refresh scoped to the caller's sources when provided (force-refetch just
  // those remote sources), else fall back to refetching everything loaded.
  // Always bumps refreshKey so self-fetching views (PRs, Org PRs) reload too.
  const refresh = useCallback(
    (sources?: DataSource[]) => {
      if (sources !== undefined) {
        if (sources.length > 0) ensure(sources, { force: true });
      } else {
        refetchLoaded();
      }
      setRefreshKey((k) => k + 1);
    },
    [ensure, refetchLoaded],
  );

  return {
    jiraIssues,
    assignedJiraIssues,
    jiraComments,
    githubMentions,
    openPRs,
    reviewRequests,
    reviewingPRs,
    loadedSources,
    fetchedAt,
    savedAt,
    loading,
    jiraIssuesLoading,
    jiraCommentsLoading,
    githubMentionsLoading,
    openPRsLoading,
    reviewRequestsLoading,
    error,
    failedSources,
    ensure,
    refresh,
    patchPR,
    refreshKey,
    pollKey,
  };
}

/**
 * The banner line for a failed source. describeApiError turns the cases we can
 * recognize into plain words; anything else keeps its own message.
 */
function errMsg(err: unknown): string {
  if (err && typeof err === "object") return describeApiError(err);
  return String(err);
}
