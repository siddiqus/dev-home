import { describe, it, expect } from "vitest";
import type { GitHubPR, Note } from "../../types";
import { parseLink, searchDeck } from "./deckSearch";
import type { DeckData, DeckTicket } from "./deckTypes";

function pr(n: number, o: Partial<GitHubPR> = {}): GitHubPR {
  return {
    id: n,
    number: n,
    title: `PR ${n}`,
    html_url: `https://github.com/owner/repo/pull/${n}`,
    state: "open",
    draft: false,
    created_at: "2026-10-01T10:00:00Z",
    updated_at: "2026-10-10T10:00:00Z",
    user: { login: "alice", avatar_url: "" },
    head: { ref: `feature/x-${n}` },
    base: { ref: "main" },
    repo_full_name: "owner/repo",
    checks_status: null,
    checks: [],
    review_status: null,
    requested_reviewers: [],
    ...o,
  };
}

function ticket(id: string, prs: GitHubPR[], o: Partial<DeckTicket> = {}): DeckTicket {
  return {
    id,
    key: id.startsWith("pr:") ? null : id,
    title: `Summary ${id}`,
    ticket: null,
    prs: prs.map((p) => ({
      pr: p,
      mine: true,
      signals: [],
      priority: 0,
      unseenComment: null,
      note: null,
      current: false,
      unseen: false,
      seenOn: null,
    })),
    stripe: "neutral",
    status: "Open",
    statusTone: "neutral",
    reviewOnly: false,
    unseen: false,
    current: false,
    jiraMention: null,
    note: null,
    todos: [],
    noteItem: null,
    ...o,
  };
}

function deck(o: Partial<DeckData> = {}): DeckData {
  return {
    current: [],
    merged: [],
    open: [],
    closed: [],
    unmatched: [],
    counts: { tickets: 0, current: 0, unseen: 0 },
    ...o,
  };
}

/** searchDeck without the outside-link row a ticket key or `repo#123` query adds. */
const deckRows = (query: string, d: DeckData) => searchDeck(query, d).filter((r) => !r.external);

describe("parseLink", () => {
  it("returns null for empty/whitespace strings", () => {
    expect(parseLink("")).toBeNull();
    expect(parseLink("   ")).toBeNull();
  });

  describe("GitHub PR URLs", () => {
    it("parses a standard GitHub PR URL", () => {
      const result = parseLink("https://github.com/owner/repo/pull/1234");
      expect(result).toEqual({
        kind: "pr",
        repo: "owner/repo",
        number: 1234,
        url: "https://github.com/owner/repo/pull/1234",
      });
    });

    it("parses GitHub PR URLs with /files sub-path", () => {
      const result = parseLink("https://github.com/owner/repo/pull/1234/files");
      expect(result).toEqual({
        kind: "pr",
        repo: "owner/repo",
        number: 1234,
        url: "https://github.com/owner/repo/pull/1234",
      });
    });

    it("parses GitHub PR URLs with /commits sub-path", () => {
      const result = parseLink("https://github.com/owner/repo/pull/1234/commits");
      expect(result).toEqual({
        kind: "pr",
        repo: "owner/repo",
        number: 1234,
        url: "https://github.com/owner/repo/pull/1234",
      });
    });

    it("parses GitHub PR URLs with #discussion_r hash", () => {
      const result = parseLink("https://github.com/owner/repo/pull/1234#discussion_r123456789");
      expect(result).toEqual({
        kind: "pr",
        repo: "owner/repo",
        number: 1234,
        url: "https://github.com/owner/repo/pull/1234",
      });
    });

    it("parses GitHub PR URLs with query strings", () => {
      const result = parseLink("https://github.com/owner/repo/pull/1234?foo=bar&baz=qux");
      expect(result).toEqual({
        kind: "pr",
        repo: "owner/repo",
        number: 1234,
        url: "https://github.com/owner/repo/pull/1234",
      });
    });

    it("parses GitHub PR URLs with query strings and hash", () => {
      const result = parseLink("https://github.com/owner/repo/pull/1234?foo=bar#issuecomment-999");
      expect(result).toEqual({
        kind: "pr",
        repo: "owner/repo",
        number: 1234,
        url: "https://github.com/owner/repo/pull/1234",
      });
    });

    it("handles http and https", () => {
      const result = parseLink("http://github.com/owner/repo/pull/1234");
      expect(result).toEqual({
        kind: "pr",
        repo: "owner/repo",
        number: 1234,
        url: "https://github.com/owner/repo/pull/1234",
      });
    });
  });

  describe("Jira URLs", () => {
    it("parses /browse/KEY URLs", () => {
      const result = parseLink("https://jira.example.com/browse/CCP-412");
      expect(result).toEqual({
        kind: "ticket",
        key: "CCP-412",
      });
    });

    it("parses ?selectedIssue=KEY URLs", () => {
      const result = parseLink("https://jira.example.com/issues/?selectedIssue=CCP-412");
      expect(result).toEqual({
        kind: "ticket",
        key: "CCP-412",
      });
    });

    it("parses ?selectedIssue=KEY with other query params", () => {
      const result = parseLink(
        "https://jira.example.com/issues/?foo=bar&selectedIssue=CCP-412&baz=qux",
      );
      expect(result).toEqual({
        kind: "ticket",
        key: "CCP-412",
      });
    });

    it("uppercases Jira keys", () => {
      const result = parseLink("https://jira.example.com/browse/ccp-412");
      expect(result).toEqual({
        kind: "ticket",
        key: "CCP-412",
      });
    });
  });

  describe("Bare keys and PR numbers", () => {
    it("parses a bare Jira key", () => {
      const result = parseLink("CCP-412");
      expect(result).toEqual({
        kind: "ticket",
        key: "CCP-412",
      });
    });

    it("uppercases bare Jira keys", () => {
      const result = parseLink("ccp-412");
      expect(result).toEqual({
        kind: "ticket",
        key: "CCP-412",
      });
    });

    it("returns null for a bare number (not a valid link)", () => {
      const result = parseLink("1234");
      expect(result).toBeNull();
    });

    it("returns null for #123 (not a valid link)", () => {
      const result = parseLink("#123");
      expect(result).toBeNull();
    });

    it("returns null for repo#123 (not a valid link)", () => {
      const result = parseLink("repo#123");
      expect(result).toBeNull();
    });
  });
});

