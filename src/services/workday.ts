import type {
  DoneTicket,
  GitHubPR,
  JiraIssue,
  OffSprintTicket,
  ReviewedPR,
  SprintTicket,
} from "../types";
import { getDoneSince } from "../api/jira/workday";
import { getReviewedSince } from "../api/github";
import { accountIdentity, loadSettings, SETTINGS_EVENT } from "./config";
import { readCached, writeCached } from "../lib/ttlCache";
import { fetchMyMergedPRs } from "./github";

/** One independently-fetched piece: data and error are both null while loading. */
export interface Part<T> {
  data: T | null;
  error: string | null;
}

/** The Workday page's own data, on top of the shared dashboard sources. */
export interface WorkdayExtras {
  sprint: Part<SprintTicket[]>;
  offSprint: Part<OffSprintTicket[]>;
  doneTickets: Part<DoneTicket[]>;
  /** My PRs merged since the lookback, filtered from `ticketMerged` (no request of its own). */
  merged: Part<GitHubPR[]>;
  reviewed: Part<ReviewedPR[]>;
  /** My PRs merged in the last MY_MERGED_DAYS (services/github), listed under their deck tickets. */
  ticketMerged: Part<GitHubPR[]>;
}

const LOADING = { data: null, error: null };

export const EMPTY_EXTRAS: WorkdayExtras = {
  sprint: LOADING,
  offSprint: LOADING,
  doneTickets: LOADING,
  merged: LOADING,
  reviewed: LOADING,
  ticketMerged: LOADING,
};

type StableParts = Pick<WorkdayExtras, "ticketMerged">;
type SinceParts = Pick<WorkdayExtras, "doneTickets" | "reviewed">;

/** A loaded group and when it was fetched (ms since epoch). */
export interface Group<T> {
  parts: T;
  at: number;
}

/**
 * Fully loaded groups, stamped with the refreshKey they were loaded under. The
 * view remounts on every tab switch; a visit shows the group at once, and
 * useWorkdayExtras refetches it quietly when it's older than the polling
 * interval. A refresh (the top-bar Refresh, a merge) bumps refreshKey app-wide
 * and forces a refetch on the next visit. Cleared on settings change.
 */
const groupCache = new Map<string, Group<object> & { refreshKey: number }>();

/**
 * The same groups saved across sessions, so a cold start paints them (labelled
 * with their age) while they refetch. Kept per account; old lookbacks are dropped.
 */
const SAVED_KEY = "dev-home-workday-saved";
const SAVED_VERSION = 1;
const SAVED_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const SAVED_LOOKBACKS = 3;

interface SavedWorkday {
  version: number;
  owner: string;
  groups: Record<string, Group<object>>;
}

function readSaved(): Record<string, Group<object>> {
  const saved = readCached<SavedWorkday>(SAVED_KEY, SAVED_MAX_AGE_MS);
  if (!saved || saved.version !== SAVED_VERSION) return {};
  if (saved.owner !== accountIdentity(loadSettings())) return {};
  return saved.groups ?? {};
}

function writeSaved(key: string, group: Group<object>): void {
  const groups = { ...readSaved(), [key]: group };
  const lookbacks = Object.keys(groups)
    .filter((k) => k.startsWith("since:"))
    .sort((a, b) => groups[b].at - groups[a].at);
  for (const k of lookbacks.slice(SAVED_LOOKBACKS)) delete groups[k];
  writeCached(SAVED_KEY, {
    version: SAVED_VERSION,
    owner: accountIdentity(loadSettings()),
    groups,
  });
}

if (typeof window !== "undefined") {
  window.addEventListener(SETTINGS_EVENT, () => groupCache.clear());
}

function readGroup<T>(key: string, refreshKey: number): Group<T> | null {
  const hit = groupCache.get(key);
  if (!hit || hit.refreshKey !== refreshKey) return null;
  return { parts: hit.parts as T, at: hit.at };
}

function readSavedGroup<T>(key: string): Group<T> | null {
  const hit = readSaved()[key];
  return hit && typeof hit.at === "number" ? { parts: hit.parts as T, at: hit.at } : null;
}

