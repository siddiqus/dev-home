import type { PRComments, PRThreadStatus, ReviewedPR, ReviewState } from "../../types";
import { requireSettings } from "../http/credentials";
import { ApiError, toApiError } from "../http/errors";
import { githubGraphql, githubRest } from "../http/github";
import { hasAttachmentUrls, signAttachmentUrls } from "./attachments";
import {
  deriveViewerReview,
  extractOwnPRComments,
  hoursAgo,
  isBot,
  mapGraphQLPr,
  monthsAgo,
} from "./mapping";
import {
  MAX_MENTION_THREADS,
  fetchAllNotifications,
  fetchCommentsInBatches,
  filterOpenNotifications,
  hydrateMentionsCache,
  pruneMentionsCache,
  saveMentionsCache,
} from "./notifications";
import { mapPrComments, threadStatus } from "./prComments";
import {
  ORG_MEMBERS_QUERY,
  COMMENT_HTML_QUERY,
  OWN_PR_COMMENTS_QUERY,
  PR_BODY_QUERY,
  PR_COMMENTS_QUERY,
  PR_REFRESH_QUERY,
  RESOLVE_THREAD_MUTATION,
  REVIEWED_SINCE_QUERY,
  REVIEW_SEARCH_QUERY,
  SEARCH_MERGED_PRS_QUERY,
  SEARCH_MY_PRS_QUERY,
  SEARCH_ORG_PRS_QUERY,
  SINGLE_PR_QUERY,
  UNRESOLVE_THREAD_MUTATION,
} from "./queries";
import { getRequiredContexts, mapOpenPrsWithChecks } from "./requiredContexts";

export { clearRequiredContextsCache } from "./requiredContexts";
export { resetMentionsCache } from "./notifications";
export { enqueuePr, getMergeOptions, mergePr } from "./merge";
export { approvePr } from "./approve";
export { getOrgTeams, requestReviewers } from "./reviewers";
export type { MergeMethod, MergeOptions } from "./merge";

/**
 * PRs per page for the searches that carry full PR detail (own open PRs, their
 * comments, and the review plate). Each node drags in checks, reviews, threads
 * and comments, and a bigger page runs past GitHub's ~10s gateway timeout
 * (502/504). The browser never sees that status — the gateway's error response
 * carries no CORS headers, so fetch rejects with a bare "Failed to fetch" — so
 * the only symptom is an unexplained failure once you have enough open PRs.
 * Keep every full-detail search on this one number.
 */
export const PR_SEARCH_PAGE_SIZE = 10;

/** Search query for the configured user's open PRs (shared by getPrs and mentions). */
function myOpenPrsQuery(username: string): string {
  return `author:${username} type:pr state:open updated:>=${monthsAgo()}`;
}

/** Every page of a PR search, `first` at a time. */
async function searchAllPages(
  query: string,
  search: string,
  first: number,
  signal?: AbortSignal,
): Promise<any[]> {
  const nodes: any[] = [];
  let after: string | null = null;
  do {
    const result: {
      search: { nodes: any[]; pageInfo?: { hasNextPage: boolean; endCursor: string | null } };
    } = await githubGraphql(query, { query: search, first, after }, { signal });
    nodes.push(...(result.search?.nodes || []));
    after = result.search?.pageInfo?.hasNextPage ? result.search.pageInfo.endCursor : null;
  } while (after);
  return nodes;
}

/** Every page of the user's open PRs, PR_SEARCH_PAGE_SIZE at a time. */
function searchMyOpenPrs(query: string, signal?: AbortSignal): Promise<any[]> {
  return searchAllPages(
    query,
    myOpenPrsQuery(requireSettings().githubUsername),
    PR_SEARCH_PAGE_SIZE,
    signal,
  );
}

/**
 * Formerly GET /api/github/prs.
 * Fetch open pull requests authored by the configured user, with review/approval
 * status. Comments on these PRs are fetched by getGithubMentions instead.
 */