describe("searchDeck", () => {
  it("returns empty array for empty query", () => {
    const d = deck({ open: [ticket("CCP-1", [pr(1)])] });
    expect(searchDeck("", d)).toEqual([]);
    expect(searchDeck("   ", d)).toEqual([]);
  });

  describe("fuzzy matching", () => {
    it("matches on ticket key", () => {
      const d = deck({ open: [ticket("CCP-412", [pr(1)])] });
      const results = deckRows("ccp-412", d);
      expect(results).toHaveLength(1);
      expect(results[0].ticketKey).toBe("CCP-412");
    });

    it("matches on ticket title", () => {
      const d = deck({ open: [ticket("CCP-1", [pr(1)], { title: "Move asset sync to queue" })] });
      const results = searchDeck("asset", d);
      expect(results).toHaveLength(1);
      expect(results[0].ticketKey).toBe("CCP-1");
    });

    it("matches on PR number as #1199", () => {
      const d = deck({ open: [ticket("CCP-1", [pr(1199)])] });
      const results = searchDeck("#1199", d);
      expect(results).toHaveLength(1);
      expect(results[0].pr?.number).toBe(1199);
    });

    it("matches on PR number as 1199", () => {
      const d = deck({ open: [ticket("CCP-1", [pr(1199)])] });
      const results = searchDeck("1199", d);
      expect(results).toHaveLength(1);
      expect(results[0].pr?.number).toBe(1199);
    });

    it("matches on PR number as repo#1199", () => {
      const d = deck({ open: [ticket("CCP-1", [pr(1199)])] });
      const results = searchDeck("repo#1199", d);
      expect(results).toHaveLength(1);
      expect(results[0].pr?.number).toBe(1199);
    });

    it("matches on PR title", () => {
      const d = deck({ open: [ticket("CCP-1", [pr(1, { title: "Fix auth bug" })])] });
      const results = searchDeck("auth", d);
      expect(results).toHaveLength(1);
      expect(results[0].pr?.number).toBe(1);
    });

    it("matches on author login", () => {
      const d = deck({
        open: [ticket("CCP-1", [pr(1, { user: { login: "tomas", avatar_url: "" } })])],
      });
      const results = searchDeck("tomas", d);
      expect(results).toHaveLength(1);
      expect(results[0].pr?.number).toBe(1);
    });

    it("matches on requested reviewers", () => {
      const d = deck({
        open: [ticket("CCP-1", [pr(1, { requested_reviewers: ["alice", "bob"] })])],
      });
      const results = searchDeck("alice", d);
      expect(results).toHaveLength(1);
      expect(results[0].pr?.number).toBe(1);
    });

    it("matches on repo name", () => {
      const d = deck({ open: [ticket("CCP-1", [pr(1, { repo_full_name: "owner/my-repo" })])] });
      const results = searchDeck("my-repo", d);
      expect(results).toHaveLength(1);
      expect(results[0].pr?.number).toBe(1);
    });

    it("matches on branch name", () => {
      const d = deck({ open: [ticket("CCP-1", [pr(1, { head: { ref: "feature/auth-fix" } })])] });
      const results = searchDeck("auth-fix", d);
      expect(results).toHaveLength(1);
      expect(results[0].pr?.number).toBe(1);
    });

    it("is case-insensitive", () => {
      const d = deck({ open: [ticket("CCP-1", [pr(1, { title: "Fix Auth Bug" })])] });
      const results = searchDeck("AUTH", d);
      expect(results).toHaveLength(1);
    });

    it("matches subsequences", () => {
      const d = deck({ open: [ticket("CCP-1", [pr(1, { title: "authentication service" })])] });
      const results = searchDeck("aus", d);
      expect(results).toHaveLength(1);
    });
  });

  describe("ranking", () => {
    it("ranks exact key matches first", () => {
      const d = deck({
        open: [
          ticket("CCP-1", [pr(1, { title: "Contains CCP-2 in title" })]),
          ticket("CCP-2", [pr(2)]),
        ],
      });
      const results = searchDeck("CCP-2", d);
      expect(results[0].ticketKey).toBe("CCP-2");
      expect(results[1].ticketKey).toBe("CCP-1");
    });

    it("ranks exact number matches first", () => {
      const d = deck({
        open: [
          ticket("CCP-1", [pr(1, { title: "Mentions #999 in title" })]),
          ticket("CCP-2", [pr(999)]),
        ],
      });
      const results = searchDeck("999", d);
      expect(results[0].pr?.number).toBe(999);
      expect(results[1].pr?.number).toBe(1);
    });

    it("ranks exact matches above substring matches", () => {
      const d = deck({
        open: [
          ticket("CCP-1", [pr(1, { title: "test" })]),
          ticket("CCP-2", [pr(2, { title: "testing suite" })]),
        ],
      });
      const results = searchDeck("test", d);
      expect(results[0].pr?.title).toBe("test");
      expect(results[1].pr?.title).toBe("testing suite");
    });

    it("ranks substring matches above subsequence matches", () => {
      const d = deck({
        open: [
          ticket("CCP-1", [pr(1, { title: "auth fix" })]),
          ticket("CCP-2", [pr(2, { title: "authentication service" })]),
        ],
      });
      const results = searchDeck("auth", d);
      expect(results[0].pr?.title).toBe("auth fix");
      expect(results[1].pr?.title).toBe("authentication service");
    });
  });

  describe("closed tabs", () => {
    it("includes closed tabs in results with closed: true", () => {
      const t = ticket("CCP-1", [pr(1)]);
      const d = deck({ closed: [t] });
      const results = deckRows("CCP-1", d);
      expect(results).toHaveLength(1);
      expect(results[0].closed).toBe(true);
    });

    it("marks open tabs with closed: false", () => {
      const d = deck({ open: [ticket("CCP-1", [pr(1)])] });
      const results = deckRows("CCP-1", d);
      expect(results).toHaveLength(1);
      expect(results[0].closed).toBe(false);
    });
  });

  describe("external links", () => {
    it("returns an external result for a GitHub PR not in the deck", () => {
      const d = deck({ open: [ticket("CCP-1", [pr(1)])] });
      const results = searchDeck("https://github.com/owner/repo/pull/9999", d);
      expect(results).toHaveLength(1);
      expect(results[0].external).toEqual({
        kind: "pr",
        repo: "owner/repo",
        number: 9999,
        url: "https://github.com/owner/repo/pull/9999",
      });
      expect(results[0].pr).toBeNull();
      expect(results[0].ticketId).toBeNull();
    });

    it("returns an external result for a Jira ticket not in the deck", () => {
      const d = deck({ open: [ticket("CCP-1", [pr(1)])] });
      const results = searchDeck("CCP-999", d);
      expect(results).toHaveLength(1);
      expect(results[0].external).toEqual({
        kind: "ticket",
        key: "CCP-999",
      });
      expect(results[0].ticketKey).toBe("CCP-999");
      expect(results[0].ticketId).toBeNull();
    });

    it("finds a PR by a ticket key its title names after the key it is grouped under", () => {
      const d = deck({ open: [ticket("CCP-1", [pr(7, { title: "CCP-1 CCP-88: Scope reads" })])] });
      const results = deckRows("ccp-88", d);
      expect(results).toHaveLength(1);
      expect(results[0].external).toBeUndefined();
      expect(results[0].pr?.number).toBe(7);
      expect(results[0].ticketId).toBe("CCP-1");
    });

    it("matches a ticket key query as text, never as a subsequence", () => {
      const d = deck({
        open: [
          ticket("CCP-1", [pr(7, { title: "CCP-1 CCP-80: Scope reads" })]),
          ticket("CCP-830", [pr(8, { title: "CCP-830: Disable animations" })]),
          ticket("CCP-468", [pr(9, { title: "CCP-468: filter; 400 for invalid" })]),
        ],
      });
      expect(deckRows("ccp-80", d).map((r) => r.pr?.number)).toEqual([7]);
    });

    it("offers a ticket key in the deck in Jira, after the key's own matches", () => {
      const d = deck({
        open: [
          ticket("CCP-1", [pr(7, { title: "CCP-1 CCP-88: Scope reads" })]),
          ticket("CCP-88", [pr(8)]),
          ticket("CCP-880", []),
        ],
      });
      const results = searchDeck("ccp-88", d);
      expect(results.map((r) => r.pr?.number ?? r.ticketKey)).toEqual([8, 7, "CCP-88", "CCP-880"]);
      expect(results[2]).toMatchObject({
        ticketId: null,
        label: "CCP-88",
        sub: "Open in Jira drawer",
        external: { kind: "ticket", key: "CCP-88" },
      });
    });

    it("does not add an external result if the link is in the deck", () => {
      const d = deck({ open: [ticket("CCP-1", [pr(1234)])] });
      const results = searchDeck("https://github.com/owner/repo/pull/1234", d);
      expect(results).toHaveLength(1);
      expect(results[0].external).toBeUndefined();
      expect(results[0].pr?.number).toBe(1234);
    });
  });

  describe("multiple PRs per ticket", () => {
    it("returns a result for each matching PR on a ticket", () => {
      const d = deck({
        open: [ticket("CCP-1", [pr(1, { title: "backend" }), pr(2, { title: "frontend" })])],
      });
      const results = deckRows("CCP-1", d);
      expect(results).toHaveLength(2);
      expect(results.map((r) => r.pr?.number).sort()).toEqual([1, 2]);
    });

    it("returns only matching PRs when searching by PR-specific field", () => {
      const d = deck({
        open: [ticket("CCP-1", [pr(1, { title: "backend" }), pr(2, { title: "frontend" })])],
      });
      const results = searchDeck("backend", d);
      expect(results).toHaveLength(1);
      expect(results[0].pr?.number).toBe(1);
    });
  });

  describe("tickets without PRs", () => {
    it("returns a ticket without PRs when it matches", () => {
      const d = deck({ open: [ticket("CCP-1", [], { title: "No PR yet" })] });
      const results = deckRows("CCP-1", d);
      expect(results).toHaveLength(1);
      expect(results[0].ticketKey).toBe("CCP-1");
      expect(results[0].pr).toBeNull();
    });
  });

  describe("scoring edge cases", () => {
    it("returns nothing for a query that matches nothing, with ticketless tabs present", () => {
      const d = deck({
        open: [ticket("pr:https://github.com/owner/repo/pull/7", [pr(7)]), ticket("CCP-1", [])],
      });
      expect(searchDeck("zzzz", d)).toEqual([]);
    });

    it("does not let a short key or PR number inside the query match", () => {
      const d = deck({
        open: [ticket("CCP-1", [pr(1)]), ticket("CCP-12", [pr(12)])],
      });
      const results = deckRows("CCP-12", d);
      expect(results.map((r) => r.ticketKey)).toEqual(["CCP-12"]);
    });

    it("does not match a PR number inside a longer query", () => {
      const d = deck({
        open: [
          ticket("CCP-1", [pr(1, { title: "fix 12 things" })]),
          ticket("CCP-2", [pr(12, { title: "other" })]),
        ],
      });
      const results = searchDeck("fix 12", d);
      expect(results.map((r) => r.pr?.number)).toEqual([1]);
      expect(searchDeck("12", d)[0].pr?.number).toBe(12);
      expect(searchDeck("Repo#12", d)[0].pr?.number).toBe(12);
    });

    it("matches a PR number prefix as 119, #119 or repo#119", () => {
      const d = deck({
        open: [
          ticket("CCP-1", [pr(1199)]),
          ticket("CCP-2", [pr(2119, { title: "other", head: { ref: "other" } })]),
        ],
      });
      for (const q of ["119", "#119", "repo#119"]) {
        expect(deckRows(q, d).map((r) => r.pr?.number)).toEqual([1199]);
      }
      expect(searchDeck("other#119", d)).toEqual([]);
    });

    it("finds repo#123 outside the deck, with the owner of a deck PR in that repo", () => {
      const d = deck({
        open: [ticket("CCP-1", [pr(1199, { repo_full_name: "Owner/Repo" })])],
        merged: [ticket("CCP-2", [pr(3, { repo_full_name: "elsewhere/lib" })])],
      });
      const results = searchDeck("repo#119", d, "acme");
      expect(results.map((r) => r.external ?? r.pr?.number)).toEqual([
        {
          kind: "pr",
          repo: "Owner/Repo",
          number: 119,
          url: "https://github.com/Owner/Repo/pull/119",
        },
        1199,
      ]);
      expect(searchDeck("lib#4", d)[0].external).toMatchObject({ repo: "elsewhere/lib" });
      expect(searchDeck("Repo#1199", d, "acme").map((r) => r.external ?? r.pr?.number)).toEqual([
        1199,
      ]);
    });

    it("finds repo#123 in the configured org when no deck PR is in that repo", () => {
      const d = deck({ open: [ticket("CCP-1", [pr(1)])] });
      expect(searchDeck("tools#5", d, " acme ")).toMatchObject([
        { label: "tools#5", external: { kind: "pr", repo: "acme/tools", number: 5 } },
      ]);
      expect(searchDeck("tools#5", d)).toEqual([]);
    });

    it("ranks an exact PR number above a prefix match, and a prefix above a title match", () => {
      const d = deck({
        open: [
          ticket("CCP-1", [pr(1, { title: "Mentions 119 in title" })]),
          ticket("CCP-2", [pr(1199)]),
          ticket("CCP-3", [pr(119)]),
        ],
      });
      expect(searchDeck("119", d).map((r) => r.pr?.number)).toEqual([119, 1199, 1]);
    });

    it("ranks the exact key ticket above a ticket that mentions the key in its title", () => {
      const d = deck({
        open: [
          ticket("CCP-1", [], { title: "Follow-up to CCP-22" }),
          ticket("CCP-22", [], { title: "Something" }),
        ],
      });
      const results = deckRows("CCP-22", d);
      expect(results.map((r) => r.ticketKey)).toEqual(["CCP-22", "CCP-1"]);
      expect(results[0].score).toBeGreaterThan(results[1].score);
    });

    it("compares a pasted PR link's repo case-insensitively", () => {
      const d = deck({ open: [ticket("CCP-1", [pr(1234)])] });
      const results = searchDeck("https://github.com/Owner/Repo/pull/1234", d);
      expect(results).toHaveLength(1);
      expect(results[0].external).toBeUndefined();
    });

    it("accepts Jira keys with digits in the project key", () => {
      expect(parseLink("AB2-12")).toEqual({ kind: "ticket", key: "AB2-12" });
      expect(parseLink("https://x.atlassian.net/browse/ab2-12")).toEqual({
        kind: "ticket",
        key: "AB2-12",
      });
      expect(parseLink("https://x.atlassian.net/jira?selectedIssue=AB2-12")).toEqual({
        kind: "ticket",
        key: "AB2-12",
      });
    });
  });
});

