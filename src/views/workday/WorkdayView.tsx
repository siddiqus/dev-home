import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Button from "react-bootstrap/Button";
import Spinner from "react-bootstrap/Spinner";
import { IconCopy, IconFold, IconFoldDown, IconRefresh, IconSun } from "@tabler/icons-react";
import type { GitHubComment, GitHubPR, JiraComment, JiraIssue, Note, NoteType } from "../../types";
import { EmptyState } from "../../components/EmptyState";
import { LastUpdated } from "../../components/LastUpdated";
import { parseTimestamp } from "../../utils/time";
import { PRDetailModal } from "../../components/PRDetailModal";
import type { PendingPR } from "../../components/DescriptionModal";
import { SegmentedTabs } from "../../components/SegmentedTabs";
import { Toast } from "../../components/Toast";
import { usePersistedSet } from "../../hooks/usePersistedSet";
import { usePersistedState } from "../../hooks/usePersistedState";
import { usePRCopyActions } from "../../hooks/usePRCopyActions";
import { useWorkdayExtras } from "../../hooks/useWorkdayExtras";
import { useStoredState } from "../../hooks/useStoredState";
import { isTypingTarget } from "../../utils/dom";
import { buildWorkday, isFinishedStatus } from "./buildWorkday";
import { buildFocus } from "./buildFocus";
import { formatSinceLabel, LOOKBACKS, sinceFor, type Lookback } from "./dates";
import type { TicketRef, WorkdaySections } from "./types";
import {
  CopyPRLinkContext,
  CopyPRLinksContext,
  CopyTicketContext,
  PinContext,
  ViewerLoginContext,
} from "./CompactRow";
import { FocusMode } from "./FocusMode";
import { PINS_KEY, isMergedTab, notePin, prPin, ticketPin } from "./pins";
import { prNoteKey } from "../../utils/prNotes";
import { jiraBrowseUrl } from "../../utils/tickets";
import { useOptionalJiraDrawer } from "../../context/JiraDrawerContext";
import { fetchPR } from "../../services/github";
import type { MentionItem } from "./types";
import { CommandPalette, type PaletteAction, type PaletteCommand } from "./CommandPalette";
import type { SearchResult } from "./deckSearch";
import { buildDeck } from "./buildDeck";
import { deckJumps } from "./deckJumps";
import { useMergedSeen } from "./useMergedSeen";
import { jiraCommentUrl } from "./DeckContext";
import type { DeckPR } from "./deckTypes";
import { DeckMode, type SwipeDirection } from "./DeckMode";
import { ShortcutSheet } from "./ShortcutSheet";
import { StandupSheet } from "./StandupSheet";
import { standupGroups, standupGroupsToMarkdown } from "./standupModel";
import { useDeckKeys, type DeckKeyHandlers } from "./useDeckKeys";
import { useDeckState } from "./useDeckState";
import { useSeenTimer } from "./useSeenTimer";
import "./workday.css";
import "./deck.css";

export interface WorkdayViewProps {
  configured: boolean;
  openPRs: GitHubPR[];
  reviewRequests: GitHubPR[];
  reviewingPRs: GitHubPR[];
  assignedIssues: JiraIssue[];
  allIssues: JiraIssue[];
  githubMentions?: GitHubComment[];
  jiraMentions?: JiraComment[];
  /** True while the dashboard sources the page reuses are loading. */
  loading: boolean;
  mentionsLoading?: boolean;
  jiraBaseUrl: string;
  /** My GitHub login; the deck hides the author on my own PRs. */
  githubUsername?: string;
  weekendDays: number[];
  refreshKey: number;
  /** useDashboard().pollKey: the polling interval fired; Workday's own lists refresh quietly. */
  pollKey?: number;
  onRefresh: () => void;
  /** A PR refreshed from its modal, to swap into the shared PR lists (useDashboard().patchPR). */
  onPRRefreshed?: (pr: GitHubPR) => void;
  /** When Workday's data was last fetched (ISO), for "Last updated 5m ago" beside Refresh. */
  updatedAt?: string;
  notes: Note[];
  /** useNotes().loaded — today's standup note is only created once Notes have loaded. */
  notesLoaded: boolean;
  addNote: (type: NoteType, content: string, referenceId?: string, title?: string) => Promise<Note>;
  editNote: (id: number, updates: { content?: string; title?: string }) => Promise<void>;
  /** Resolves a note: a #todo note tab's Resolve. */
  resolveNote?: (id: number) => Promise<void>;
  /** Injectable clock for tests. */
  now?: Date;
  onOpenNote?: (note: Note) => void;
  /**
   * False until every deck source has completed a fetch (cache-seeded data
   * doesn't count). Deck state updates wait for it. Defaults to true.
   */
  sourcesLoaded?: boolean;
  /**
   * Every deck source has data on hand, fetched this session or saved by an
   * earlier one: the deck paints from it (labelled with its age) instead of
   * skeletons while the sources refetch. Defaults to false.
   */
  sourcesSaved?: boolean;
  /** A dashboard source failed; deck state updates are held back while set. */
  sourceError?: string | null;
  /**
   * The assigned-issues source has fetched this session; the sprint /
   * off-sprint split waits for it. Defaults to true.
   */
  assignedLoaded?: boolean;
  /** Phone layout: Focus only, full-width card, the rail as a drawer. */
  phone?: boolean;
}

type Mode = "focus" | "list" | "standup";

const MODE_KEY = "workday-v2.mode";
const MODES = ["focus", "list", "standup"] as const satisfies readonly Mode[];
const MODE_LABELS: Record<Mode, string> = {
  focus: "Focus",
  list: "List View",
  standup: "Standup Sheet",
};
const MODE_KEYS: Record<Mode, string> = { focus: "F", list: "L", standup: "S" };
/** List View sections open by default; ids here are collapsed. */
const COLLAPSED_KEY = "dev-home-workday-collapsed";
/** List View sections collapsed by default; ids here are expanded. */
const EXPANDED_KEY = "dev-home-workday-expanded";
const DEFAULT_COLLAPSED = new Set(["waiting"]);
const LIST_SECTIONS = ["needs", "mentions", "working", "waiting"];
const LOOKBACK_KEY = "dev-home-workday-v2-lookback";
const CLOSED_FOLDED_KEY = "dev-home-workday-v2-closed-folded";
const ONLY_CURRENT_KEY = "dev-home-workday-v2-only-current";
const HIDE_HINTS_KEY = "dev-home-workday-v2-hide-hints";
const LOOKBACK_LABELS: Record<Lookback, string> = {
  workday: "Last workday",
  "3d": "3 days",
  "7d": "7 days",
};
const NO_MENTIONS: never[] = [];
/** Past this the polling interval should have refreshed it, so the header calls the data old. */
const STALE_AFTER_MS = 15 * 60 * 1000;
const noop = () => {};

/** Deck keys stand down while a drawer (Jira issue) or a modal (note editor) is open. */
const drawerOpen = () => document.querySelector(".offcanvas.show, .modal.show") !== null;