export async function getPrs(signal?: AbortSignal): Promise<{ prs: any[] }> {
  const config = requireSettings();

  const nodes = await searchMyOpenPrs(SEARCH_MY_PRS_QUERY, signal);
  const prs = (await mapOpenPrsWithChecks(nodes, config.githubUsername)).filter(
    (pr: any) => pr.state === "open",
  );
  return { prs };
}

/** Key a PR search node by repo + number, for cross-search set membership. */
function prNodeKey(n: any): string {
  return `${n.repository?.nameWithOwner || ""}#${n.number}`;
}

/**
 * Formerly GET /api/github/reviews.
 * Fetch open PRs on the configured user's review plate, as two lists:
 *  - `reviews`: PRs where the user's review is currently requested. Each carries
 *    `viewer_engaged` (the user has already reviewed or commented), so the
 *    Reviews tab can show only untouched requests while Summary/Focus/Board keep
 *    every pending request, re-requests included.
 *  - `reviewing`: open PRs (not authored by the user) that the user has reviewed
 *    or commented on — i.e. reviews in progress. GitHub drops you from
 *    `review-requested:` once you submit a review, so this needs its own search.
 * PRs in both lists carry the viewer's latest review (`viewer_review_state`,
 * `viewer_reviewed_at`, `new_commits_since_review`; see deriveViewerReview).
 */
export async function getReviews(
  signal?: AbortSignal,
): Promise<{ reviews: any[]; reviewing: any[] }> {
  const config = requireSettings();
  const user = config.githubUsername;
  const base = `type:pr state:open updated:>=${monthsAgo()}`;

  // Three requests in parallel, not one aliased query: GitHub resolves aliased
  // searches sequentially, so the single request cost the sum of all three.
  const search = async (query: string) =>
    (await searchAllPages(REVIEW_SEARCH_QUERY, query, PR_SEARCH_PAGE_SIZE, signal)).filter(
      (n: any) => n && n.number,
    );
  const [requested, reviewedBy, commented] = await Promise.all([
    search(`review-requested:${user} ${base}`),
    search(`reviewed-by:${user} -author:${user} ${base}`),
    search(`commenter:${user} -author:${user} ${base}`),
  ]);

  const engagedNodes = new Map<string, any>();
  for (const n of [...reviewedBy, ...commented]) {
    if (!engagedNodes.has(prNodeKey(n))) engagedNodes.set(prNodeKey(n), n);
  }

  // Not passed as mapOpenPrsWithChecks' viewer: that drives `your_turn`, which
  // is only meaningful for the viewer's own PRs.
  const withViewerReview = async (nodes: any[]) =>
    (await mapOpenPrsWithChecks(nodes)).map((pr: any, i: number) => ({
      ...pr,
      ...deriveViewerReview(nodes[i], user),
    }));
  const [reviews, reviewing] = await Promise.all([
    withViewerReview(requested),
    withViewerReview([...engagedNodes.values()]),
  ]);

  return {
    reviews: reviews
      .filter((pr: any) => pr.state === "open")
      .map((pr: any) => ({
        ...pr,
        viewer_engaged: engagedNodes.has(`${pr.repo_full_name}#${pr.number}`),
      })),
    reviewing: reviewing.filter((pr: any) => pr.state === "open"),
  };
}

/** Trimmed, non-empty entries of an optional string list. */
function cleanList(list: string[] | undefined): string[] {
  return (Array.isArray(list) ? list : []).map((s) => s.trim()).filter(Boolean);
}

/**
 * Repo scope for a search: `repo:` per selected repo, else the whole org.
 * GitHub search ORs repeated qualifiers of the same kind, so one query covers
 * every selected repo (and, with `author:` qualifiers, every selected author).
 */
function scopeQualifiers(org: string, repos: string[]): string {
  return repos.length > 0 ? repos.map((r) => `repo:${r}`).join(" ") : `org:${org}`;
}

function authorQualifiers(authors: string[]): string {
  return authors.map((a) => ` author:${a}`).join("");
}

/** Free text typed into PR search, passed to GitHub as is (words and qualifiers like `label:`). */
function textTerms(text: string | undefined): string {
  const t = text?.trim();
  return t ? ` ${t}` : "";
}