describe("searchDeck #todo notes", () => {
  const todo = (id: number, content: string, o: Partial<Note> = {}): Note => ({
    id,
    type: "free_text",
    title: "",
    content,
    reference_id: null,
    resolved: 0,
    pinned: 0,
    remind_at: null,
    created_at: "2026-10-10T10:00:00Z",
    updated_at: "2026-10-10T10:00:00Z",
    ...o,
  });
  const noteTab = (n: Note, status = "Note") =>
    ticket(`note:${n.id}`, [], { key: null, title: n.title || n.content, status, noteItem: n });
  const cert = todo(1, "<p>#todo ask ops</p>", { title: "Renew staging cert" });
  const withTodos = ticket("CCP-412", [pr(1207, { title: "Retry with backoff" })], {
    todos: [todo(2, "<p>ask tomas about backoff #todo</p>"), todo(3, "<p>add metrics #todo</p>")],
  });
  const plain = ticket("CCP-431", [pr(1300, { title: "Audit log export" })]);
  const d = deck({ open: [noteTab(cert), withTodos, plain] });

  it("#todo lists note tabs and tickets with #todo notes, in deck order", () => {
    const results = searchDeck("#todo", d);
    expect(results.map((r) => r.ticketId)).toEqual(["note:1", "CCP-412"]);
    expect(results[0]).toMatchObject({ label: "📝 Renew staging cert", sub: "Note", pr: null });
    expect(results[1]).toMatchObject({ label: "CCP-412 Summary CCP-412", sub: "2 #todo notes" });
  });

  it("is case-insensitive and narrows by the text after the tag", () => {
    expect(searchDeck("#TODO backoff", d).map((r) => r.ticketId)).toEqual(["CCP-412"]);
    expect(searchDeck("#todo ops", d).map((r) => r.ticketId)).toEqual(["note:1"]);
    expect(searchDeck("#todo nothing-here", d)).toEqual([]);
  });

  it("keeps #123 a PR number search", () => {
    expect(searchDeck("#1207", d)[0].pr?.number).toBe(1207);
  });

  it("finds note tabs by title or body in a plain search", () => {
    expect(searchDeck("staging", d)[0]).toMatchObject({ ticketId: "note:1", pr: null });
    expect(searchDeck("ask ops", d).map((r) => r.ticketId)).toEqual(["note:1"]);
  });

  it("finds a ticket by the text of its #todo notes", () => {
    expect(searchDeck("tomas", d).map((r) => r.ticketId)).toEqual(["CCP-412"]);
  });

  it("marks a closed note tab closed", () => {
    const r = searchDeck("#todo", deck({ closed: [noteTab(cert)] }));
    expect(r[0]).toMatchObject({ ticketId: "note:1", closed: true });
  });
});

describe("searchDeck merged recently", () => {
  const merged = (id: string, p: GitHubPR) => ticket(id, [p], { key: id.slice("merged:".length) });

  it("finds a Merged recently tab's PR by title and number", () => {
    const d = deck({
      merged: [
        merged("merged:CCP-9", pr(42, { title: "Ship thing", merged_at: "2026-10-10T10:00:00Z" })),
      ],
    });
    expect(deckRows("ship", d)).toMatchObject([{ ticketId: "merged:CCP-9", pr: { number: 42 } }]);
    expect(deckRows("#42", d).map((r) => r.ticketId)).toEqual(["merged:CCP-9"]);
  });

  it("lists a merged PR once, on its open tab, when that tab also has it", () => {
    const shipped = pr(42, { title: "Ship thing", merged_at: "2026-10-10T10:00:00Z" });
    const d = deck({
      open: [ticket("CCP-9", [shipped])],
      merged: [merged("merged:CCP-9", shipped)],
    });
    expect(deckRows("ship", d).map((r) => r.ticketId)).toEqual(["CCP-9"]);
  });
});
