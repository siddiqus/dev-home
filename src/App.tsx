import { useState, useEffect, useMemo, useRef, useCallback, lazy, Suspense } from "react";
import Container from "react-bootstrap/Container";
import Navbar from "react-bootstrap/Navbar";
import Spinner from "react-bootstrap/Spinner";
import {
  IconCode,
  IconRefresh,
  IconSettings,
  IconBrandGithub,
  IconLayoutDashboard,
  IconColumns3,
  IconNotes,
  IconSubtask,
  IconSearch,
  IconAt,
  IconGitPullRequest,
  IconEye,
  IconBuilding,
  IconClock,
  IconUsersGroup,
  IconChartBar,
  IconSun,
  IconMoon,
  IconFilePlus,
  IconMenu2,
  type Icon,
} from "@tabler/icons-react";
import { useConfig } from "./hooks/useConfig";
import { useTheme } from "./hooks/useTheme";
import { useIsPhone } from "./hooks/useIsPhone";
import { usePullToRefresh } from "./hooks/usePullToRefresh";
import { useDashboard } from "./hooks/useDashboard";
import { useNotes } from "./hooks/useNotes";
import { useReminderScheduler } from "./hooks/useReminderScheduler";
import { useRecentTeams } from "./hooks/useRecentTeams";
import { readTeamNames } from "./services/teamsStore";
import { RecentTeamsNav } from "./views/teams/RecentTeamsNav";
import { AppProviders } from "./context/AppProviders";
import { SourceErrorAlert } from "./components/SourceErrorAlert";
import { reviewRequestSource } from "./context/MergeContext";
import { SummaryView } from "./views/summary/SummaryView";
import { JiraTasks } from "./components/JiraTasks";
import { JiraMentionsView } from "./views/mentions/JiraMentionsView";
import { GitHubMentionsView } from "./views/mentions/GitHubMentionsView";
import { PRsView } from "./views/prs/PRsView";
import { ReviewsView } from "./views/reviews/ReviewsView";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { UpdateToast } from "./components/UpdateToast";
import { Toast, useToast } from "./components/Toast";
import { useBackExitPrompt } from "./hooks/useBackClose";
import { AnalyticsConsent } from "./components/AnalyticsConsent";
import { ConnectionBanner } from "./components/ConnectionBanner";
import { PullIndicator } from "./components/PullIndicator";
import { PhoneMenu } from "./components/PhoneMenu";
import { useKanban } from "./hooks/useKanban";
import { usePomodoro } from "./hooks/usePomodoro";
import { PomodoroBadge } from "./views/pomodoro/PomodoroBadge";
import type { FocusableItem, GitHubPR } from "./types";
import { getReferenceUrl, getNoteDisplayTitle } from "./utils/text";
import { noteBadge } from "./utils/noteBadge";
import { NAV_GROUPS, effectiveTabFor, isTabVisible } from "./config/navTabs";
import { sourcesFor, isRemoteSource, PAGE_REFRESH, type DataSource } from "./config/tabData";
import { useKeyboardShortcuts, getShortcutTitle, isMac } from "./hooks/useKeyboardShortcuts";
import { jiraBrowseUrl } from "./utils/tickets";
import { prNoteKey } from "./utils/prNotes";
import { trackEvent } from "./lib/analytics";

// Views off the default (summary) path load on first visit. Heavy deps ride along:
// tiptap in the note editor, @dnd-kit in the board, the cockpit in team dashboard.
const JiraIssueSearch = lazy(() =>
  import("./components/JiraIssueSearch").then((m) => ({ default: m.JiraIssueSearch })),
);
const PersonalNotes = lazy(() =>
  import("./views/notes/PersonalNotes").then((m) => ({ default: m.PersonalNotes })),
);
const NoteEditorModal = lazy(() =>
  import("./views/notes/NoteEditorModal").then((m) => ({ default: m.NoteEditorModal })),
);
const SettingsView = lazy(() =>
  import("./views/settings/SettingsView").then((m) => ({ default: m.SettingsView })),
);
const KanbanBoard = lazy(() =>
  import("./views/kanban/KanbanBoard").then((m) => ({ default: m.KanbanBoard })),
);
const OrgPRsView = lazy(() =>
  import("./views/orgPRs/OrgPRsView").then((m) => ({ default: m.OrgPRsView })),
);
const PhonePRSearch = lazy(() =>
  import("./views/orgPRs/PhonePRSearch").then((m) => ({ default: m.PhonePRSearch })),
);
const TeamsView = lazy(() =>
  import("./views/teams/TeamsView").then((m) => ({ default: m.TeamsView })),
);
const TeamDashboardView = lazy(() =>
  import("./views/teams/TeamDashboardView").then((m) => ({ default: m.TeamDashboardView })),
);
const PomodoroView = lazy(() =>
  import("./views/pomodoro/PomodoroView").then((m) => ({ default: m.PomodoroView })),
);
const WorkdayView = lazy(() =>
  import("./views/workday/WorkdayView").then((m) => ({ default: m.WorkdayView })),
);