/** A group with a failed part isn't kept, so the next visit retries it. */
function writeGroup(
  key: string,
  refreshKey: number,
  parts: Record<string, Part<unknown>>,
  at: number,
): void {
  if (Object.values(parts).some((p) => p.error !== null)) return;
  groupCache.set(key, { refreshKey, parts, at });
  writeSaved(key, { parts, at });
}

const sinceKey = (since: Date) => `since:${since.getTime()}`;

export const cachedWorkdayStable = (refreshKey: number) =>
  readGroup<StableParts>("stable", refreshKey);
export const savedWorkdayStable = () => readSavedGroup<StableParts>("stable");
export const rememberWorkdayStable = (refreshKey: number, parts: StableParts, at = Date.now()) =>
  writeGroup("stable", refreshKey, parts, at);
export const cachedWorkdaySince = (since: Date, refreshKey: number) =>
  readGroup<SinceParts>(sinceKey(since), refreshKey);
export const savedWorkdaySince = (since: Date) => readSavedGroup<SinceParts>(sinceKey(since));
export const rememberWorkdaySince = (
  since: Date,
  refreshKey: number,
  parts: SinceParts,
  at = Date.now(),
) => writeGroup(sinceKey(since), refreshKey, parts, at);

/** Test helper: forget every cached group, saved ones included. */
export function clearWorkdayCache(): void {
  groupCache.clear();
  try {
    localStorage.removeItem(SAVED_KEY);
  } catch {
    // storage unavailable
  }
}

/** Settle one request into a Part so a failure stays local to its section. */
async function part<T>(load: () => Promise<T>): Promise<Part<T>> {
  try {
    return { data: await load(), error: null };
  } catch (err: any) {
    return { data: null, error: err?.message || String(err) };
  }
}

/**
 * My merged PRs for the deck's open tickets. Not aborted with the view, since
 * another view may share the request. Sprint and off-sprint come from
 * sprintParts, not a fetch. `force` skips the shared list (a polling refresh).
 */
export async function fetchWorkdayStable(
  refreshKey: number,
  now: Date = new Date(),
  opts: { force?: boolean } = {},
): Promise<StableParts> {
  return { ticketMerged: await part(() => fetchMyMergedPRs(refreshKey, now, opts)) };
}

/** "Done since" pieces; refetched when the lookback changes. Merged PRs are derived, not fetched. */
export async function fetchWorkdaySince(since: Date, signal?: AbortSignal): Promise<SinceParts> {
  const [doneTickets, reviewed] = await Promise.all([
    part(async () => (await getDoneSince(since, signal)).tickets),
    part(async () => (await getReviewedSince(since)).reviews),
  ]);
  return { doneTickets, reviewed };
}

/** Off-sprint tickets are the ones touched in this window. */
const OFF_SPRINT_DAYS = 60;

/** The assigned-issues source, which sprint and off-sprint are split from. */
export interface AssignedIssues {
  issues: JiraIssue[];
  /**
   * The source has fetched this session. A list cached from before the sprint
   * fields were requested would otherwise split every ticket off-sprint.
   */
  loaded: boolean;
  error: string | null;
}

/**
 * Workday's sprint and off-sprint parts, split from the assigned-issues list
 * (each ticket carries its open sprint) rather than two queries of their own.
 */
export function sprintParts(
  assigned: AssignedIssues | undefined,
  now: Date,
): Pick<WorkdayExtras, "sprint" | "offSprint"> {
  if (!assigned?.loaded) {
    const pending = { data: null, error: assigned?.error ?? null };
    return { sprint: pending, offSprint: pending };
  }
  const cutoff = now.getTime() - OFF_SPRINT_DAYS * 24 * 60 * 60 * 1000;
  const sprint: SprintTicket[] = [];
  const offSprint: OffSprintTicket[] = [];
  for (const i of assigned.issues) {
    if (i.openSprint) {
      sprint.push({
        key: i.key,
        summary: i.summary,
        status: { name: i.status.name, categoryKey: i.status.statusCategory.key ?? "new" },
        sprintName: i.openSprint,
        points: i.points ?? null,
        flagged: i.flagged ?? false,
      });
    } else if (new Date(i.updated).getTime() >= cutoff) {
      offSprint.push({ ...i, flagged: i.flagged ?? false });
    }
  }
  return { sprint: { data: sprint, error: null }, offSprint: { data: offSprint, error: null } };
}
