import { useEffect, useState } from "react";
import type { JiraIssue } from "../types";
import { fetchEpicChildren } from "../services/jira";

/** Child issues of an open epic, fetched (and cached) only when the drawer shows an epic. */
export function useEpicChildren(
  issue: JiraIssue | null,
  enabled = true,
): { children: JiraIssue[]; loading: boolean; failed: boolean } {
  const epic = enabled && issue?.issueType?.name?.toLowerCase() === "epic" ? issue : null;
  const [loaded, setLoaded] = useState<{
    issue: JiraIssue;
    children: JiraIssue[];
    failed: boolean;
  } | null>(null);

  // Keyed on the issue object, not its key, so the drawer's Reload (which
  // clears the cache and swaps in a fresh issue) refetches the children.
  useEffect(() => {
    if (!epic) return;
    let cancelled = false;
    fetchEpicChildren(epic.key).then(
      (children) => !cancelled && setLoaded({ issue: epic, children, failed: false }),
      () => !cancelled && setLoaded({ issue: epic, children: [], failed: true }),
    );
    return () => {
      cancelled = true;
    };
  }, [epic]);

  if (!epic) return { children: [], loading: false, failed: false };
  const ready = loaded?.issue === epic;
  return {
    children: ready ? loaded.children : [],
    loading: !ready,
    failed: ready && loaded.failed,
  };
}