/**
 * Search query for open org PRs by any of `authors` in any of `repos`, matching
 * `text`; drafts only when there is text.
 */
export function buildOrgPrsQuery(args: {
  org: string;
  authors: string[];
  repos: string[];
  text?: string;
}): string {
  const text = textTerms(args.text);
  return (
    `${scopeQualifiers(args.org, cleanList(args.repos))} type:pr state:open${text ? "" : " draft:false"} sort:updated-desc` +
    authorQualifiers(cleanList(args.authors)) +
    text
  );
}

/**
 * Formerly GET /api/github/org-prs (and org-prs-multi-repo).
 * Fetch open PRs for the configured org (drafts only with `text`), sorted by most recent.
 * Supports cursor-based pagination via `cursor` and optional `authors` and `repos`
 * filters (a PR matches if it's by any selected author in any selected repo),
 * narrowed by free `text`.
 */
export async function getOrgPrs(
  args: { cursor?: string; authors?: string[]; repos?: string[]; text?: string } = {},
): Promise<{ prs: any[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } }> {
  const config = requireSettings();
  const org = config.githubOrg;

  if (!org) {
    return { prs: [], pageInfo: { hasNextPage: false, endCursor: null } };
  }

  const authors = cleanList(args.authors);
  const repos = cleanList(args.repos);
  const cursor = typeof args.cursor === "string" ? args.cursor : undefined;
  const q = buildOrgPrsQuery({ org, authors, repos, text: args.text });
  // Pages of 10 for single-filter browsing; a multi-filter query replaces a
  // fan-out of calls and isn't paginated, so it takes the GraphQL max of 100.
  const first = authors.length > 1 || repos.length > 1 ? 100 : 10;

  const result = await githubGraphql<{
    search: { nodes: any[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
  }>(SEARCH_ORG_PRS_QUERY, {
    query: q,
    first,
    after: cursor || null,
  });

  const nodes = result.search.nodes || [];
  const drafts = !!args.text?.trim();
  const prs = (await mapOpenPrsWithChecks(nodes)).filter(
    (pr: any) => pr.state === "open" && (drafts || !pr.draft),
  );

  return { prs, pageInfo: result.search.pageInfo };
}

/**
 * Formerly GET /api/github/org-members.
 * Fetch members of the configured org, with their profile names (null when a
 * member hasn't set one), so pickers can search by login or name.
 */
export async function getOrgMembers(): Promise<{
  members: { login: string; name: string | null; avatar_url: string }[];
}> {
  const org = requireSettings().githubOrg;
  if (!org) return { members: [] };

  const members: { login: string; name: string | null; avatar_url: string }[] = [];
  let after: string | null = null;
  do {
    const result: {
      organization: {
        membersWithRole: {
          nodes: { login: string; name: string | null; avatarUrl: string }[];
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
        };
      };
    } = await githubGraphql(ORG_MEMBERS_QUERY, { org, after });
    const { nodes, pageInfo } = result.organization.membersWithRole;
    for (const m of nodes) {
      members.push({ login: m.login, name: m.name?.trim() || null, avatar_url: m.avatarUrl });
    }
    after = pageInfo.hasNextPage ? pageInfo.endCursor : null;
  } while (after);

  members.sort((a, b) => a.login.localeCompare(b.login));
  return { members };
}

/**
 * Formerly GET /api/github/org-repos.
 * Fetch the 40 most recently pushed repositories in the configured org.
 */
export async function getOrgRepos(): Promise<{ repos: { full_name: string; name: string }[] }> {
  const config = requireSettings();
  const org = config.githubOrg;

  if (!org) {
    return { repos: [] };
  }

  const github = githubRest();
  const { data } = await github.get(`/orgs/${org}/repos`, {
    params: { per_page: 40, page: 1, sort: "pushed", direction: "desc" },
  });

  const repos = data.map((r: any) => ({ full_name: r.full_name, name: r.name }));
  return { repos };
}

/**
 * Formerly GET /api/github/mentions.
 * Fetch GitHub mentions from the notifications API (participating, all, 2-month window).
 * Only the newest MAX_MENTION_THREADS threads are processed (closed ones are then
 * dropped); the notification list, subject states and per-thread comments are
 * cached between calls (see ./notifications).
 * Comments by others on the user's own open PRs are merged in from a parallel
 * GraphQL search (OWN_PR_COMMENTS_QUERY).
 */
export async function getGithubMentions(signal?: AbortSignal): Promise<{ mentions: any[] }> {
  const config = requireSettings();
  const github = githubRest();
  const since = `${monthsAgo(2)}T00:00:00Z`;

  const ownPrComments = searchMyOpenPrs(OWN_PR_COMMENTS_QUERY, signal).then((nodes) =>
    extractOwnPRComments(nodes, config.githubUsername),
  );
  // Awaited below; this only stops an unhandled rejection if notifications fail first.
  ownPrComments.catch(() => {});

  hydrateMentionsCache();
  const allNotifications = await fetchAllNotifications(
    github,
    since,
    signal,
    config.mentionsDirectOnly,
  );
  // Cap before the open-state check so at most MAX_MENTION_THREADS subjects are looked up.
  const newest = [...allNotifications]
    .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime())
    .slice(0, MAX_MENTION_THREADS);
  pruneMentionsCache(newest.map((n) => String(n.id)));
  const notifications = await filterOpenNotifications(newest, signal);
  const threadMentions = await fetchCommentsInBatches(notifications, github);
  // Saved before the own-PR search settles, so its failure can't lose the threads' work.
  saveMentionsCache();
  const mentions = [...threadMentions, ...(await ownPrComments)];

  // Filter out bot mentions and deduplicate by id
  const seen = new Set<number | string>();
  const deduplicated = mentions.filter((m) => {
    if (!m.user?.login) return false;
    if (isBot(m.user.login)) return false;
    if (seen.has(m.id)) return false;
    seen.add(m.id);
    return true;
  });

  // Sort by updated_at DESC
  deduplicated.sort((a, b) => {
    return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
  });

  return { mentions: deduplicated };
}

/**
 * Search query for recently merged PRs, or null when org scope has no org.
 * scope "user" — the user's own merged PRs.
 * scope "org" — merged PRs in the selected repos (or the whole org), optionally
 * limited to any of the selected authors and matching free `text`.
 * A null `since` searches every merged PR.
 */
export function buildMergedPrsQuery(args: {
  scope: "user" | "org";
  username: string;
  org: string;
  authors: string[];
  repos: string[];
  since: string | null;
  text?: string;
}): string | null {
  const base = `type:pr is:merged${args.since ? ` merged:>=${args.since}` : ""}`;
  const sort = " sort:updated-desc";
  if (args.scope !== "org") return `author:${args.username} ${base}${sort}`;
  if (!args.org) return null;
  return (
    `${base} ${scopeQualifiers(args.org, cleanList(args.repos))}` +
    authorQualifiers(cleanList(args.authors)) +
    textTerms(args.text) +
    sort
  );
}

/**
 * Formerly GET /api/github/merged-prs.
 * Fetch recently merged PRs (last 3 days) in a single search.
 * scope "user" (default) — user's own merged PRs
 * scope "org" — org-wide merged PRs
 * Optional: authors (logins), repos (owner/repo) — any of each; `first` caps
 * the result count (GitHub allows up to 100). Free `text` (org scope) searches
 * every merged PR, not just the last 3 days, so an old one can be found.
 */
export async function getMergedPrs(
  args: {
    scope?: "user" | "org";
    authors?: string[];
    repos?: string[];
    since?: Date;
    first?: number;
    text?: string;
  } = {},
): Promise<{ prs: any[] }> {
  const config = requireSettings();
  const scope = args.scope === "org" ? "org" : "user";
  const authors = cleanList(args.authors);
  const repos = cleanList(args.repos);
  const text = args.text?.trim();

  const q = buildMergedPrsQuery({
    scope,
    username: config.githubUsername,
    org: config.githubOrg,
    authors,
    repos,
    // default: last 3 days
    since: text ? null : args.since ? args.since.toISOString() : hoursAgo(24 * 3),
    text,
  });
  if (q === null) {
    return { prs: [] };
  }

  const result = await githubGraphql<{ search: { nodes: any[] } }>(SEARCH_MERGED_PRS_QUERY, {
    query: q,
    first: args.first ?? (text || authors.length > 1 || repos.length > 1 ? 50 : 20),
  });

  const prs = (result.search.nodes || []).map((n: any) => mapGraphQLPr(n));
  return { prs };
}

/** Upper bound on reviewed PRs considered for Workday "Done since". */
const MAX_REVIEWED = 50;
const REVIEW_STATES: ReadonlySet<string> = new Set(["APPROVED", "CHANGES_REQUESTED", "COMMENTED"]);

/**
 * Others' PRs the viewer reviewed since `since`, with the viewer's latest
 * submitted review in that window. Pending and dismissed reviews are skipped.
 */
export async function getReviewedSince(since: Date): Promise<{ reviews: ReviewedPR[] }> {
  const { githubUsername: user } = requireSettings();
  const query = `reviewed-by:${user} -author:${user} type:pr updated:>=${since.toISOString().slice(0, 10)}`;
  const result = await githubGraphql<{ search: { nodes: any[] } }>(REVIEWED_SINCE_QUERY, {
    query,
    first: MAX_REVIEWED,
  });
  const sinceMs = since.getTime();
  const me = user.toLowerCase();
  const reviews: ReviewedPR[] = [];
  for (const node of result.search.nodes || []) {
    let latest: { at: number; state: ReviewState; submittedAt: string } | null = null;
    for (const r of node.reviews?.nodes || []) {
      if ((r.author?.login || "").toLowerCase() !== me || !REVIEW_STATES.has(r.state)) continue;
      const at = new Date(r.submittedAt).getTime();
      if (Number.isNaN(at) || at < sinceMs) continue;
      if (!latest || at > latest.at) latest = { at, state: r.state, submittedAt: r.submittedAt };
    }
    if (latest) {
      reviews.push({
        pr: mapGraphQLPr(node),
        state: latest.state,
        submittedAt: latest.submittedAt,
      });
    }
  }
  return { reviews };
}

/**
 * One PR node by repo and number. A missing PR is a 404; other GraphQL errors
 * (no HTTP status) are a 500, as on the old server.
 */
async function getPrNode(
  query: string,
  args: { owner: string; repo: string; number: number },
): Promise<any> {
  const { owner, repo } = args;
  const number = parseInt(String(args.number), 10);

  if (!owner || !repo || isNaN(number)) {
    throw new ApiError(400, "owner, repo, and number are required");
  }

  try {
    const result = await githubGraphql<{ repository: { pullRequest: any } }>(query, {
      owner,
      repo,
      number,
    });
    const node = result.repository?.pullRequest;
    if (!node) {
      throw new ApiError(404, "Pull request not found");
    }
    return node;
  } catch (err: any) {
    if (err instanceof ApiError) throw err;
    // GitHub reports a missing repo/PR as a GraphQL NOT_FOUND error, not a null node.
    if (err?.graphqlErrors?.some((e: any) => e?.type === "NOT_FOUND")) {
      throw new ApiError(404, "Pull request not found");
    }
    throw new ApiError(500, toApiError(err).message || "Failed to fetch pull request");
  }
}

/**
 * Formerly GET /api/github/pr/:owner/:repo/:number.
 * Fetch a single PR with its body and checks, shaped like the list endpoints.
 * Used by views (e.g. the team dashboard) that only hold a PR reference and need
 * the full record to populate the description modal on demand.
 */
export async function getPrDetail(args: {
  owner: string;
  repo: string;
  number: number;
}): Promise<{ pr: any }> {
  const node = await getPrNode(SINGLE_PR_QUERY, args);
  const required = await getRequiredContexts(args.owner, args.repo, node.baseRefName || "");
  return { pr: mapGraphQLPr(node, undefined, required) };
}

/**
 * Refetch one open-list PR, shaped like the list it came from: my own PRs as
 * getPrs maps them (with your_turn), anyone else's as getReviews does (with my
 * latest review). `viewer_engaged` is whether I've reviewed or commented.
 */
export async function getPrRefresh(args: {
  owner: string;
  repo: string;
  number: number;
}): Promise<{ pr: any }> {
  const user = requireSettings().githubUsername;
  const node = await getPrNode(PR_REFRESH_QUERY, args);
  const required = await getRequiredContexts(args.owner, args.repo, node.baseRefName || "");
  const mine = (node.author?.login || "").toLowerCase() === user.toLowerCase();
  if (mine) return { pr: mapGraphQLPr(node, user, required) };
  const pr = mapGraphQLPr(node, undefined, required);
  return {
    pr: {
      ...pr,
      ...deriveViewerReview(node, user),
      viewer_engaged: !!pr.participants?.some(
        (p: { login: string }) => p.login.toLowerCase() === user.toLowerCase(),
      ),
    },
  };
}

/** A PR's markdown description ("" when it has none or the PR isn't found). */
export async function getPrBody(args: {
  owner: string;
  repo: string;
  number: number;
}): Promise<string> {
  const result = await githubGraphql<{
    repository: { pullRequest: { body: string; bodyHTML: string } | null };
  }>(PR_BODY_QUERY, args);
  const pr = result.repository?.pullRequest;
  return signAttachmentUrls(pr?.body || "", pr?.bodyHTML || "");
}

/** A PR's review threads and conversation (empty when the PR isn't found). */
export async function getPrComments(args: {
  owner: string;
  repo: string;
  number: number;
}): Promise<PRComments> {
  const result = await githubGraphql<{ repository: { pullRequest: any } | null }>(
    PR_COMMENTS_QUERY,
    args,
  );
  const raw = result.repository?.pullRequest;
  if (raw) await addAttachmentHtml(raw);
  return mapPrComments(raw);
}

/**
 * Give the comments with pasted images their bodyHTML, which mapPrComments signs
 * them from. A follow-up call rather than part of PR_COMMENTS_QUERY: bodyHTML is
 * several times the markdown's size, and most comments have no images. Best
 * effort: if it fails, the comments still show, with those images broken.
 */
async function addAttachmentHtml(raw: any): Promise<void> {
  const nodes: any[] = [
    ...(raw.reviewThreads?.nodes || []).flatMap((t: any) => t.comments?.nodes || []),
    ...(raw.comments?.nodes || []),
    ...(raw.reviews?.nodes || []),
  ].filter((n) => n?.id && hasAttachmentUrls(n.body || ""));
  if (nodes.length === 0) return;
  const ids = nodes.map((n) => n.id);
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += 100) batches.push(ids.slice(i, i + 100));
  try {
    const results = await Promise.all(
      batches.map((batch) =>
        githubGraphql<{ nodes: ({ id: string; bodyHTML?: string } | null)[] }>(COMMENT_HTML_QUERY, {
          ids: batch,
        }),
      ),
    );
    const html = new Map<string, string>();
    for (const r of results) {
      for (const n of r.nodes || []) if (n?.bodyHTML) html.set(n.id, n.bodyHTML);
    }
    for (const n of nodes) n.bodyHTML = html.get(n.id);
  } catch {
    // Unsigned images just stay broken; the comments matter more.
  }
}

/**
 * Resolve or unresolve a review thread. Returns the thread's status after, as
 * GitHub reports it (an unresolved thread may come back outdated).
 */
export async function setReviewThreadResolved(args: {
  threadId: string;
  resolved: boolean;
}): Promise<PRThreadStatus> {
  const result = await githubGraphql<Record<string, { thread: unknown } | null>>(
    args.resolved ? RESOLVE_THREAD_MUTATION : UNRESOLVE_THREAD_MUTATION,
    { threadId: args.threadId },
  );
  const payload = result[args.resolved ? "resolveReviewThread" : "unresolveReviewThread"];
  if (!payload?.thread) throw new ApiError(404, "Review thread not found");
  return threadStatus(payload.thread);
}
