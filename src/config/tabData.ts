/**
 * Single source of truth for the tab → data-dependency mapping.
 *
 * Each sidebar tab needs a specific set of data sources. This file declares that
 * mapping so the app can lazily load only what the active tab requires, instead
 * of fetching everything up front. Views that self-fetch (e.g. jira-search,
 * org-prs, teams, team-dashboard) declare no sources here.
 *
 * Keys must match the `key` values used in navTabs.ts / App.tsx sidebar metadata.
 */

export type DataSource =
  | "openPRs"
  | "reviewRequests"
  | "jiraIssues"
  | "jiraComments"
  | "githubMentions"
  | "notes"
  | "kanban";

/** Sources fetched remotely from GitHub/Jira. The rest are local. */
export const remoteSources: DataSource[] = [
  "openPRs",
  "reviewRequests",
  "jiraIssues",
  "jiraComments",
  "githubMentions",
];

/** Whether a data source is fetched from a remote service (GitHub/Jira). */
export function isRemoteSource(s: DataSource): boolean {
  return remoteSources.includes(s);
}

const TAB_SOURCES: Record<string, DataSource[]> = {
  // Plus its own lazy extras (useWorkdayExtras), refetched on refreshKey and polling, never on opening. Mentions feed Focus mode.
  workday: ["openPRs", "reviewRequests", "jiraIssues", "jiraComments", "githubMentions", "notes"],
  board: ["openPRs", "reviewRequests", "notes", "kanban"],
  prs: ["openPRs", "jiraIssues"],
  reviews: ["reviewRequests", "jiraIssues"],
  // githubMentions drops review-request dupes, so it needs reviewRequests too.
  "github-mentions": ["githubMentions", "reviewRequests"],
  jira: ["jiraIssues"],
  "jira-mentions": ["jiraComments"],
  notes: ["notes"],
  // Uses whatever is already loaded.
  pomodoro: [],
  // These views self-fetch.
  "jira-search": [],
  "org-prs": [],
  teams: [],
  "team-dashboard": [],
};

/**
 * Tabs with a top-bar refresh button, mapped to the source(s) the page owns.
 * Unlike TAB_SOURCES, this omits enrichment-only deps (e.g. jiraIssues on My
 * PRs) so a page refresh stays scoped. Aggregate tabs (board) use
 * the sidebar Refresh; self-fetching tabs (org-prs, teams, jira-search) have
 * their own in-page refresh controls.
 */
export const PAGE_REFRESH: Record<string, { sources: DataSource[]; label: string }> = {
  workday: {
    sources: ["openPRs", "reviewRequests", "jiraIssues", "jiraComments", "githubMentions"],
    label: "Refresh workday",
  },
  prs: { sources: ["openPRs"], label: "Refresh my PRs" },
  reviews: { sources: ["reviewRequests"], label: "Refresh reviews" },
  "github-mentions": { sources: ["githubMentions"], label: "Refresh comments" },
  jira: { sources: ["jiraIssues"], label: "Refresh my issues" },
  "jira-mentions": { sources: ["jiraComments"], label: "Refresh mentions" },
  notes: { sources: ["notes"], label: "Refresh notes" },
};

/** Returns the data sources a tab needs. Unknown tab keys return an empty array. */
export function sourcesFor(tabKey: string): DataSource[] {
  return TAB_SOURCES[tabKey] ?? [];
}