const openTab = (url: string) => window.open(url, "_blank", "noopener,noreferrer");

/** useDashboard's per-source prefixes. Only the first three feed the deck's tickets. */
const SOURCE_PREFIX =
  /(?:^|; )(GitHub PRs|GitHub Reviews|GitHub Mentions|JIRA Issues|JIRA Mentions): /g;
const DECK_SOURCES = new Set(["GitHub PRs", "GitHub Reviews", "JIRA Issues"]);
/** ⌘K commands a phone keeps: it has no other modes, no key hints, and pull to refresh. */
const PHONE_COMMANDS = new Set(["next", "only-current", "closed"]);

/** The sources named in a useDashboard error message. */
const errorSources = (error: string) =>
  new Set([...error.matchAll(SOURCE_PREFIX)].map((m) => m[1]));

/**
 * True when an error could have hidden tickets: a deck source failed, or the
 * error names no known source. A mentions-only failure only loses quotes, so
 * deck state updates still apply.
 */
export function blocksDeckUpdates(error: string | null): boolean {
  if (!error) return false;
  const sources = errorSources(error);
  return sources.size === 0 || [...sources].some((s) => DECK_SOURCES.has(s));
}

/**
 * The rail banner for a failed source. useDashboard joins per-source messages
 * with "; ", each prefixed with its source ("GitHub PRs: …", "JIRA Issues: …").
 * GitHub PRs / Reviews and JIRA Issues are deck sources: losing one hides tickets.
 * GitHub / JIRA Mentions only feed the quotes, so they get their own line.
 */
export function sourceErrorText(error: string | null): string | null {
  if (!error) return null;
  const sources = errorSources(error);
  const github = sources.has("GitHub PRs") || sources.has("GitHub Reviews");
  const jira = sources.has("JIRA Issues");
  if (github && jira) return "GitHub and Jira unavailable";
  if (jira) return "Jira unavailable, showing PRs only";
  if (github) return "GitHub unavailable, showing Jira tickets only";
  if (sources.has("GitHub Mentions") || sources.has("JIRA Mentions")) return "Mentions unavailable";
  return "Some data failed to load";
}

/**
 * Swipe direction from rail order: later = "next". Uses the current rail when
 * both tickets are in it, else the rail as it was at the last selection change
 * (the old ticket may have just been closed). Defaults to "next".
 */
function railDirection(
  from: string,
  to: string,
  rail: string[],
  previousRail: string[],
): SwipeDirection {
  for (const order of [rail, previousRail]) {
    const a = order.indexOf(from);
    const b = order.indexOf(to);
    if (a !== -1 && b !== -1) return b > a ? "next" : "prev";
  }
  return "next";
}

/** The unseen-comment quotes a card visit keeps showing after the dwell marks them seen. */
interface HeldQuotes {
  ticketId: string | null;
  /** Per PR url. */
  pr: Record<string, MentionItem>;
  jira: MentionItem | null;
}

/** The quotes a card shows as it opens. */
function heldQuotes(
  ticketId: string | null,
  prs: DeckPR[] | undefined,
  jira: MentionItem | null,
): HeldQuotes {
  const pr: Record<string, MentionItem> = {};
  for (const p of prs ?? []) if (p.unseenComment) pr[p.pr.html_url] = p.unseenComment;
  return { ticketId, pr, jira };
}

/** Keys flagged off-sprint anywhere on the Workday page, from buildWorkday's TicketRefs. */
function offSprintKeysOf(s: WorkdaySections): Set<string> {
  const refs: (TicketRef | null)[] = [
    ...s.workingOn.items.map((i) => i.ticket),
    ...s.reviewing.items.map((i) => i.ticket),
    ...s.blockers.items.map((i) => i.ticket),
    ...s.waiting.items.map((i) => i.ticket),
    ...s.notStarted.items.map((i) => i.ticket),
    ...s.notStarted.offSprintItems.map((i) => i.ticket),
    ...s.done.items.map((i) => i.ticket),
  ];
  const keys = new Set<string>();
  for (const r of refs) if (r?.offSprint) keys.add(r.key.toUpperCase());
  return keys;
}

/**
 * Workday: three tabs over the same data. Focus is the ticket deck (rail +
 * card) that stays stable across refreshes; List View is the needs-you /
 * mentions / working-on / waiting lists; Standup Sheet is the grouped crib
 * sheet with a Copy button.
 */
