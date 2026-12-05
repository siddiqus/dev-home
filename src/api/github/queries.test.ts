import { describe, it, expect } from "vitest";
import {
  buildSubjectStatesQuery,
  COMMENT_HTML_QUERY,
  PR_BODY_QUERY,
  OWN_PR_COMMENTS_BY_ID_QUERY,
  PR_COMMENTS_QUERY,
  PR_REFRESH_QUERY,
  PR_DETAILS_QUERY,
  PR_LIGHT_SEARCH_QUERY,
  SEARCH_MERGED_PRS_QUERY,
  SEARCH_ORG_PRS_QUERY,
  SINGLE_PR_QUERY,
} from "./queries";

describe("open-PR queries", () => {
  // mapGraphQLPr derives has_conflict from `mergeable`; a query that omits it
  // silently hides the "Merge conflict" chip on that page.
  it.each([
    ["PR_DETAILS_QUERY", PR_DETAILS_QUERY],
    ["SEARCH_ORG_PRS_QUERY", SEARCH_ORG_PRS_QUERY],
    ["SINGLE_PR_QUERY", SINGLE_PR_QUERY],
    ["PR_REFRESH_QUERY", PR_REFRESH_QUERY],
  ])("%s selects mergeable", (_name, query) => {
    expect(query).toMatch(/\bmergeable\b/);
  });
});

describe("mergeStateStatus is not fetched", () => {
  // GitHub computes it per PR on read (~2s per search) and nothing renders it.
  it.each([
    ["PR_DETAILS_QUERY", PR_DETAILS_QUERY],
    ["SEARCH_ORG_PRS_QUERY", SEARCH_ORG_PRS_QUERY],
    ["SINGLE_PR_QUERY", SINGLE_PR_QUERY],
    ["PR_REFRESH_QUERY", PR_REFRESH_QUERY],
  ])("%s omits mergeStateStatus", (_name, query) => {
    expect(query).not.toMatch(/\bmergeStateStatus\b/);
  });
});

describe("refreshed PR matches its list entry", () => {
  // A refreshed PR replaces its list entry, so a field the lists select but the
  // refresh doesn't would drop a chip or reviewer from the card.
  const selection = (query: string) =>
    query.slice(query.indexOf("{", query.indexOf("PullRequest")) + 1).replace(/\s+/g, " ");
  it.each([["PR_DETAILS_QUERY", PR_DETAILS_QUERY]])(
    "selects every field %s does",
    (_name, list) => {
      const fields = new Set(selection(list).match(/\b[a-zA-Z_]+\b/g));
      const refresh = new Set(selection(PR_REFRESH_QUERY).match(/\b[a-zA-Z_]+\b/g));
      // `id` is only what lookups by node id key their results on.
      expect([...fields].filter((f) => f !== "id" && !refresh.has(f))).toEqual([]);
    },
  );
});

describe("PR body is lazy", () => {
  // Lists never render the description; it's fetched when a modal opens.
  it.each([
    ["PR_DETAILS_QUERY", PR_DETAILS_QUERY],
    ["SEARCH_ORG_PRS_QUERY", SEARCH_ORG_PRS_QUERY],
    ["SEARCH_MERGED_PRS_QUERY", SEARCH_MERGED_PRS_QUERY],
    ["PR_REFRESH_QUERY", PR_REFRESH_QUERY],
  ])("%s does not select body", (_name, query) => {
    expect(query).not.toMatch(/\bbody\b/);
  });

  it.each([
    ["SINGLE_PR_QUERY", SINGLE_PR_QUERY],
    ["PR_BODY_QUERY", PR_BODY_QUERY],
  ])("%s selects body, and bodyHTML for signed image URLs", (_name, query) => {
    expect(query).toMatch(/\bbody\b/);
    expect(query).toMatch(/\bbodyHTML\b/);
  });
});

describe("comments query", () => {
  // bodyHTML is several times the markdown's size, so it's fetched afterwards
  // (COMMENT_HTML_QUERY) only for comments with pasted images, by node id.
  it("selects every comment's node id, not its bodyHTML", () => {
    expect(PR_COMMENTS_QUERY.match(/\bbody\b/g)).toHaveLength(3);
    expect(PR_COMMENTS_QUERY.match(/\bid\s+databaseId\b/g)).toHaveLength(3);
    expect(PR_COMMENTS_QUERY).not.toMatch(/\bbodyHTML\b/);
  });

  it("looks up bodyHTML by node id for any comment type", () => {
    expect(COMMENT_HTML_QUERY).toMatch(/nodes\(ids: \$ids\)/);
    expect(COMMENT_HTML_QUERY).toMatch(/\.\.\. on Comment \{ bodyHTML \}/);
  });
});

