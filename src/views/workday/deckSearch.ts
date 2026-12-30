import type { GitHubPR } from "../../types";
import type { DeckData, DeckTicket } from "./deckTypes";
import { normalizeNoteRef } from "../../utils/prNotes";
import { repoRef } from "./prState";
import { TICKET_KEY_REGEX, ticketKeysIn } from "../../../shared/tickets";
import { hasTag, noteText } from "../../utils/noteTags";
import type { Note } from "../../types";

/** The shared ticket-key pattern (digits allowed in the project, e.g. AB2-12), unanchored. */
const KEY = TICKET_KEY_REGEX.source.replace(/\\b/g, "");
const BROWSE_RE = new RegExp(`/browse/${KEY}`, "i");
const SELECTED_ISSUE_RE = new RegExp(`[?&]selectedIssue=${KEY}`, "i");
const BARE_KEY_RE = new RegExp(`^${KEY}$`, "i");
/** A searched key named in a PR's title (`AC-65 AC-88: …`): below the key's own tab, above any fuzzy match. */
const TITLE_NAMES_KEY = 1_000_000;

export type LinkTarget =
  | { kind: "pr"; repo: string; number: number; url: string }
  | { kind: "ticket"; key: string };

export interface SearchResult {
  ticketId: string | null;
  pr: GitHubPR | null;
  ticketKey: string | null;
  label: string;
  sub: string;
  closed: boolean;
  score: number;
  external?: LinkTarget;
}

/**
 * Parse a link from a query string. Returns a LinkTarget if the query is a
 * GitHub PR URL (via normalizeNoteRef), a Jira URL, or a bare Jira key.
 */