export function WorkdayView(props: WorkdayViewProps) {
  const {
    configured,
    openPRs,
    reviewRequests,
    reviewingPRs,
    assignedIssues: allAssigned,
    allIssues,
    githubMentions = NO_MENTIONS,
    jiraMentions = NO_MENTIONS,
    loading,
    mentionsLoading = false,
    sourcesLoaded = true,
    sourcesSaved = false,
    sourceError = null,
    assignedLoaded = true,
    jiraBaseUrl,
    weekendDays,
    refreshKey,
    pollKey = 0,
    onRefresh,
    onPRRefreshed,
    notes,
    notesLoaded,
    addNote,
    editNote,
    resolveNote,
    onOpenNote,
    phone = false,
  } = props;

  const now = useMemo(() => props.now ?? new Date(), [props.now, refreshKey]);
  const assignedIssues = useMemo(
    () => allAssigned.filter((i) => !isFinishedStatus(i)),
    [allAssigned],
  );
  const [storedMode, setMode] = useStoredState<Mode>(MODE_KEY, "focus", MODES);
  // A phone only gets Focus; the stored mode is the desktop's.
  const mode: Mode = phone ? "focus" : storedMode;
  const [railOpen, setRailOpen] = useState(false);
  const [lookback, setLookback] = useStoredState<Lookback>(LOOKBACK_KEY, "workday", LOOKBACKS);
  const [selectedPR, setSelectedPR] = useState<GitHubPR | null>(null);
  const [pendingPR, setPendingPR] = useState<PendingPR | null>(null);
  const prModalOpen = selectedPR !== null || pendingPR !== null;
  const { copy, onCopyLink, onCopyLinks, onCopyTicketLink, onCopyBranch, toast } =
    usePRCopyActions();
  const showToast = toast.show;
  const [closedFolded, setClosedFolded] = usePersistedState(CLOSED_FOLDED_KEY, true);
  const [onlyCurrent, setOnlyCurrent] = usePersistedState(ONLY_CURRENT_KEY, false);
  const [hideHints, setHideHints] = usePersistedState(HIDE_HINTS_KEY, false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const openIssue = useOptionalJiraDrawer();

  // F / S switch modes, except while typing or with a modal open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      if (isTypingTarget(e.target) || prModalOpen || paletteOpen || helpOpen || drawerOpen())
        return;
      const key = e.key.toLowerCase();
      const next = MODES.find((m) => MODE_KEYS[m].toLowerCase() === key);
      if (next) setMode(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setMode, prModalOpen, paletteOpen, helpOpen]);

  const weekendKey = weekendDays.join(",");
  const since = useMemo(
    () => sinceFor(lookback, now, weekendKey ? weekendKey.split(",").map(Number) : []),
    [lookback, now, weekendKey],
  );
  // Sprint and off-sprint are split from the assigned list (no Jira call of
  // their own). Done tickets and reviewed PRs feed Standup only (List renders
  // the Focus lists and never reads them).
  const assigned = useMemo(
    () => ({ issues: assignedIssues, loaded: assignedLoaded, error: sourceError }),
    [assignedIssues, assignedLoaded, sourceError],
  );
  const extras = useWorkdayExtras(configured, since, refreshKey, {
    needsDone: mode === "standup",
    assigned,
    pollKey,
  });
  const { patchMerged } = extras;
  // The merged list as last loaded: a refresh or lookback change refetches it
  // from empty, which would otherwise drop the Merged recently group until it lands.
  const lastMerged = useRef<GitHubPR[] | null>(null);
  if (extras.merged.data) lastMerged.current = extras.merged.data;
  const mergedPRs = lastMerged.current;
  const ticketMergedPRs = extras.ticketMerged.data;
  // Kept across refreshes, so only the first fetch counts as loading.
  const ticketMergedLoading = ticketMergedPRs === null && !extras.ticketMerged.error;

  // Standup sections: built the same way as v1.
  const sections = useMemo(
    () =>
      buildWorkday(
        { openPRs, reviewRequests, reviewingPRs, assignedIssues, allIssues, extras },
        now,
      ),
    [openPRs, reviewRequests, reviewingPRs, assignedIssues, allIssues, extras, now],
  );
  const offSprintKeys = useMemo(() => offSprintKeysOf(sections), [sections]);

  // List View: v1's Focus lists (needs you, mentions, working on, waiting).
  const [pins, , togglePin] = usePersistedSet(PINS_KEY);
  const pinContext = useMemo(() => ({ pins, toggle: togglePin }), [pins, togglePin]);
  const focus = useMemo(
    () =>
      buildFocus(
        {
          openPRs,
          reviewRequests,
          reviewingPRs,
          workingOn: sections.workingOn.items,
          githubMentions,
          jiraMentions,
        },
        now,
        pins,
      ),
    [openPRs, reviewRequests, reviewingPRs, sections, githubMentions, jiraMentions, now, pins],
  );
  const ticketTitles = useMemo(
    () => new Map([...allIssues, ...assignedIssues].map((i) => [i.key, i.summary])),
    [allIssues, assignedIssues],
  );
  const [collapsed, setCollapsed, toggleCollapsed] = usePersistedSet(COLLAPSED_KEY);
  const [expanded, setExpanded, toggleExpanded] = usePersistedSet(EXPANDED_KEY);
  const isCollapsed = (id: string) =>
    DEFAULT_COLLAPSED.has(id) ? !expanded.has(id) : collapsed.has(id);
  const sectionToggle = (id: string) => ({
    collapsed: isCollapsed(id),
    onToggle: () => (DEFAULT_COLLAPSED.has(id) ? toggleExpanded(id) : toggleCollapsed(id)),
  });
  // Pinned only counts toward "collapse all" while it's on screen.
  const listSections = focus.pinned.length > 0 ? ["pinned", ...LIST_SECTIONS] : LIST_SECTIONS;
  const allCollapsed = listSections.every(isCollapsed);
  const toggleCollapseAll = () => {
    const nextCollapsed = new Set(collapsed);
    const nextExpanded = new Set(expanded);
    for (const id of listSections) {
      const set = DEFAULT_COLLAPSED.has(id) ? nextExpanded : nextCollapsed;
      // Default-collapsed ids are stored when expanded; the rest when collapsed.
      if (allCollapsed === DEFAULT_COLLAPSED.has(id)) set.add(id);
      else set.delete(id);
    }
    setCollapsed(nextCollapsed);
    setExpanded(nextExpanded);
  };

  // Standup markdown for the Copy button.
  const [noteText, setNoteText] = useState("");
  const groups = useMemo(() => standupGroups(sections, now), [sections, now]);
  const markdown = useMemo(() => standupGroupsToMarkdown(groups, noteText), [groups, noteText]);

  // Deck state and composition for Focus mode.
  const { state, select, toggleCurrent, markSeen, markUnread, close, reopen, applyUpdates } =
    useDeckState();
  const deck = useMemo(
    () =>
      buildDeck(
        {
          openPRs,
          reviewRequests,
          reviewingPRs,
          assignedIssues,
          allIssues,
          githubMentions,
          jiraMentions,
          notes,
          offSprintKeys,
          mergedPRs: mergedPRs ?? [],
          ticketMergedPRs: ticketMergedPRs ?? [],
          ticketMergedLoading,
          viewer: props.githubUsername,
        },
        state,
        now,
      ),
    [
      openPRs,
      reviewRequests,
      reviewingPRs,
      assignedIssues,
      allIssues,
      githubMentions,
      jiraMentions,
      notes,
      offSprintKeys,
      mergedPRs,
      ticketMergedPRs,
      ticketMergedLoading,
      props.githubUsername,
      state,
      now,
    ],
  );

  // Phone: a dot on All Items for merges its drawer hasn't shown yet, and on
  // their rows while it's open (swiping skips Merged recently, so it's the way in).
  const mergedSeen = useMergedSeen(deck.merged, phone && railOpen, now);
  const shownDeck = useMemo(() => {
    const ids = mergedSeen.newIds;
    if (!ids || ids.size === 0) return deck;
    return {
      ...deck,
      merged: deck.merged.map((t) => (ids.has(t.id) ? { ...t, unseen: true } : t)),
    };
  }, [deck, mergedSeen.newIds]);

  // Apply buildDeck's patch (arrivals, reopens, pruning, first-run seeding) only
  // after a complete, error-free load, so a partial or failed fetch never drops
  // pins or seeds from incomplete data. Keyed on the patch content, not its
  // identity: once applied, the next build's patch is empty and the effect settles.
  // Mentions only feed quotes: their loading or failing doesn't hold the patch back.
  const canApply = sourcesLoaded && !loading && !blocksDeckUpdates(sourceError);
  const patchKey = useMemo(() => {
    const tabs = [...deck.current, ...deck.open, ...deck.closed];
    return JSON.stringify({
      updates: deck.stateUpdates,
      present: tabs.map((t) => t.id),
      // `seen` ids still on the deck, so stale entries can be pruned.
      seen: tabs.flatMap((t) => [
        ...t.prs.map((p) => p.pr.html_url),
        ...(t.key ? [ticketPin(t.key)] : []),
      ]),
      at: now.toISOString(),
    });
  }, [deck, now]);
  useEffect(() => {
    if (!canApply) return;
    const { updates, present, seen, at } = JSON.parse(patchKey);
    applyUpdates(updates, present, new Date(at), seen);
  }, [canApply, patchKey, applyUpdates]);

  // The time stamped on closes and seen marks: the wall clock, but never before
  // the view's clock (tests inject a fixed `now`).
  const stamp = useCallback(() => new Date(Math.max(Date.now(), now.getTime())), [now]);

  // Selection: the remembered ticket if it's still in the rail, else the first open one.
  // `g c` narrows the rail (and ←/→, `n`) to ▶ Current.
  const rail = useMemo(
    () => (onlyCurrent ? deck.current : [...deck.current, ...deck.merged, ...deck.open]),
    [deck, onlyCurrent],
  );
  // The default skips Merged recently: the deck opens on work, not on what's done.
  const selectedTicket =
    rail.find((t) => t.id === state.selected) ??
    rail.find((t) => !isMergedTab(t.id)) ??
    rail[0] ??
    null;
  const selectedId = selectedTicket?.id ?? null;
  // ←/→ (and the carousel's swipes and the phone's Prev / Next) skip Merged
  // recently: those tabs are visited by a click. A selected one stays a stop,
  // so stepping off it goes by rail order.
  const stops = useMemo(
    () => rail.filter((t) => t.id === selectedId || !isMergedTab(t.id)),
    [rail, selectedId],
  );

  // Carousel glide (spec §5.4): only explicit navigation glides: ←/→, n, x, a
  // ⌘K jump, a rail click or a swipe record a `navIntent` alongside the
  // selection change. ←/→ and n carry their own direction, so a wrap-around
  // still glides the way the key points; the rest go by rail order. Selection
  // changes without an intent (a refresh dropping the ticket, `g c` narrowing)
  // and mode switches don't glide. The direction is derived during render so
  // the carousel knows where to glide from as the new card renders.
  // Phone: a blue dot on All Items for unseen activity waiting in the drawer.
  // Not the card on show — its dot clears as it's read, and it's not "in there".
  const activityNew = useMemo(
    () => rail.some((t) => t.unseen && !isMergedTab(t.id) && t.id !== selectedId),
    [rail, selectedId],
  );
  const railIds = useMemo(() => rail.map((t) => t.id), [rail]);
  const [navIntent, setNavIntent] = useState<{ to: string; dir: SwipeDirection | "rail" } | null>(
    null,
  );
  const [swipe, setSwipe] = useState<{
    id: string | null;
    mode: Mode;
    dir: SwipeDirection | null;
    rail: string[];
  }>(() => ({ id: selectedId, mode, dir: null, rail: railIds }));
  if (swipe.id !== selectedId || swipe.mode !== mode) {
    let dir: SwipeDirection | null = null;
    if (swipe.mode === mode && swipe.id && selectedId && navIntent?.to === selectedId) {
      dir =
        navIntent.dir === "rail"
          ? railDirection(swipe.id, selectedId, railIds, swipe.rail)
          : navIntent.dir;
    }
    setSwipe({ id: selectedId, mode, dir, rail: railIds });
    if (navIntent) setNavIntent(null);
  }
  /** Records an explicit move to `to` so the selection change swipes. */
  const intendNav = useCallback(
    (to: string, dir: SwipeDirection | "rail" = "rail") => {
      if (to !== selectedId) setNavIntent({ to, dir });
    },
    [selectedId],
  );
  // The picked PR is per card; opening a card picks its first current PR, else the top row.
  const [prPick, setPrPick] = useState<{ ticketId: string; url: string } | null>(null);
  // The card's PR order is frozen for a card visit: captured when the card
  // opens, with PRs that arrive later appended. Marking PRs seen (the dwell)
  // re-sorts equal-priority PRs, which would otherwise move the highlight
  // under the user and drop an open `.` composer. Adjusted during render, so
  // the card never paints in the live order first.
  const livePRs = selectedTicket?.prs;
  const [prOrder, setPrOrder] = useState<{ ticketId: string | null; urls: string[] }>(() => ({
    ticketId: selectedId,
    urls: (livePRs ?? []).map((p) => p.pr.html_url),
  }));
  let order = prOrder;
  if (order.ticketId !== selectedId) {
    order = { ticketId: selectedId, urls: (livePRs ?? []).map((p) => p.pr.html_url) };
    setPrOrder(order);
  } else {
    const added = (livePRs ?? []).filter((p) => !order.urls.includes(p.pr.html_url));
    if (added.length > 0) {
      order = { ticketId: selectedId, urls: [...order.urls, ...added.map((p) => p.pr.html_url)] };
      setPrOrder(order);
    }
  }
  // Pin the default pick for the visit too (unless a jump already picked one),
  // so a PR turning current mid-visit doesn't move the highlight either.
  // My merged PRs fold on the card (unfolded for one card visit), so a folded
  // one is never the pick, nor a ↑/↓ stop. A Merged recently tab never folds.
  const [mergedOpenFor, setMergedOpenFor] = useState<string | null>(null);
  if (mergedOpenFor !== null && mergedOpenFor !== selectedId) setMergedOpenFor(null);
  const mergedOpen =
    selectedId !== null && (mergedOpenFor === selectedId || isMergedTab(selectedId));
  const unfolded = (p: DeckPR) => mergedOpen || !p.pr.merged_at;
  if (selectedId && prPick?.ticketId !== selectedId) {
    const first = livePRs?.find((p) => p.current) ?? livePRs?.find(unfolded);
    if (first) setPrPick({ ticketId: selectedId, url: first.pr.html_url });
  }
  const orderUrls = order.urls;
  // Unseen-comment quotes are held for the card visit too: the dwell marks them
  // seen at 1.5s, which would otherwise pull a quote out from under the reader.
  // A newer comment arriving mid-visit replaces the held one. Adjusted during
  // render, like the PR order.
  const liveJira = selectedTicket?.jiraMention ?? null;
  const [quotes, setQuotes] = useState<HeldQuotes>(() => heldQuotes(selectedId, livePRs, liveJira));
  let held = quotes;
  if (held.ticketId !== selectedId) {
    held = heldQuotes(selectedId, livePRs, liveJira);
    setQuotes(held);
  } else {
    const fresh = (livePRs ?? []).filter(
      (p) => p.unseenComment && p.unseenComment.id !== held.pr[p.pr.html_url]?.id,
    );
    if (fresh.length > 0 || (liveJira && liveJira.id !== held.jira?.id)) {
      const pr = { ...held.pr };
      for (const p of fresh) pr[p.pr.html_url] = p.unseenComment!;
      held = { ticketId: selectedId, pr, jira: liveJira ?? held.jira };
      setQuotes(held);
    }
  }
  const heldPR = held.pr;
  const cardJiraMention = held.jira;
  const cardPRs = useMemo<DeckPR[]>(() => {
    const prs = livePRs ?? [];
    const at = (p: DeckPR) => orderUrls.indexOf(p.pr.html_url);
    return [...prs]
      .sort((a, b) => at(a) - at(b))
      .map((p) =>
        p.unseenComment || !heldPR[p.pr.html_url]
          ? p
          : { ...p, unseenComment: heldPR[p.pr.html_url] },
      );
  }, [livePRs, orderUrls, heldPR]);
  const shownPRs = useMemo(
    () => (mergedOpen ? cardPRs : cardPRs.filter((p) => !p.pr.merged_at)),
    [cardPRs, mergedOpen],
  );
  const pickedPR =
    (prPick?.ticketId === selectedId && shownPRs.find((p) => p.pr.html_url === prPick.url)) ||
    shownPRs.find((p) => p.current) ||
    shownPRs[0] ||
    null;
  const selectedPrUrl = pickedPR?.pr.html_url ?? null;

  const selectTicket = useCallback(
    (id: string) => {
      select(id);
      setPrPick(null);
    },
    [select],
  );
  // A rail click: an explicit move, swiped by rail order.
  const clickTicket = useCallback(
    (id: string) => {
      intendNav(id);
      selectTicket(id);
    },
    [intendNav, selectTicket],
  );
  // A reopened tab lands in Open, so `g c` (only current) turns off to show it.
  const reopenTicket = useCallback(
    (id: string) => {
      reopen(id);
      setOnlyCurrent(false);
      intendNav(id);
      selectTicket(id);
    },
    [reopen, selectTicket, setOnlyCurrent, intendNav],
  );
  // Opening a PR (⏎ or a click) marks it seen immediately (spec §5.8).
  const openPR = useCallback(
    (pr: GitHubPR) => {
      markSeen({ [pr.html_url]: pr.updated_at }, stamp());
      setSelectedPR(pr);
    },
    [markSeen, stamp],
  );
  // The modal shows the refreshed PR, and it stays seen since it's being looked at.
  const onModalPRRefreshed = useCallback(
    (fresh: GitHubPR) => {
      onPRRefreshed?.(fresh);
      if (fresh.merged_at) patchMerged(fresh);
      markSeen({ [fresh.html_url]: fresh.updated_at }, stamp());
      setSelectedPR((cur) => (cur?.html_url === fresh.html_url ? fresh : cur));
    },
    [onPRRefreshed, patchMerged, markSeen, stamp],
  );

  // Dwell: after 1.5s on a card, every PR on it is seen at its updated_at, and a
  // keyed ticket's `ticket:<KEY>` at now (for Jira mentions and PR-less tickets).
  // The callback reads the latest card through a ref so it stays stable and a
  // data refresh doesn't restart the timer.
  const seenRef = useRef<() => void>(noop);
  seenRef.current = () => {
    if (!selectedTicket) return;
    const entries: Record<string, string> = {};
    for (const p of selectedTicket.prs) entries[p.pr.html_url] = p.pr.updated_at;
    const at = stamp();
    if (selectedTicket.key) entries[ticketPin(selectedTicket.key)] = at.toISOString();
    markSeen(entries, at);
  };
  const onDwell = useCallback(() => seenRef.current(), []);
  // Merged tabs aren't seen-tracked (and their key's Jira mentions belong to the open tab).
  useSeenTimer(
    configured && mode === "focus" && !prModalOpen && !isMergedTab(selectedId) ? selectedId : null,
    onDwell,
  );

  // The `.` composer: open for one card and PR (null url = a PR-less ticket).
  // It shows only while that card and PR are still the selected ones.
  const [composer, setComposer] = useState<{ ticketId: string; url: string | null } | null>(null);
  const composing =
    composer !== null &&
    composer.ticketId === selectedId &&
    composer.url === (pickedPR?.pr.html_url ?? null);
  // Moving to another card or PR drops the composer rather than leaving it parked.
  useEffect(() => {
    if (composer && !composing) setComposer(null);
  }, [composer, composing]);
  const cancelNote = useCallback(() => setComposer(null), []);
  const saveNote = useCallback(
    async (text: string) => {
      const pr = pickedPR?.pr;
      try {
        if (pr) await addNote("github_pr", text, prNoteKey(pr));
        else if (selectedTicket?.key) await addNote("jira_ticket", text, selectedTicket.key);
        else return;
      } catch (err) {
        showToast("Couldn't save the note");
        throw err;
      }
      setComposer(null);
      showToast("Note saved");
    },
    [pickedPR, selectedTicket, addNote, showToast],
  );

  const selectPr = useCallback(
    (url: string) => {
      if (selectedId) setPrPick({ ticketId: selectedId, url });
    },
    [selectedId],
  );

  // A tab leaving the rail: if it was the selected one, selection moves to the
  // next ticket in rail order, skipping Merged recently as ←/→ do.
  const leaveTab = useCallback(
    (id: string) => {
      if (id !== selectedId) return;
      const i = stops.findIndex((t) => t.id === id);
      const rest = stops.filter((t) => t.id !== id);
      const next = stops.slice(i + 1).find((t) => t.id !== id) ?? rest[0];
      if (next) {
        intendNav(next.id, "next");
        selectTicket(next.id);
      } else select(null);
    },
    [selectedId, stops, selectTicket, select, intendNav],
  );

  // x (or ⌘⌫ in ⌘K): close into Closed; if it was the selected ticket, selection
  // moves to the next ticket in rail order.
  const closeTicket = useCallback(
    (id: string) => {
      // Never before the ticket's newest PR update: a PR clock ahead of ours
      // would otherwise reopen the tab on the next build.
      const t = [...deck.current, ...deck.open].find((x) => x.id === id);
      const newest = Math.max(0, ...(t?.prs ?? []).map((p) => Date.parse(p.pr.updated_at) || 0));
      close(id, new Date(Math.max(stamp().getTime(), newest)));
      leaveTab(id);
    },
    [close, stamp, deck, leaveTab],
  );

  // Resolve on a note tab: the tab leaves the deck, so selection moves on as for x.
  const resolveNoteTab = useCallback(
    async (note: Note) => {
      if (!resolveNote) return;
      try {
        await resolveNote(note.id);
      } catch {
        showToast("Couldn't resolve the note");
        return;
      }
      leaveTab(notePin(note.id));
      showToast("Note resolved");
    },
    [resolveNote, leaveTab, showToast],
  );

  // Read through a ref so a new onRefresh identity doesn't re-bind the deck keys.
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;
  const refresh = useCallback(() => refreshRef.current(), []);

  // The ⌘K outside-PR fetch in flight: closing its loading modal, opening the
  // palette again or a newer fetch supersedes it, so a late result never
  // reopens a closed modal or lands one on the palette.
  const prFetchSeq = useRef(0);
  const hidePRModal = useCallback(() => {
    prFetchSeq.current++;
    setPendingPR(null);
    setSelectedPR(null);
  }, []);
  const openPalette = useCallback(() => {
    prFetchSeq.current++;
    setPaletteOpen(true);
  }, []);
  // ⌘K: ignored while another modal or drawer is open (two focus traps would fight).
  const togglePalette = useCallback(() => {
    if (paletteOpen) setPaletteOpen(false);
    else if (!drawerOpen() && !prModalOpen) openPalette();
  }, [paletteOpen, prModalOpen, openPalette]);
  const deckKeys = useMemo<DeckKeyHandlers>(() => {
    // The drawer/modal check lives in useDeckKeys (isBlocked), before any
    // preventDefault; this guard covers ⌘K's palette commands calling handlers.
    const guard = (fn: () => void) => () => {
      if (!drawerOpen()) fn();
    };
    const step = (delta: number) => {
      if (stops.length === 0) return;
      const i = stops.findIndex((t) => t.id === selectedId);
      const target = stops[(i + delta + stops.length) % stops.length].id;
      intendNav(target, delta > 0 ? "next" : "prev");
      selectTicket(target);
    };
    const movePr = (delta: number) => {
      const i = shownPRs.findIndex((p) => p.pr.html_url === selectedPrUrl);
      const next = shownPRs[Math.min(Math.max(i + delta, 0), shownPRs.length - 1)];
      if (next) selectPr(next.pr.html_url);
    };
    const pr = pickedPR?.pr ?? null;
    const i = rail.findIndex((t) => t.id === selectedId);
    return {
      next: guard(() => step(1)),
      prev: guard(() => step(-1)),
      down: guard(() => movePr(1)),
      up: guard(() => movePr(-1)),
      // Enter on a note tab opens the note editor.
      open: guard(() => {
        if (pr) openPR(pr);
        else if (selectedTicket?.noteItem) onOpenNote?.(selectedTicket.noteItem);
      }),
      openExternal: guard(() => pr && window.open(pr.html_url, "_blank", "noopener,noreferrer")),
      // Space: the selected PR, or the ticket (or note tab) itself when it has no
      // PRs or the selected one has merged (a merged PR can't be current).
      toggleCurrent: guard(() => {
        // Merged tabs are read-only: nothing to work on, nothing to close.
        if (!selectedTicket || isMergedTab(selectedTicket.id)) return;
        if (pr && !pr.merged_at) toggleCurrent(prPin(pr), selectedTicket.id);
        else if (selectedTicket.key)
          toggleCurrent(ticketPin(selectedTicket.key), selectedTicket.id);
        else if (selectedTicket.noteItem)
          toggleCurrent(notePin(selectedTicket.noteItem.id), selectedTicket.id);
      }),
      // x: close into Closed; selection moves to the next ticket in rail order.
      close: guard(
        () => selectedTicket && !isMergedTab(selectedTicket.id) && closeTicket(selectedTicket.id),
      ),
      unread: guard(() => pr && markUnread(pr.html_url)),
      // n: the next ticket after the selected one (wrapping) with unseen activity.
      nextUpdated: guard(() => {
        const after = [...rail.slice(i + 1), ...rail.slice(0, Math.max(i, 0))];
        const next = after.find((t) => t.unseen && t.id !== selectedId);
        if (next) {
          // "Next updated" always swipes forward, even when it wraps.
          intendNav(next.id, "next");
          selectTicket(next.id);
        } else showToast("Nothing new");
      }),
      toggleOnlyCurrent: guard(() => setOnlyCurrent((v) => !v)),
      // .: the inline note composer under the selected PR (or the PR-less ticket).
      note: guard(() => {
        if (!selectedTicket) return;
        if (pr) setComposer({ ticketId: selectedTicket.id, url: pr.html_url });
        else if (selectedTicket.key) setComposer({ ticketId: selectedTicket.id, url: null });
      }),
      refresh: guard(refresh),
      palette: togglePalette,
      // F / S are handled by the mode effect above.
      focusMode: noop,
      standupMode: noop,
      help: guard(() => setHelpOpen(true)),
    };
  }, [
    rail,
    stops,
    selectedId,
    selectedTicket,
    shownPRs,
    selectedPrUrl,
    pickedPR,
    selectTicket,
    selectPr,
    openPR,
    onOpenNote,
    toggleCurrent,
    closeTicket,
    markUnread,
    showToast,
    setOnlyCurrent,
    refresh,
    togglePalette,
    intendNav,
  ]);
  useDeckKeys(deckKeys, {
    enabled: configured && mode === "focus",
    blocked: prModalOpen || helpOpen,
    isBlocked: drawerOpen,
  });

  // ⌘K in List View and Standup too ("from anywhere on the page"); Focus gets it from useDeckKeys.
  useEffect(() => {
    if (!configured || mode === "focus") return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
      if (e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      togglePalette();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [configured, mode, togglePalette]);

  useEffect(() => {
    if (!configured) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
      if (e.key.toLowerCase() !== "r") return;
      e.preventDefault();
      refresh();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [configured, refresh]);

  // ⌘K jump: reopens a closed tab, and clears `g c` if the target isn't current.
  const jumpTo = useCallback(
    (ticketId: string, prUrl: string | null) => {
      if (deck.closed.some((t) => t.id === ticketId)) {
        reopen(ticketId);
        setOnlyCurrent(false);
      } else if (onlyCurrent && !deck.current.some((t) => t.id === ticketId)) {
        setOnlyCurrent(false);
      }
      const target = [...deck.current, ...deck.open, ...deck.closed]
        .find((t) => t.id === ticketId)
        ?.prs.find((p) => p.pr.html_url === prUrl);
      if (target?.pr.merged_at) setMergedOpenFor(ticketId);
      intendNav(ticketId);
      select(ticketId);
      setPrPick(prUrl ? { ticketId, url: prUrl } : null);
      setMode("focus");
    },
    [deck, onlyCurrent, reopen, select, setOnlyCurrent, setMode, intendNav],
  );

  const onPaletteAction = useCallback(
    (action: PaletteAction, r: SearchResult) => {
      const ext = r.external;
      if (ext?.kind === "ticket") {
        if (openIssue) openIssue(ext.key);
        else {
          const url = jiraBrowseUrl(jiraBaseUrl, ext.key);
          if (url) openTab(url);
        }
        return;
      }
      if (ext?.kind === "pr") {
        // Not in the deck: the one on-demand fetch the deck makes (spec §5.11).
        if (action === "jump" || action === "openModal") {
          const [owner, repo] = ext.repo.split("/");
          const seq = ++prFetchSeq.current;
          setPendingPR(ext);
          fetchPR(owner, repo, ext.number).then(
            (pr) => {
              if (seq !== prFetchSeq.current) return;
              setPendingPR(null);
              setSelectedPR(pr);
            },
            () => {
              if (seq !== prFetchSeq.current) return;
              setPendingPR(null);
              showToast("Couldn't load that PR");
            },
          );
        } else if (action === "openGitHub") openTab(ext.url);
        else if (action === "copyLink") onCopyLink(ext.url);
        return;
      }
      const id = r.ticketId;
      if (!id) return;
      const pr = r.pr;
      switch (action) {
        case "jump":
          jumpTo(id, pr?.html_url ?? null);
          break;
        case "toggleCurrent":
          if (pr && !pr.merged_at) toggleCurrent(prPin(pr), id);
          else if (r.ticketKey) toggleCurrent(ticketPin(r.ticketKey), id);
          else if (id.startsWith("note:")) toggleCurrent(id, id);
          break;
        case "openModal":
          if (!pr) break;
          jumpTo(id, pr.html_url);
          openPR(pr);
          break;
        case "openGitHub":
          if (pr) openTab(pr.html_url);
          break;
        case "copyBranch":
          if (pr?.head?.ref) onCopyBranch(pr.head.ref);
          break;
        case "copyLink":
          if (pr) onCopyLink(pr.html_url);
          break;
        case "note": {
          // Jump to the card, then open the composer under that PR (or the PR-less ticket).
          const t = [...deck.current, ...deck.open, ...deck.closed].find((x) => x.id === id);
          if (!t) break;
          const url = pr?.html_url ?? (t.prs.find((p) => p.current) ?? t.prs[0])?.pr.html_url;
          if (!url && !t.key) break;
          jumpTo(id, url ?? null);
          setComposer({ ticketId: id, url: url ?? null });
          break;
        }
        case "closeReopen":
          if (deck.closed.some((t) => t.id === id)) reopenTicket(id);
          else closeTicket(id);
          break;
        case "unread":
          if (!pr) break;
          markUnread(pr.html_url);
          showToast("Marked unread");
          break;
      }
    },
    [
      deck,
      openIssue,
      jiraBaseUrl,
      showToast,
      onCopyLink,
      onCopyBranch,
      jumpTo,
      toggleCurrent,
      openPR,
      reopenTicket,
      closeTicket,
      markUnread,
    ],
  );
  // Jira mentions carry no url: show the issue in the drawer, else link to the
  // comment, else (no Jira base URL) there is nothing to open.
  const onOpenMention = useCallback(
    (m: MentionItem) => {
      if (m.source !== "Jira") {
        if (m.url) openTab(m.url);
        return;
      }
      if (m.ticketKey && openIssue) openIssue(m.ticketKey);
      else if (m.url) openTab(m.url);
      else if (m.ticketKey) {
        const url = jiraCommentUrl(jiraBaseUrl, m.ticketKey, m.id);
        if (url) openTab(url);
      }
    },
    [openIssue, jiraBaseUrl],
  );

  // On a phone the Closed group lives in the rail drawer, so it opens too.
  const showClosed = useCallback(() => {
    setClosedFolded(false);
    if (phone) setRailOpen(true);
  }, [setClosedFolded, phone]);
  const paletteCommands = useMemo<PaletteCommand[]>(
    () => [
      {
        id: "next",
        label: "Next updated ticket",
        keys: "n",
        run: () => {
          setMode("focus");
          deckKeys.nextUpdated();
        },
      },
      {
        id: "only-current",
        label: onlyCurrent ? "Show all tickets" : "Show only current",
        keys: "g c",
        run: () => {
          setMode("focus");
          setOnlyCurrent((v) => !v);
        },
      },
      {
        id: "closed",
        label: closedFolded ? "Show closed" : "Hide closed",
        run: () => {
          setMode("focus");
          if (closedFolded) showClosed();
          else setClosedFolded(true);
        },
      },
      { id: "refresh", label: "Refresh", keys: "r", run: refresh },
      ...MODES.filter((m) => m !== mode).map((m) => ({
        id: m,
        label: `Switch to ${MODE_LABELS[m]}`,
        keys: MODE_KEYS[m],
        run: () => setMode(m),
      })),
      {
        id: "hints",
        label: hideHints ? "Show key hints" : "Hide key hints",
        run: () => setHideHints((v) => !v),
      },
    ],
    [
      deckKeys,
      onlyCurrent,
      closedFolded,
      hideHints,
      mode,
      refresh,
      setMode,
      setOnlyCurrent,
      setClosedFolded,
      setHideHints,
      showClosed,
    ],
  );
  const shownCommands = useMemo(
    () => (phone ? paletteCommands.filter((c) => PHONE_COMMANDS.has(c.id)) : paletteCommands),
    [phone, paletteCommands],
  );
  const hidePalette = useCallback(() => setPaletteOpen(false), []);
  const hideHelp = useCallback(() => setHelpOpen(false), []);
  const toStandup = useCallback(() => setMode("standup"), [setMode]);
  const copyStandup = useCallback(
    () => copy(markdown, "Copied standup to clipboard"),
    [copy, markdown],
  );
  // Standup ticket lines: the Jira drawer, else the issue in a new tab.
  const openTicketKey = useCallback(
    (key: string) => {
      if (openIssue) openIssue(key);
      else {
        const url = jiraBrowseUrl(jiraBaseUrl, key);
        if (url) openTab(url);
      }
    },
    [openIssue, jiraBaseUrl],
  );

  if (!configured) {
    return (
      <EmptyState
        icon={<IconSun size={40} stroke={1.5} />}
        title="Connect Jira and GitHub"
        description="Add your credentials in Settings to see your workday."
      />
    );
  }

  const sinceLabel = formatSinceLabel(since);
  // First load: skeletons until every source has data, fetched now or saved by
  // an earlier session (shown with its age), rather than a half-built deck that
  // reshuffles as the missing sources land. A failed source shows whatever is
  // cached instead of skeletons forever.
  // The merged list counts as a source here: the Merged recently group sits
  // above Open, so landing late would push every Open row down.
  const firstLoad =
    (!(sourcesLoaded || sourcesSaved) || (mergedPRs === null && !extras.merged.error)) &&
    !sourceError;
  // The oldest data on screen, and whether anything behind it is refetching.
  const shownAt = [
    props.updatedAt ? parseTimestamp(props.updatedAt).getTime() : null,
    extras.dataAt,
  ].filter((t): t is number => typeof t === "number" && Number.isFinite(t));
  const dataAt = shownAt.length > 0 ? new Date(Math.min(...shownAt)).toISOString() : undefined;
  const refreshing = !firstLoad && (loading || mentionsLoading || extras.updating);
  // Counts wait for every source the deck reads (notes, mentions and merged PRs
  // too), so they don't climb as each one lands; a refresh hides them again.
  const countsReady =
    !firstLoad && !loading && !mentionsLoading && notesLoaded && !ticketMergedLoading;
  const notStartedCount =
    sections.notStarted.items.length + sections.notStarted.offSprintItems.length;
  const summary = `${deck.counts.tickets} tickets · ${deck.counts.current} current · ${deck.counts.unseen} updated`;
  const { done, workingOn, reviewing, blockers, waiting } = sections;
  const standupIncomplete =
    sourceError !== null ||
    [done, workingOn, reviewing, blockers, waiting].some((sec) => sec.error !== null);

  return (
    <CopyTicketContext.Provider value={onCopyTicketLink}>
      <CopyPRLinkContext.Provider value={onCopyLink}>
        <CopyPRLinksContext.Provider value={onCopyLinks}>
          <ViewerLoginContext.Provider value={props.githubUsername ?? ""}>
            <div className={`workday-page${phone ? " workday-page--phone" : ""}`}>
              {!phone && (
                <div className="workday-header">
                  <SegmentedTabs
                    className="inline-control workday-mode-toggle"
                    tabs={MODES.map((m) => ({
                      key: m,
                      label: (
                        <>
                          {MODE_LABELS[m]} <kbd>{MODE_KEYS[m]}</kbd>
                        </>
                      ),
                    }))}
                    activeKey={mode}
                    onChange={(k) => setMode(k as Mode)}
                  />
                  <span className="workday-date-pill">{formatSinceLabel(now)}</span>
                  {countsReady && <span className="workday-summary">{summary}</span>}
                  <Button
                    variant="link"
                    size="sm"
                    className="workday-cmd-k-hint"
                    title="Find and act (⌘K)"
                    onClick={openPalette}
                  >
                    ⌘K find &amp; act
                  </Button>
                  <div className="workday-header-spacer" />
                  {mode === "list" && (
                    <Button
                      variant="outline-secondary"
                      size="sm"
                      onClick={toggleCollapseAll}
                      title={allCollapsed ? "Expand all sections" : "Collapse all sections"}
                    >
                      {allCollapsed ? <IconFoldDown size={14} /> : <IconFold size={14} />}{" "}
                      {allCollapsed ? "Expand all" : "Collapse all"}
                    </Button>
                  )}
                  {mode === "standup" && (
                    <>
                      <SegmentedTabs
                        className="inline-control"
                        tabs={LOOKBACKS.map((l) => ({ key: l, label: LOOKBACK_LABELS[l] }))}
                        activeKey={lookback}
                        onChange={(k) => setLookback(k as Lookback)}
                      />
                      <Button variant="primary" size="sm" onClick={copyStandup}>
                        <IconCopy size={14} /> Copy
                      </Button>
                    </>
                  )}
                  <LastUpdated at={dataAt} updating={refreshing} staleAfterMs={STALE_AFTER_MS} />
                  {/* The spinner takes the icon's place, so nothing in the row moves. */}
                  <Button variant="outline-secondary" size="sm" onClick={onRefresh}>
                    {refreshing ? (
                      <Spinner
                        animation="border"
                        size="sm"
                        role="status"
                        aria-label="Refreshing"
                        className="workday-refresh-spinner"
                      />
                    ) : (
                      <IconRefresh size={14} />
                    )}{" "}
                    Refresh
                  </Button>
                </div>
              )}

              {mode === "focus" ? (
                <DeckMode
                  deck={shownDeck}
                  selectedId={selectedId}
                  onSelect={clickTicket}
                  selectedPrUrl={selectedPrUrl}
                  cardPRs={cardPRs}
                  cardJiraMention={cardJiraMention}
                  onSelectPr={selectPr}
                  onOpen={openPR}
                  jiraBaseUrl={jiraBaseUrl}
                  now={now}
                  closedFolded={closedFolded}
                  onToggleClosed={() => setClosedFolded((v) => !v)}
                  onReopen={reopenTicket}
                  onlyCurrent={onlyCurrent}
                  onOpenNote={onOpenNote}
                  composing={composing}
                  onSaveNote={saveNote}
                  onCancelNote={cancelNote}
                  onResolveNote={resolveNote ? resolveNoteTab : undefined}
                  mergedOpen={mergedOpen}
                  onToggleMerged={() => setMergedOpenFor(mergedOpen ? null : selectedId)}
                  swipe={swipe.dir}
                  stops={stops}
                  onPrev={deckKeys.prev}
                  onNext={deckKeys.next}
                  loading={firstLoad}
                  countsReady={countsReady}
                  sourceError={sourceErrorText(sourceError)}
                  onRetry={refresh}
                  notStartedCount={notStartedCount}
                  onShowClosed={showClosed}
                  onSwitchToStandup={phone ? undefined : toStandup}
                  navHints={!hideHints}
                  phone={
                    phone
                      ? {
                          railOpen,
                          onRailOpenChange: setRailOpen,
                          position: stops.findIndex((t) => t.id === selectedId) + 1,
                          total: stops.length,
                          tickets: rail.length,
                          jumps: deckJumps(rail),
                          staleNote: (
                            <LastUpdated
                              at={dataAt}
                              updating={refreshing}
                              staleAfterMs={STALE_AFTER_MS}
                              staleOnly
                            />
                          ),
                          mergedNew: mergedSeen.hasNew,
                          activityNew,
                          onFind: openPalette,
                        }
                      : undefined
                  }
                />
              ) : mode === "list" ? (
                <div className="workday-list" data-testid="workday-list">
                  <PinContext.Provider value={pinContext}>
                    <FocusMode
                      focus={focus}
                      loading={loading}
                      mentionsLoading={mentionsLoading}
                      jiraBaseUrl={jiraBaseUrl}
                      ticketTitles={ticketTitles}
                      now={now}
                      sectionToggle={sectionToggle}
                      onOpen={setSelectedPR}
                    />
                  </PinContext.Provider>
                </div>
              ) : (
                <StandupSheet
                  groups={groups}
                  sinceLabel={sinceLabel}
                  loading={loading}
                  doneLoading={done.loading}
                  incomplete={standupIncomplete}
                  onOpenPR={setSelectedPR}
                  onOpenTicket={openTicketKey}
                  note={{
                    now,
                    notes,
                    notesLoaded,
                    addNote,
                    editNote,
                    onChange: setNoteText,
                  }}
                />
              )}

              {mode === "focus" && !hideHints && !phone && (
                // "? all keys" leads: the bar clips on the right, so it must never be the one cut.
                <div className="deck-hints" data-testid="deck-hints">
                  <span>
                    <kbd>?</kbd> all keys
                  </span>
                  <span>
                    <kbd>←→</kbd> previous/next
                  </span>
                  <span>
                    <kbd>↑↓</kbd> pick PR
                  </span>
                  <span>
                    <kbd>Space</kbd> current
                  </span>
                  <span>
                    <kbd>⏎</kbd> open
                  </span>
                  <span>
                    <kbd>.</kbd> note
                  </span>
                  <span>
                    <kbd>x</kbd> close
                  </span>
                  <span>
                    <kbd>n</kbd> next updated
                  </span>
                  <span>
                    <kbd>⌘K</kbd> find
                  </span>
                </div>
              )}

              <ShortcutSheet show={helpOpen} onHide={hideHelp} />

              <PRDetailModal
                pr={selectedPR}
                pending={pendingPR}
                onHide={hidePRModal}
                jiraBaseUrl={jiraBaseUrl}
                onRefreshed={onModalPRRefreshed}
                dataAt={dataAt}
              />

              <CommandPalette
                phone={phone}
                show={paletteOpen}
                onHide={hidePalette}
                deck={deck}
                commands={shownCommands}
                onAction={onPaletteAction}
                onOpenMention={onOpenMention}
              />

              <Toast message={toast.message} visible={toast.visible} />
            </div>
          </ViewerLoginContext.Provider>
        </CopyPRLinksContext.Provider>
      </CopyPRLinkContext.Provider>
    </CopyTicketContext.Provider>
  );
}
