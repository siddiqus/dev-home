/** Test doubles for GitHub's PR lookups: a light fingerprint search plus detail lookups by node id. */

/** Minimal open PR detail node, with the node id the by-id lookups key on. */
export function prNode(number: number, repo = "test-org/app", extra: Record<string, any> = {}) {
  return {
    id: `PR_${repo}#${number}`,
    databaseId: number * 100,
    number,
    title: `PR ${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    state: "OPEN",
    isDraft: false,
    createdAt: "2026-09-01T00:00:00Z",
    updatedAt: "2026-09-02T00:00:00Z",
    author: { login: "someone", avatarUrl: "" },
    headRefName: "feature",
    baseRefName: "main",
    headRefOid: `sha${number}`,
    mergeable: "MERGEABLE",
    reviewDecision: null,
    mergeQueueEntry: null,
    repository: { nameWithOwner: repo },
    ...extra,
  };
}

/** The same node as PR_LIGHT_SEARCH_QUERY returns it. */
function lightNode(n: any) {
  return {
    id: n.id,
    updatedAt: n.updatedAt,
    headRefOid: n.headRefOid,
    mergeable: n.mergeable,
    reviewDecision: n.reviewDecision,
    mergeQueueEntry: n.mergeQueueEntry ?? null,
    commits: n.commits,
  };
}

export interface PrGraphqlHandlers {
  /** One page of a search: the PR nodes, and the cursor when more follow. */
  search?: (variables: any) => { nodes: any[]; next?: string };
  /** One node by id, or null for one GitHub can't return. `kind` tells the detail query from the comments query. */
  node?: (id: string, kind: "details" | "comments") => any | null;
}

/**
 * Answer a PR search or by-id lookup request like GitHub would; undefined for
 * any other request. Pass the adapter's request config.
 */
export function answerPrGraphql(config: any, handlers: PrGraphqlHandlers) {
  if (!String(config.url).endsWith("/graphql")) return undefined;
  const body = typeof config.data === "string" ? JSON.parse(config.data) : config.data;
  const respond = (data: any) => ({
    data: { data },
    status: 200,
    statusText: "OK",
    headers: {},
    config,
  });
  if (body.query.includes("PRFingerprints")) {
    const page = handlers.search?.(body.variables) ?? { nodes: [] };
    return respond({
      search: {
        nodes: page.nodes.map(lightNode),
        pageInfo: { hasNextPage: !!page.next, endCursor: page.next ?? null },
      },
    });
  }
  const kind = body.query.includes("PRDetails")
    ? "details"
    : body.query.includes("OwnPRComments")
      ? "comments"
      : null;
  if (!kind) return undefined;
  return respond({
    nodes: (body.variables.ids as string[]).map((id) => handlers.node?.(id, kind) ?? null),
  });
}
