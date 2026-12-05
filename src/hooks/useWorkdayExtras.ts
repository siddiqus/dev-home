import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GitHubPR } from "../types";
import { mergedSince } from "../services/github";
import {
  EMPTY_EXTRAS,
  cachedWorkdaySince,
  cachedWorkdayStable,
  fetchWorkdaySince,
  fetchWorkdayStable,
  rememberWorkdaySince,
  rememberWorkdayStable,
  savedWorkdaySince,
  savedWorkdayStable,
  sprintParts,
  type AssignedIssues,
  type Part,
  type WorkdayExtras,
} from "../services/workday";

export interface WorkdayExtrasOptions {
  /** Standup is showing: load the done-since parts (Focus and List don't read them). */
  needsDone: boolean;
  /** The assigned-issues source; sprint and off-sprint are split from it, not fetched. */
  assigned?: AssignedIssues;
  /** useDashboard().pollKey: a bump while mounted refetches quietly (no loading state). */
  pollKey?: number;
}

/** A group shown for longer than the polling interval is refetched quietly on the next visit. */
const FRESH_MS = 10 * 60 * 1000;

export interface WorkdayExtrasState {
  /** When the oldest list on screen was fetched (ms); null while none is shown. */
  dataAt: number | null;
  /** A list is refetching behind the one on screen. */
  updating: boolean;
}

/**
 * Workday-only data, fetched while the Workday tab is mounted (lazy, like the
 * other self-fetching views). Gated on `configured` so it doesn't race the
 * credentials load. Sprint data doesn't depend on the lookback, so changing
 * `since` only refetches the "done" parts. Done tickets and reviewed PRs load
 * only while Standup is showing (needsDone); Focus and List never read them.
 * A group loaded earlier (this session, or saved by an earlier one) shows at
 * once; it's refetched quietly when it's older than the polling interval, when
 * refreshKey bumps (Refresh, a merge) and when pollKey bumps while open. A
 * failed refetch keeps the older list on screen, and dataAt keeps its age.
 */