const viewFallback = (
  <div className="d-flex justify-content-center py-5">
    <Spinner animation="border" size="sm" variant="secondary" />
  </div>
);

// Compact "time since last refresh" label for the sidebar refresh button.
function formatAgo(ts: number, now: number): string {
  const mins = Math.floor(Math.max(0, now - ts) / 60000);
  if (mins < 1) return "just now";
  if (mins === 1) return "1 min ago";
  if (mins < 60) return `${mins} mins ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs === 1) return "1 hr ago";
  if (hrs < 24) return `${hrs} hrs ago`;
  const days = Math.floor(hrs / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

export default function App() {
  const [activeTab, setActiveTab] = useState(() => {
    const saved = localStorage.getItem("dev-home-active-tab");
    // Workday V2 became Workday.
    return (saved === "workday-v2" ? "workday" : saved) || "summary";
  });
  const prevTabRef = useRef(activeTab !== "settings" ? activeTab : "summary");
  useEffect(() => {
    localStorage.setItem("dev-home-active-tab", activeTab);
    if (activeTab !== "settings") {
      prevTabRef.current = activeTab;
    }
  }, [activeTab]);
  // A team clicked in the sidebar or Manage Teams, for the dashboard to open on
  // its Overview; cleared once applied so a later remount keeps what's showing.
  const [teamOpenRequest, setTeamOpenRequest] = useState<{ teamId: number } | null>(null);
  const openTeamDashboard = (teamId: number) => {
    setTeamOpenRequest({ teamId });
    setActiveTab("team-dashboard");
  };
  const clearTeamOpenRequest = useCallback(() => setTeamOpenRequest(null), []);
  // The sidebar's recent teams: the dashboards visited last, by name. Names are
  // read from local storage and re-read when Manage Teams changes the list.
  const { recent: recentTeams, visit: visitTeam } = useRecentTeams();
  const [teamNames, setTeamNames] = useState(readTeamNames);
  const refreshTeamNames = useCallback(() => setTeamNames(readTeamNames()), []);
  // The team on the dashboard, for the sidebar highlight.
  const [shownTeamId, setShownTeamId] = useState<number | null>(null);
  const handleTeamShown = useCallback(
    (teamId: number | null) => {
      setShownTeamId(teamId);
      if (teamId != null) visitTeam(teamId);
    },
    [visitTeam],
  );
  // useTheme() applies the stored/OS theme and keeps it live. The topbar exposes a
  // quick light/dark toggle; Settings' ThemePicker drives the full choice (incl. "system").
  const {
    preference: themePreference,
    setPreference: setThemePreference,
    resolvedTheme,
    toggleTheme,
  } = useTheme();
  const {
    configured,
    loading: configLoading,
    backendOnline,
    jiraBaseUrl,
    githubOrg,
    githubUsername,
    hiddenTabs,
    weekendDays,
    saveSettings,
    refreshConfig,
  } = useConfig();

  // A phone gets Workday Focus alone: no sidebar, a trimmed top bar.
  const phone = useIsPhone();
  // The installed app on a phone: a Back with nothing open asks before leaving.
  const exitToast = useToast(2500);
  useBackExitPrompt(() => exitToast.show("Swipe back again to exit", { tone: "neutral" }));
  // The phone's app menu, behind the top bar's ☰.
  const [phoneMenuOpen, setPhoneMenuOpen] = useState(false);

  // Settings until configured; then the saved tab, or summary if it's unknown
  // (e.g. a stale saved key), hidden, or missing its prerequisites. A phone
  // shows Workday whatever the saved tab.
  const effectiveTab = effectiveTabFor(activeTab, {
    configured,
    configLoading,
    phone,
    hiddenTabs,
    githubOrg,
  });

  // Tabs don't change the URL, so Clarity sees one page; a per-tab event is what
  // tells views apart in its filters and recordings. Wait for config so the
  // pre-load guess doesn't log a tab the user never saw.
  useEffect(() => {
    if (!configLoading) trackEvent(`tab_${effectiveTab}`);
  }, [effectiveTab, configLoading]);

  // Data sources the current tab needs (src/config/tabData.ts). Drives lazy
  // loading, per-tab hook gating, sidebar badges, and the scoped Refresh button.
  const boardEnabled = !hiddenTabs.includes("board");
  const activeSources = useMemo(
    () => new Set(sourcesFor(effectiveTab, { boardEnabled })),
    [effectiveTab, boardEnabled],
  );

  const {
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
  } = useDashboard(configured);
  // Workday's "Last updated": its least recently fetched source (this session or
  // saved by an earlier one), so the label never claims fresher data than is on
  // screen. A source with no data yet is skipped.
  const workdayUpdatedAt = useMemo(() => {
    const times = PAGE_REFRESH.workday.sources
      .map((s) => fetchedAt.get(s) ?? savedAt.get(s))
      .filter((t): t is number => t !== undefined);
    return times.length > 0 ? new Date(Math.min(...times)).toISOString() : undefined;
  }, [fetchedAt, savedAt]);
  const hasData = (s: DataSource) => loadedSources.has(s) || savedAt.has(s);
  const notesApi = useNotes(configured);
  const {
    notes,
    unresolvedNotes,
    loading: notesLoading,
    loaded: notesLoaded,
    addNote,
    editNote,
    resolveNote,
    unresolveNote,
    pinNote,
    unpinNote,
    removeNote,
    refresh: refreshNotes,
  } = notesApi;
  // App-level so reminders fire regardless of the active tab. dueReminderCount
  // drives the Notes sidebar badge and updates ~every 15s as reminders come due.
  const { dueCount: dueReminderCount } = useReminderScheduler(notes, notesLoaded);
  const kanbanNotes = useMemo(
    () =>
      unresolvedNotes.filter((n) => {
        const firstLine = (n.content || "").split("\n")[0].trimStart();
        return /^#[Tt]odo\b/.test(firstLine);
      }),
    [unresolvedNotes],
  );
  const {
    columnTiles,
    loading: kanbanLoading,
    doneItemIds,
    moveItem: kanbanMoveItem,
    refresh: refreshKanban,
  } = useKanban({
    active: configured && activeSources.has("kanban"),
    openPRs,
    reviewRequests,
    notes: kanbanNotes,
    prsLoaded: loadedSources.has("openPRs"),
    reviewsLoaded: loadedSources.has("reviewRequests"),
    notesLoaded,
    jiraBaseUrl,
    onResolveNote: resolveNote,
    onUnresolveNote: unresolveNote,
  });
  // Lazily load the remote sources the active tab needs. Idempotent: sources
  // already loaded (or in flight) are skipped. Local sources (notes/kanban)
  // are gated via the hooks above.
  useEffect(() => {
    if (!configured) return;
    ensure(sourcesFor(effectiveTab, { boardEnabled }));
  }, [configured, effectiveTab, boardEnabled, ensure]);

  // Refresh only the currently viewed tab's data (plus its local sources), and
  // bump refreshKey so self-fetching views (PRs, Org PRs) reload too.
  const handleRefresh = useCallback(() => {
    const sources = sourcesFor(effectiveTab, { boardEnabled });
    refresh(sources);
    if (sources.includes("notes")) refreshNotes();
    if (sources.includes("kanban")) refreshKanban();
  }, [effectiveTab, boardEnabled, refresh, refreshNotes, refreshKanban]);

  // A Merge button merged or queued a PR: refetch the open PRs so its row drops
  // out (refreshKey also reloads Workday's and My PRs' merged lists).
  const refreshOpenPRs = useCallback(() => refresh(["openPRs"]), [refresh]);
  const refreshReviews = useCallback(() => refresh(["reviewRequests"]), [refresh]);
  const refreshAfterReviewRequest = useCallback(
    (pr: GitHubPR) => refresh([reviewRequestSource(pr, githubUsername ?? "")]),
    [githubUsername, refresh],
  );

  // Top-bar refresh for pages whose data can be fetched on its own: refetches
  // only that page's primary source(s), skipping enrichment deps (e.g. Jira for
  // My PRs). refresh() also bumps refreshKey, so PRsView's recently-merged list
  // reloads too.
  const sourceLoading: Partial<Record<DataSource, boolean>> = {
    openPRs: openPRsLoading,
    reviewRequests: reviewRequestsLoading,
    githubMentions: githubMentionsLoading,
    jiraIssues: jiraIssuesLoading,
    jiraComments: jiraCommentsLoading,
    notes: notesLoading,
  };
  // A phone's PR search fetches on its own: its refresh just bumps refreshKey
  // (refresh([])), and it reports its own loading.
  const [prSearchLoading, setPrSearchLoading] = useState(false);
  const phonePRSearch = phone && effectiveTab === "org-prs";
  const pageRefresh = phonePRSearch
    ? { sources: [], label: "Refresh PR search" }
    : PAGE_REFRESH[effectiveTab];
  const pageRefreshing = phonePRSearch
    ? prSearchLoading
    : (pageRefresh?.sources.some((s) => sourceLoading[s]) ?? false);
  const handlePageRefresh = useCallback(() => {
    if (!pageRefresh) return;
    if (phonePRSearch) return refresh([]);
    const remote = pageRefresh.sources.filter(isRemoteSource);
    if (remote.length > 0) refresh(remote);
    if (pageRefresh.sources.includes("notes")) refreshNotes();
  }, [pageRefresh, phonePRSearch, refresh, refreshNotes]);

  // Pull to refresh on a phone: the page refetches like its top-bar Refresh,
  // and Settings, which has none, re-checks the backend.
  const [mainEl, setMainEl] = useState<HTMLElement | null>(null);
  const { pull, phase: pullPhase } = usePullToRefresh(mainEl, {
    enabled: phone,
    refreshing: pageRefreshing,
    onRefresh: pageRefresh ? handlePageRefresh : refreshConfig,
  });

  // Track when the last refresh finished, and re-render every 30s so the
  // "(x mins ago)" label next to the Refresh button stays current.
  const [lastRefreshed, setLastRefreshed] = useState<number | null>(null);
  const [nowTs, setNowTs] = useState(() => Date.now());
  const anyLoading = loading || notesLoading || kanbanLoading;
  const wasLoadingRef = useRef(false);
  useEffect(() => {
    if (wasLoadingRef.current && !anyLoading) {
      const now = Date.now();
      setLastRefreshed(now);
      setNowTs(now);
    }
    wasLoadingRef.current = anyLoading;
  }, [anyLoading]);
  useEffect(() => {
    if (lastRefreshed == null) return;
    const id = setInterval(() => setNowTs(Date.now()), 30000);
    return () => clearInterval(id);
  }, [lastRefreshed]);

  // Build focusable items for the Pomodoro picker from every loaded source.
  const focusableItems = useMemo<FocusableItem[]>(() => {
    const items: FocusableItem[] = [];
    const seen = new Set<string>();
    const push = (item: FocusableItem) => {
      const key = `${item.group}:${item.id}`;
      if (seen.has(key)) return;
      seen.add(key);
      items.push(item);
    };

    for (const pr of openPRs) {
      push({
        id: prNoteKey(pr),
        group: "prs",
        title: `#${pr.number} ${pr.title}`,
        sourceBadge: "PR",
        sourceBadgeVariant: "success",
        url: pr.html_url,
      });
    }

    for (const r of reviewRequests) {
      push({
        id: prNoteKey(r),
        group: "reviews",
        title: `#${r.number} ${r.title}`,
        sourceBadge: "Review",
        sourceBadgeVariant: "warning",
        url: r.html_url,
      });
    }

    for (const issue of assignedJiraIssues) {
      push({
        id: issue.key,
        group: "jira",
        title: `${issue.key} ${issue.summary || ""}`.trim(),
        sourceBadge: "JIRA",
        sourceBadgeVariant: "info",
        url: jiraBrowseUrl(jiraBaseUrl, issue.key) ?? "",
      });
    }

    for (const m of githubMentions) {
      push({
        id: String(m.id),
        group: "mentions",
        title: m.context_title || m.body.slice(0, 80),
        sourceBadge: "Mention",
        sourceBadgeVariant: "purple",
        url: m.html_url,
      });
    }
    for (const c of jiraComments) {
      push({
        id: c.id,
        group: "mentions",
        title: `${c.issueKey} ${c.issueSummary}`,
        sourceBadge: "Mention",
        sourceBadgeVariant: "purple",
        url: jiraBrowseUrl(jiraBaseUrl, c.issueKey) ?? "",
      });
    }

    for (const n of unresolvedNotes) {
      if (n.type === "free_text") continue;
      const badge = noteBadge(n);
      push({
        id: String(n.id),
        group: "notes",
        title: getNoteDisplayTitle(n),
        sourceBadge: badge.label,
        sourceBadgeVariant: badge.variant,
        url: getReferenceUrl(n, jiraBaseUrl) || "",
      });
    }

    return items;
  }, [
    openPRs,
    reviewRequests,
    assignedJiraIssues,
    githubMentions,
    jiraComments,
    unresolvedNotes,
    jiraBaseUrl,
  ]);

  const pomodoro = usePomodoro({ focusableItems });

  const [showNoteEditor, setShowNoteEditor] = useState(false);
  // Mount the (lazy) editor on first open and keep it mounted so closing still animates.
  const [noteEditorMounted, setNoteEditorMounted] = useState(false);
  if (showNoteEditor && !noteEditorMounted) setNoteEditorMounted(true);
  const [openNote, setOpenNote] = useState<import("./types").Note | null>(null);

  // ⌘⇧N opens a blank editor, but never clobbers one that's already open.
  const showNoteEditorRef = useRef(showNoteEditor);
  showNoteEditorRef.current = showNoteEditor;
  const handleNewNote = useCallback(() => {
    if (showNoteEditorRef.current) return;
    setOpenNote(null);
    setShowNoteEditor(true);
  }, []);
  useKeyboardShortcuts(setActiveTab, handleNewNote);

  return (
    <AppProviders
      notesApi={notesApi}
      jiraBaseUrl={jiraBaseUrl}
      githubUsername={githubUsername}
      openPRs={openPRs}
      onMerged={refreshOpenPRs}
      onApproved={refreshReviews}
      onReviewRequested={refreshAfterReviewRequest}
    >
      {/* Thin top bar with app name and refresh */}
      <Navbar className="top-bar" variant="dark">
        {/* On a phone, the same 8px side margin as the page below, so its edges line up. */}
        <Container
          fluid
          className={phone ? "px-2" : "px-3"}
          style={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", alignItems: "center" }}
        >
          <div>
            {phone && (
              <button
                type="button"
                className="top-bar-icon-btn"
                onClick={() => setPhoneMenuOpen(true)}
                aria-label="Menu"
                aria-expanded={phoneMenuOpen}
              >
                <IconMenu2 size={18} />
              </button>
            )}
          </div>
          <Navbar.Brand
            className="d-flex align-items-center gap-2 mx-auto mb-0"
            style={{ fontSize: "0.8125rem", fontWeight: 600 }}
          >
            <IconCode size={16} />
            Dev Home
          </Navbar.Brand>
          <div className="d-flex align-items-center gap-2 justify-content-end">
            {pomodoro.phase !== "idle" && !phone && (
              <PomodoroBadge
                phase={pomodoro.phase}
                remainingMs={pomodoro.remainingMs}
                taskTitle={pomodoro.selectedTaskSnapshot?.title ?? null}
                onClick={() => setActiveTab("pomodoro")}
              />
            )}
            {pageRefresh ? (
              <button
                type="button"
                className="top-bar-icon-btn"
                onClick={handlePageRefresh}
                disabled={pageRefreshing}
                title={pageRefresh.label}
                aria-label={pageRefresh.label}
              >
                <IconRefresh
                  size={16}
                  className={
                    pageRefreshing ? "sidebar-refresh-icon spinning" : "sidebar-refresh-icon"
                  }
                />
              </button>
            ) : (
              loading && <Spinner animation="border" size="sm" variant="secondary" />
            )}
            {/* Quick actions -- kept rightmost so the transient badge/spinner don't shift them */}
            {!phone && (
              <button
                type="button"
                className="top-bar-icon-btn"
                onClick={handleNewNote}
                title={`New note (${isMac ? "⌘⇧" : "Ctrl+Shift+"}N)`}
                aria-label="New note"
              >
                <IconFilePlus size={16} />
              </button>
            )}
            <button
              type="button"
              className="top-bar-icon-btn"
              onClick={toggleTheme}
              title={resolvedTheme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
              aria-label={resolvedTheme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            >
              {resolvedTheme === "dark" ? <IconSun size={16} /> : <IconMoon size={16} />}
            </button>
            <button
              type="button"
              className={`top-bar-icon-btn${effectiveTab === "settings" ? " active" : ""}`}
              onClick={() => setActiveTab("settings")}
              title={getShortcutTitle("settings", "Settings")}
              aria-label="Settings"
            >
              <IconSettings size={16} />
            </button>
            {!phone && (
              <a
                className="top-bar-icon-btn"
                href="https://github.com/siddiqus/dev-home"
                target="_blank"
                rel="noopener noreferrer"
                title="Dev Home on GitHub"
                aria-label="Dev Home on GitHub"
              >
                <IconBrandGithub size={16} />
              </a>
            )}
          </div>
        </Container>
      </Navbar>

      <ErrorBoundary>
        <div className={`app-body${phone ? " app-body--phone" : ""}`}>
          {/* Sidebar navigation */}
          {!phone && (
            <nav className="sidebar">
              {(() => {
                // Runtime per-tab metadata (icons + live counts) keyed by tab key.
                const tabMeta: Record<string, { icon: Icon }> = {
                  summary: { icon: IconLayoutDashboard },
                  workday: { icon: IconSun },
                  board: { icon: IconColumns3 },
                  notes: { icon: IconNotes },
                  jira: { icon: IconSubtask },
                  "jira-search": { icon: IconSearch },
                  "jira-mentions": { icon: IconAt },
                  prs: { icon: IconGitPullRequest },
                  reviews: { icon: IconEye },
                  "github-mentions": { icon: IconAt },
                  "org-prs": { icon: IconBuilding },
                  teams: { icon: IconUsersGroup },
                  "team-dashboard": { icon: IconChartBar },
                  pomodoro: { icon: IconClock },
                };

                // Recent team dashboards, below Manage Teams in the Teams group.
                const showTeamLinks =
                  isTabVisible("team-dashboard", { hiddenTabs, githubOrg }) &&
                  recentTeams.some((r) => teamNames.some((t) => t.id === r.id));

                return NAV_GROUPS.map((group) => {
                  const visibleTabs = group.tabs.filter((t) =>
                    isTabVisible(t.key, { hiddenTabs, githubOrg }),
                  );
                  const teamLinks = group.key === "teams" && showTeamLinks;
                  if (visibleTabs.length === 0 && !teamLinks) return null;

                  return (
                    <div className="sidebar-group" key={group.key}>
                      {group.label && (
                        <>
                          <div className="sidebar-group-divider" />
                          <div className="sidebar-group-label">{group.label}</div>
                        </>
                      )}
                      {visibleTabs.map((tab) => {
                        const meta = tabMeta[tab.key];
                        const Icon = meta.icon;
                        return (
                          <button
                            key={tab.key}
                            className={`sidebar-tab${effectiveTab === tab.key ? " active" : ""}`}
                            onClick={() => setActiveTab(tab.key)}
                            title={getShortcutTitle(tab.key, tab.label)}
                          >
                            <Icon size={18} />
                            <span className="sidebar-tab-label">{tab.label}</span>
                            {tab.key === "notes" && dueReminderCount > 0 && (
                              <span
                                title={`${dueReminderCount} reminder${dueReminderCount === 1 ? "" : "s"} due`}
                                style={{
                                  marginLeft: "auto",
                                  background: "var(--bs-danger, #dc3545)",
                                  color: "#fff",
                                  borderRadius: "10px",
                                  padding: "0 6px",
                                  fontSize: "0.6875rem",
                                  fontWeight: 600,
                                  lineHeight: "1.4",
                                }}
                              >
                                {dueReminderCount}
                              </span>
                            )}
                          </button>
                        );
                      })}
                      {teamLinks && (
                        <RecentTeamsNav
                          teams={teamNames}
                          recent={recentTeams}
                          activeTeamId={effectiveTab === "team-dashboard" ? shownTeamId : null}
                          onOpen={openTeamDashboard}
                        />
                      )}
                    </div>
                  );
                });
              })()}

              {/* Footer actions -- equally spaced icon-only buttons pinned to bottom */}
              <div className="sidebar-footer">
                <button
                  type="button"
                  className="sidebar-footer-btn"
                  onClick={handleRefresh}
                  disabled={loading}
                  title="Refresh"
                >
                  <IconRefresh
                    size={18}
                    className={
                      loading || notesLoading || kanbanLoading
                        ? "sidebar-refresh-icon spinning"
                        : "sidebar-refresh-icon"
                    }
                  />
                  <span className="sidebar-footer-label">Refresh</span>
                  {lastRefreshed != null && (
                    <span
                      className="sidebar-refresh-ago"
                      title={`Last refreshed at ${new Date(lastRefreshed).toLocaleTimeString()}`}
                    >
                      ({formatAgo(lastRefreshed, nowTs)})
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  className={`sidebar-footer-btn${effectiveTab === "settings" ? " active" : ""}`}
                  onClick={() => setActiveTab("settings")}
                  title="Settings"
                >
                  <IconSettings size={18} />
                  <span className="sidebar-footer-label">Settings</span>
                </button>
              </div>
            </nav>
          )}

          {phone && <PullIndicator pull={pull} phase={pullPhase} />}
          {phone && (
            <PhoneMenu
              show={phoneMenuOpen}
              onHide={() => setPhoneMenuOpen(false)}
              activeTab={effectiveTab}
              prSearchAvailable={isTabVisible("org-prs", { hiddenTabs, githubOrg })}
              onNavigate={setActiveTab}
            />
          )}

          {/* Main content panel */}
          <main className="main-content" ref={setMainEl}>
            {/* Error alert, with a retry for just the sources that failed */}
            <SourceErrorAlert failures={failedSources} onRetry={refresh} />

            {/* Show settings or dashboard. Per-view boundary isolates a view crash
                to the content area (sidebar stays usable) and resets on tab switch. */}
            <ErrorBoundary resetKey={effectiveTab}>
              <Suspense fallback={viewFallback}>
                {effectiveTab === "settings" ? (
                  <SettingsView
                    backendOnline={backendOnline}
                    configured={configured}
                    onBack={() => setActiveTab(prevTabRef.current)}
                    saveSettings={saveSettings}
                    theme={themePreference}
                    onSelectTheme={setThemePreference}
                  />
                ) : (
                  <div className="tab-content-area" key={effectiveTab}>
                    {effectiveTab === "summary" && (
                      <SummaryView
                        jiraIssues={assignedJiraIssues}
                        jiraComments={jiraComments}
                        githubMentions={githubMentions}
                        openPRs={openPRs}
                        reviewRequests={reviewRequests}
                        loading={loading}
                        jiraIssuesLoading={jiraIssuesLoading}
                        jiraCommentsLoading={jiraCommentsLoading}
                        githubMentionsLoading={githubMentionsLoading}
                        openPRsLoading={openPRsLoading}
                        reviewRequestsLoading={reviewRequestsLoading}
                        notesLoading={notesLoading}
                        jiraBaseUrl={jiraBaseUrl}
                        onNavigate={setActiveTab}
                        notes={unresolvedNotes}
                        onResolveNote={resolveNote}
                        onAddNote={() => setShowNoteEditor(true)}
                        onOpenNote={(note) => {
                          setOpenNote(note);
                          setShowNoteEditor(true);
                        }}
                        doneItemIds={doneItemIds}
                      />
                    )}
                    {effectiveTab === "workday" && (
                      <WorkdayView
                        configured={configured}
                        phone={phone}
                        openPRs={openPRs}
                        reviewRequests={reviewRequests}
                        reviewingPRs={reviewingPRs}
                        assignedIssues={assignedJiraIssues}
                        allIssues={jiraIssues}
                        githubMentions={githubMentions}
                        jiraMentions={jiraComments}
                        loading={openPRsLoading || reviewRequestsLoading || jiraIssuesLoading}
                        mentionsLoading={githubMentionsLoading || jiraCommentsLoading}
                        sourcesLoaded={
                          loadedSources.has("openPRs") &&
                          loadedSources.has("reviewRequests") &&
                          loadedSources.has("jiraIssues")
                        }
                        sourcesSaved={
                          hasData("openPRs") && hasData("reviewRequests") && hasData("jiraIssues")
                        }
                        sourceError={error}
                        assignedLoaded={hasData("jiraIssues")}
                        jiraBaseUrl={jiraBaseUrl}
                        githubUsername={githubUsername}
                        weekendDays={weekendDays}
                        refreshKey={refreshKey}
                        pollKey={pollKey}
                        onRefresh={() => refresh(PAGE_REFRESH.workday.sources)}
                        onPRRefreshed={patchPR}
                        updatedAt={workdayUpdatedAt}
                        notes={notes}
                        notesLoaded={notesLoaded}
                        addNote={addNote}
                        editNote={editNote}
                        resolveNote={resolveNote}
                        onOpenNote={(note) => {
                          setOpenNote(note);
                          setShowNoteEditor(true);
                        }}
                      />
                    )}
                    {effectiveTab === "board" && (
                      <KanbanBoard
                        columnTiles={columnTiles}
                        loading={kanbanLoading}
                        jiraBaseUrl={jiraBaseUrl}
                        onMoveItem={kanbanMoveItem}
                      />
                    )}
                    {effectiveTab === "jira" && (
                      <JiraTasks
                        issues={assignedJiraIssues}
                        loading={jiraIssuesLoading}
                        baseUrl={jiraBaseUrl}
                      />
                    )}
                    {effectiveTab === "jira-search" && <JiraIssueSearch baseUrl={jiraBaseUrl} />}
                    {effectiveTab === "jira-mentions" && (
                      <JiraMentionsView
                        jiraComments={jiraComments}
                        loading={jiraCommentsLoading}
                        jiraBaseUrl={jiraBaseUrl}
                      />
                    )}
                    {effectiveTab === "github-mentions" && (
                      <GitHubMentionsView
                        githubMentions={githubMentions}
                        loading={githubMentionsLoading}
                      />
                    )}
                    {effectiveTab === "prs" && (
                      <PRsView
                        openPRs={openPRs}
                        loading={openPRsLoading}
                        jiraIssues={jiraIssues}
                        jiraBaseUrl={jiraBaseUrl}
                        configured={configured}
                        refreshKey={refreshKey}
                      />
                    )}
                    {effectiveTab === "reviews" && (
                      <ReviewsView
                        reviewRequests={reviewRequests}
                        reviewingPRs={reviewingPRs}
                        loading={reviewRequestsLoading}
                        jiraIssues={jiraIssues}
                        jiraBaseUrl={jiraBaseUrl}
                      />
                    )}
                    {effectiveTab === "org-prs" &&
                      (phone ? (
                        <PhonePRSearch
                          configured={configured}
                          jiraBaseUrl={jiraBaseUrl}
                          refreshKey={refreshKey}
                          onLoadingChange={setPrSearchLoading}
                        />
                      ) : (
                        <OrgPRsView
                          configured={configured}
                          jiraBaseUrl={jiraBaseUrl}
                          jiraIssues={jiraIssues}
                          refreshKey={refreshKey}
                        />
                      ))}
                    {effectiveTab === "teams" && (
                      <TeamsView
                        configured={configured}
                        onOpenDashboard={openTeamDashboard}
                        onTeamsChange={refreshTeamNames}
                      />
                    )}
                    {effectiveTab === "team-dashboard" && (
                      <TeamDashboardView
                        configured={configured}
                        jiraBaseUrl={jiraBaseUrl}
                        openRequest={teamOpenRequest}
                        onOpenHandled={clearTeamOpenRequest}
                        onTeamShown={handleTeamShown}
                        jiraIssues={jiraIssues}
                      />
                    )}
                    {effectiveTab === "notes" && (
                      <PersonalNotes
                        notes={notes}
                        loading={notesLoading}
                        onResolve={resolveNote}
                        onDelete={removeNote}
                        onPin={pinNote}
                        onUnpin={unpinNote}
                        onOpenNote={(note) => {
                          setOpenNote(note);
                          setShowNoteEditor(true);
                        }}
                        onAdd={() => setShowNoteEditor(true)}
                        jiraBaseUrl={jiraBaseUrl}
                      />
                    )}
                    {effectiveTab === "pomodoro" && (
                      <PomodoroView focusableItems={focusableItems} {...pomodoro} />
                    )}
                  </div>
                )}
              </Suspense>
            </ErrorBoundary>
          </main>
        </div>
      </ErrorBoundary>

      {noteEditorMounted && (
        <Suspense fallback={null}>
          <NoteEditorModal
            show={showNoteEditor}
            onHide={() => {
              setShowNoteEditor(false);
              setOpenNote(null);
            }}
            onSave={addNote}
            note={openNote}
            onEdit={editNote}
            jiraBaseUrl={jiraBaseUrl}
          />
        </Suspense>
      )}

      <ConnectionBanner />

      {/* Service worker is registered in production builds only. */}
      {import.meta.env.PROD && <UpdateToast />}

      <Toast message={exitToast.message} visible={exitToast.visible} tone={exitToast.tone} />

      {/* Renders only in builds with Clarity, until the user answers. */}
      <AnalyticsConsent />
    </AppProviders>
  );
}