describe("merged-PR query", () => {
  // mapGraphQLPr derives approved_by from it; without it "approved by" never renders.
  it("selects latestOpinionatedReviews, not reviews", () => {
    expect(SEARCH_MERGED_PRS_QUERY).toMatch(/\blatestOpinionatedReviews\b/);
    // `reviews` would populate participants and add a second reviewer list to merged rows.
    expect(SEARCH_MERGED_PRS_QUERY).not.toMatch(/\breviews\(/);
  });
});

describe("comment counts", () => {
  /** The text of `field(...) { ... }` in `query`, braces balanced. */
  const block = (query: string, field: string) => {
    const start = query.indexOf(`${field}(`);
    expect(start).toBeGreaterThanOrEqual(0);
    let depth = 0;
    for (let i = query.indexOf("{", start); i < query.length; i++) {
      if (query[i] === "{") depth++;
      else if (query[i] === "}" && --depth === 0) return query.slice(start, i + 1);
    }
    throw new Error(`unbalanced ${field}`);
  };

  // mapGraphQLPr totals totalCounts and reads createdAt + author for unread counts;
  // __typename catches app bots (no "[bot]" suffix in GraphQL logins).
  it.each([["PR_DETAILS_QUERY", PR_DETAILS_QUERY]])(
    "%s selects totals, times and authors of comments and thread comments",
    (_name, query) => {
      for (const field of ["comments", "reviewThreads"]) {
        const sel = block(query, field);
        expect(sel).toMatch(/\btotalCount\b/);
        expect(sel).toMatch(/\bcreatedAt\b/);
        expect(sel).toMatch(/author \{ __typename login \}/);
      }
    },
  );

  // A thread count above the fetched threads flags counts as incomplete.
  it.each([["PR_DETAILS_QUERY", PR_DETAILS_QUERY]])(
    "%s selects the total thread count",
    (_name, query) => {
      expect(query).toMatch(/reviewThreads\(last: \d+\) \{\s*totalCount\b/);
    },
  );
});

describe("PR fingerprint search", () => {
  // prDetails.ts reuses a cached PR only while these are unchanged; a field missing
  // here would let a stale card live on, and an extra one defeats the light search.
  it("selects exactly the fingerprint fields", () => {
    const selection = PR_LIGHT_SEARCH_QUERY.slice(
      PR_LIGHT_SEARCH_QUERY.indexOf("... on PullRequest"),
    );
    for (const field of [
      "id",
      "updatedAt",
      "headRefOid",
      "mergeable",
      "reviewDecision",
      "mergeQueueEntry",
      "statusCheckRollup { state contexts(first: 1)",
      "checkRunCount",
      "statusContextCountsByState",
    ]) {
      expect(selection).toContain(field);
    }
    // Counts only: no check runs, reviews or comments.
    expect(selection).not.toMatch(
      /\b(nodes \{ \.\.\. on CheckRun|reviews|reviewThreads|comments|labels)\b/,
    );
    expect(selection).not.toContain("CheckRun {");
    expect(PR_LIGHT_SEARCH_QUERY).toMatch(/search\(query: \$query, type: ISSUE/);
  });
});

describe("lookups by node id", () => {
  it.each([
    ["PR_DETAILS_QUERY", PR_DETAILS_QUERY],
    ["OWN_PR_COMMENTS_BY_ID_QUERY", OWN_PR_COMMENTS_BY_ID_QUERY],
  ])("%s keys each PR by id", (_name, query) => {
    expect(query).toMatch(/nodes\(ids: \$ids\)/);
    expect(query).toMatch(/\.\.\. on PullRequest \{\s*id\b/);
  });

  // extractOwnPRComments reads these off each node.
  it("OWN_PR_COMMENTS_BY_ID_QUERY selects what extractOwnPRComments reads", () => {
    for (const field of ["number", "title", "state", "repository { nameWithOwner }", "body"]) {
      expect(OWN_PR_COMMENTS_BY_ID_QUERY).toContain(field);
    }
  });
});

describe("buildSubjectStatesQuery", () => {
  it("aliases one lookup per subject, with variables, and the two state enums apart", () => {
    const q = buildSubjectStatesQuery(2);
    expect(q).toContain(
      "query SubjectStates($o0: String!, $r0: String!, $n0: Int!, $o1: String!, $r1: String!, $n1: Int!)",
    );
    expect(q).toContain("s0: repository(owner: $o0, name: $r0)");
    expect(q).toContain("s1: repository(owner: $o1, name: $r1)");
    expect(q).toContain("issueOrPullRequest(number: $n1)");
    // PullRequestState and IssueState are different enums: GraphQL rejects
    // both under one response name, so each gets its own alias.
    expect(q).toContain("prState: state");
    expect(q).toContain("issueState: state");
    // Author __typename: bots keep their [bot] suffix when building mentions.
    expect(q).toContain("author { __typename login avatarUrl }");
  });
});