export function useWorkdayExtras(
  configured: boolean,
  since: Date,
  refreshKey: number,
  opts: WorkdayExtrasOptions,
): WorkdayExtras & WorkdayExtrasState & { patchMerged: (fresh: GitHubPR) => void } {
  const { needsDone, assigned, pollKey = 0 } = opts;
  // The pollKey each effect last ran under: a change means the interval fired
  // while mounted, so refetch past the cache and keep showing the old data.
  const stablePoll = useRef(pollKey);
  const sincePoll = useRef(pollKey);
  const [initial] = useState(() => ({
    stable: cachedWorkdayStable(refreshKey) ?? savedWorkdayStable(),
    since: cachedWorkdaySince(since, refreshKey) ?? savedWorkdaySince(since),
  }));
  const [extras, setExtras] = useState<WorkdayExtras>(() => ({
    ...EMPTY_EXTRAS,
    ...initial.stable?.parts,
    ...initial.since?.parts,
  }));
  const [stableAt, setStableAt] = useState<number | null>(initial.stable?.at ?? null);
  const [sinceAt, setSinceAt] = useState<number | null>(initial.since?.at ?? null);
  const [stableUpdating, setStableUpdating] = useState(false);
  const [sinceUpdating, setSinceUpdating] = useState(false);
  const stableAtRef = useRef(stableAt);
  stableAtRef.current = stableAt;
  const sinceMs = since.getTime();

  useEffect(() => {
    if (!configured) return;
    const polled = stablePoll.current !== pollKey;
    stablePoll.current = pollKey;
    const hit = polled ? null : cachedWorkdayStable(refreshKey);
    if (hit) {
      setExtras((prev) => ({ ...prev, ...hit.parts }));
      setStableAt(hit.at);
      if (Date.now() - hit.at < FRESH_MS) return;
    }
    const ctrl = new AbortController();
    setStableUpdating(true);
    // An aged hit skips the shared merged list too, which is as old as the hit.
    fetchWorkdayStable(refreshKey, new Date(), { force: polled || !!hit }).then((res) => {
      if (ctrl.signal.aborted) return;
      setStableUpdating(false);
      const at = Date.now();
      rememberWorkdayStable(refreshKey, res, at);
      setExtras((prev) => {
        if (res.ticketMerged.error && prev.ticketMerged.data) return prev;
        return { ...prev, ...res };
      });
      if (!res.ticketMerged.error) setStableAt(at);
    });
    return () => {
      ctrl.abort();
      setStableUpdating(false);
    };
  }, [configured, refreshKey, pollKey]);

  useEffect(() => {
    if (!configured || !needsDone) return;
    const polled = sincePoll.current !== pollKey;
    sincePoll.current = pollKey;
    const sinceDate = new Date(sinceMs);
    const hit = polled ? null : cachedWorkdaySince(sinceDate, refreshKey);
    if (hit) {
      setExtras((prev) => ({ ...prev, ...hit.parts }));
      setSinceAt(hit.at);
      if (Date.now() - hit.at < FRESH_MS) return;
    }
    const ctrl = new AbortController();
    // A refetch keeps the old lists up until the new ones land; a lookback
    // with nothing loaded before shows its saved lists, else loading.
    if (!polled && !hit) {
      const saved = savedWorkdaySince(sinceDate);
      setExtras((prev) => ({
        ...prev,
        doneTickets: saved?.parts.doneTickets ?? EMPTY_EXTRAS.doneTickets,
        reviewed: saved?.parts.reviewed ?? EMPTY_EXTRAS.reviewed,
      }));
      setSinceAt(saved?.at ?? null);
    }
    setSinceUpdating(true);
    fetchWorkdaySince(sinceDate, ctrl.signal).then((res) => {
      if (ctrl.signal.aborted) return;
      setSinceUpdating(false);
      const at = Date.now();
      rememberWorkdaySince(sinceDate, refreshKey, res, at);
      const failed = !!(res.doneTickets.error || res.reviewed.error);
      setExtras((prev) => {
        if (failed && prev.doneTickets.data && prev.reviewed.data) return prev;
        return { ...prev, ...res };
      });
      if (!failed) setSinceAt(at);
    });
    return () => {
      ctrl.abort();
      setSinceUpdating(false);
    };
  }, [configured, needsDone, sinceMs, refreshKey, pollKey]);

  // Merged recently / Standup read my merged PRs since the lookback: a filter of
  // the ticket list, so they cost no request and follow a lookback change at once.
  // The ticket list keeps its last value through a refetch, so neither blinks out.
  const merged = useMemo<Part<GitHubPR[]>>(
    () =>
      extras.ticketMerged.data
        ? { data: mergedSince(extras.ticketMerged.data, new Date(sinceMs)), error: null }
        : extras.ticketMerged,
    [extras.ticketMerged, sinceMs],
  );
  const patchMerged = useCallback(
    (fresh: GitHubPR) =>
      setExtras((prev) => {
        const list = prev.ticketMerged.data;
        if (!list?.some((p) => p.html_url === fresh.html_url)) return prev;
        const ticketMerged = {
          data: list.map((p) => (p.html_url === fresh.html_url ? fresh : p)),
          error: null,
        };
        rememberWorkdayStable(refreshKey, { ticketMerged }, stableAtRef.current ?? undefined);
        return { ...prev, ticketMerged };
      }),
    [refreshKey],
  );
  const sprint = useMemo(() => sprintParts(assigned, new Date()), [assigned]);
  const shownAt = [
    extras.ticketMerged.data ? stableAt : null,
    needsDone && extras.doneTickets.data ? sinceAt : null,
  ].filter((t): t is number => t !== null);
  const dataAt = shownAt.length > 0 ? Math.min(...shownAt) : null;
  const updating = stableUpdating || (needsDone && sinceUpdating);
  return useMemo(
    () => ({ ...extras, merged, ...sprint, patchMerged, dataAt, updating }),
    [extras, merged, sprint, patchMerged, dataAt, updating],
  );
}