export function parseLink(query: string): LinkTarget | null {
  const trimmed = query.trim();
  if (!trimmed) return null;

  // GitHub PR URL - try an extended pattern that handles sub-paths like /files, /commits
  // Pattern: https://github.com/owner/repo/pull/123[/anything][?query][#hash]
  const githubExtendedPattern =
    /^https?:\/\/github\.com\/([^\s/]+)\/([^\s/]+)\/pull\/(\d+)(?:\/[^\s?#]*)?(?:\?[^#]*)?(?:#.*)?$/i;
  const githubMatch = trimmed.match(githubExtendedPattern);
  if (githubMatch) {
    const [, owner, repo, numStr] = githubMatch;
    const repoFullName = `${owner}/${repo}`;
    return {
      kind: "pr",
      repo: repoFullName,
      number: parseInt(numStr, 10),
      url: `https://github.com/${repoFullName}/pull/${numStr}`,
    };
  }

  // Also try normalizeNoteRef for canonical forms like "owner/repo#123"
  const normalized = normalizeNoteRef(trimmed);
  if (normalized) {
    // normalized is "owner/repo#number"
    const match = normalized.match(/^([^/]+\/[^#]+)#(\d+)$/);
    if (match) {
      const [, repo, numStr] = match;
      return {
        kind: "pr",
        repo,
        number: parseInt(numStr, 10),
        url: `https://github.com/${repo}/pull/${numStr}`,
      };
    }
  }

  // Jira URLs: /browse/KEY or ?selectedIssue=KEY
  const browseMatch = trimmed.match(BROWSE_RE);
  if (browseMatch) {
    return { kind: "ticket", key: browseMatch[1].toUpperCase() };
  }

  const selectedIssueMatch = trimmed.match(SELECTED_ISSUE_RE);
  if (selectedIssueMatch) {
    return { kind: "ticket", key: selectedIssueMatch[1].toUpperCase() };
  }

  // Bare Jira key: PROJECT-123
  if (BARE_KEY_RE.test(trimmed)) {
    return { kind: "ticket", key: trimmed.toUpperCase() };
  }

  return null;
}

/** A `#tag` query (a letter after the #, so `#1199` stays a PR number) and any text after it. */
function parseTagQuery(query: string): { tag: string; rest: string } | null {
  const m = query.match(/^#([a-z][\w-]*)(?:\s+(.*))?$/i);
  return m ? { tag: m[1], rest: (m[2] ?? "").trim() } : null;
}

/** The #todo notes a tab carries: the note itself on a note tab, else its `todos`. */
const tabNotes = (t: DeckTicket): Note[] => (t.noteItem ? [t.noteItem] : t.todos);

/** 500 when any note's title or text contains the query (no subsequence match: bodies are long). */
function notesMatch(query: string, notes: Note[]): number {
  const q = query.toLowerCase();
  return notes.some((n) => `${n.title}\n${noteText(n.content)}`.toLowerCase().includes(q))
    ? 500
    : 0;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** One result for a whole tab: a note tab, or a ticket with no PR picked. */
function tabResult(t: DeckTicket, closed: boolean, score: number, sub?: string): SearchResult {
  return {
    ticketId: t.id,
    pr: null,
    ticketKey: t.key,
    label: t.noteItem ? `📝 ${t.title}` : t.key ? `${t.key} ${t.title}` : t.title,
    sub: sub ?? (t.noteItem ? t.status : (t.key ?? "")),
    closed,
    score,
  };
}

/**
 * `#tag [text]`: tabs carrying a note with that tag (note tabs and tickets
 * with #todo notes), narrowed by the text when given, in deck order.
 */
function searchTag(tag: string, rest: string, deck: DeckData): SearchResult[] {
  const results: SearchResult[] = [];
  for (const t of [...deck.current, ...deck.open, ...deck.closed]) {
    const tagged = tabNotes(t).filter((n) => hasTag(n, tag));
    if (tagged.length === 0) continue;
    const score = rest
      ? Math.max(
          fuzzyMatch(rest, [t.key ?? "", t.title, ...t.prs.map((p) => p.pr.title)]),
          notesMatch(rest, tagged),
        )
      : 1;
    if (score === 0) continue;
    const sub = t.noteItem ? undefined : plural(tagged.length, `#${tag.toLowerCase()} note`);
    results.push(tabResult(t, deck.closed.includes(t), score, sub));
  }
  return results.sort((a, b) => b.score - a.score);
}

/**
 * `repo#123` as a PR link: the owner of a deck PR in that repo, else `org`.
 * Null without either.
 */
function shortPRRef(query: string, deck: DeckData, org: string): LinkTarget | null {
  const m = query.match(/^([\w.-]+)#(\d+)$/);
  if (!m) return null;
  const [, name, number] = m;
  const known = [...deck.current, ...deck.open, ...deck.closed, ...deck.merged]
    .flatMap((t) => t.prs.map((p) => p.pr.repo_full_name))
    .find((r) => r.split("/")[1]?.toLowerCase() === name.toLowerCase());
  const repo = known ?? (org.trim() ? `${org.trim()}/${name}` : null);
  return repo ? parseLink(`https://github.com/${repo}/pull/${number}`) : null;
}

/**
 * Fuzzy search over the deck. Returns results sorted by score (highest first).
 * Exact key or PR number matches rank first. Closed tabs are included with
 * `closed: true`; Merged recently tabs only for PRs no other tab has. A parsed link not in the deck returns a single result with
 * `external` set; a `repo#123` one keeps its deck matches after it.
 */
export function searchDeck(query: string, deck: DeckData, org = ""): SearchResult[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const tagQuery = parseTagQuery(trimmed);
  if (tagQuery) return searchTag(tagQuery.tag, tagQuery.rest, deck);

  // Check if the query is a link
  const parsed = parseLink(trimmed);
  const shortRef = parsed ? null : shortPRRef(trimmed, deck, org);
  const linkTarget = parsed ?? shortRef;
  const subsequence = linkTarget?.kind !== "ticket";

  // Collect all searchable items
  const tabbed = [...deck.current, ...deck.open, ...deck.closed];
  const tabbedPRs = new Set(tabbed.flatMap((t) => t.prs.map((p) => p.pr.html_url)));
  const merged = deck.merged.map((t) => ({
    ...t,
    prs: t.prs.filter((p) => !tabbedPRs.has(p.pr.html_url)),
  }));
  const allTickets = [...tabbed, ...merged.filter((t) => t.prs.length > 0)];
  const results: SearchResult[] = [];

  for (const ticket of allTickets) {
    const isClosed = deck.closed.includes(ticket);

    // For each ticket, we can match on:
    // - ticket key
    // - ticket title
    // For each PR on the ticket:
    // - PR number (#1199, 1199, repo#1199)
    // - PR title
    // - author login
    // - requested reviewers
    // - repo name
    // - branch name

    // Check for ticket-level match
    // A pasted Jira link or key for this ticket pins it to the top.
    const ticketLinked =
      linkTarget?.kind === "ticket" && ticket.key?.toUpperCase() === linkTarget.key;
    // A tab's #todo notes match on their text too.
    const ticketScore = ticketLinked
      ? Infinity
      : Math.max(
          fuzzyMatch(trimmed, [ticket.key ?? "", ticket.title], subsequence),
          notesMatch(trimmed, tabNotes(ticket)),
        );

    // Check each PR
    for (const deckPR of ticket.prs) {
      const pr = deckPR.pr;

      // PR number matches rank highest: `1199`, `#1199` or `repo#1199`, exact or
      // as a prefix (`#119` finds 1199), so a short number never matches inside
      // a longer query.
      const prNumberScore = numberMatch(trimmed, pr);

      // Other PR fields
      const prOtherScore = fuzzyMatch(
        trimmed,
        [
          pr.repo_full_name,
          pr.title,
          pr.user.login,
          pr.head.ref,
          ...(pr.requested_reviewers || []),
        ],
        subsequence,
      );

      // Boost PR number matches to rank higher than title/other matches
      const prScore = prNumberScore > 0 ? prNumberScore + 10000 : prOtherScore;
      // A pasted PR link for this PR pins it to the top.
      const prLinked =
        linkTarget?.kind === "pr" &&
        pr.repo_full_name.toLowerCase() === linkTarget.repo.toLowerCase() &&
        pr.number === linkTarget.number;
      const titleNamesKey =
        linkTarget?.kind === "ticket" && ticketKeysIn(pr.title).includes(linkTarget.key);
      const score = prLinked
        ? Infinity
        : Math.max(ticketScore, prScore, titleNamesKey ? TITLE_NAMES_KEY : 0);

      if (score > 0) {
        results.push({
          ticketId: ticket.id,
          pr: pr,
          ticketKey: ticket.key,
          label: `${repoRef(pr)} ${pr.title}`,
          sub: ticket.key ? `${ticket.key} · ${ticket.title}` : "",
          closed: isClosed,
          score,
        });
      }
    }

    // If the ticket has no PRs but matches, include it
    if (ticket.prs.length === 0 && ticketScore > 0) {
      results.push({
        ...tabResult(ticket, isClosed, ticketScore),
        label: ticket.noteItem ? `📝 ${ticket.title}` : ticket.title,
      });
    }
  }

  // Sort by score descending
  results.sort((a, b) => b.score - a.score);

  if (!linkTarget) return results;
  const external: SearchResult = {
    ticketId: null,
    pr: null,
    ticketKey: linkTarget.kind === "ticket" ? linkTarget.key : null,
    label:
      linkTarget.kind === "pr"
        ? `${linkTarget.repo.split("/").pop()}#${linkTarget.number}`
        : linkTarget.key,
    sub: linkTarget.kind === "pr" ? linkTarget.url : "",
    closed: false,
    score: Infinity,
    external: linkTarget,
  };
  const linked = results.filter((r) => r.score >= TITLE_NAMES_KEY).length;
  // A link that isn't in the deck: only the external result. `repo#12` also
  // keeps PRs whose number it starts (repo#1234), as typing it would.
  if (linked === 0) return shortRef ? [external, ...results] : [external];
  // A key the deck has also opens on its own, after the key's matches.
  if (linkTarget.kind === "ticket") {
    results.splice(linked, 0, { ...external, sub: "Open in Jira drawer", score: TITLE_NAMES_KEY });
  }
  return results;
}

/**
 * 1000 when the query is the PR's number (`1199`, `#1199`, `repo#1199`), 500
 * when it's a prefix of it (`#119`), else 0.
 */
function numberMatch(query: string, pr: GitHubPR): number {
  const m = query.match(/^(?:([\w.-]+)?#)?(\d+)$/);
  if (!m) return 0;
  const [, repo, digits] = m;
  const repoName = pr.repo_full_name.split("/")[1] ?? "";
  if (repo && repo.toLowerCase() !== repoName.toLowerCase()) return 0;
  const num = String(pr.number);
  return num === digits ? 1000 : num.startsWith(digits) ? 500 : 0;
}

/**
 * Fuzzy match of the query against each target (case-insensitive); the best
 * target wins. Exact 1000, target contains the query 500, query is a
 * subsequence of the target 100 (unless `subsequence` is off). Empty targets never match.
 */
function fuzzyMatch(query: string, targets: string[], subsequence = true): number {
  const lowerQuery = query.toLowerCase();
  let best = 0;
  for (const target of targets) {
    if (!target) continue;
    const lowerTarget = target.toLowerCase();
    const score =
      lowerTarget === lowerQuery
        ? 1000
        : lowerTarget.includes(lowerQuery)
          ? 500
          : subsequence && isSubsequence(lowerQuery, lowerTarget)
            ? 100
            : 0;
    if (score > best) best = score;
  }
  return best;
}

/**
 * Check if `query` is a subsequence of `target`.
 */
function isSubsequence(query: string, target: string): boolean {
  let queryIndex = 0;
  for (let i = 0; i < target.length && queryIndex < query.length; i++) {
    if (target[i] === query[queryIndex]) {
      queryIndex++;
    }
  }
  return queryIndex === query.length;
}
