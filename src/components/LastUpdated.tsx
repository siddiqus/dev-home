import { useEffect, useState } from "react";
import { IconClock } from "@tabler/icons-react";
import { formatRelativeTime, parseTimestamp } from "../utils/time";
import "./LastUpdated.css";

interface Props {
  /** When the data on screen was fetched (ISO string); nothing shows without one. */
  at: string | undefined;
  /** A refresh is in flight: say so instead of quoting the old time. */
  updating?: boolean;
  /**
   * Data older than this is called out as old (amber, with its age) even while
   * it refreshes, so saved or failed-to-refresh data never passes for current.
   */
  staleAfterMs?: number;
  /** Show only the old-data callout (for layouts without room for the usual label). */
  staleOnly?: boolean;
}

/**
 * "Last updated 5m ago", for beside a Refresh button. It runs its own 30s
 * timer so the label stays current without re-rendering the page around it.
 */
export function LastUpdated({ at, updating = false, staleAfterMs, staleOnly = false }: Props) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!at || updating) return;
    const id = setInterval(() => setTick((t) => t + 1), 30_000);
    return () => clearInterval(id);
  }, [at, updating]);

  const stale =
    !!at && staleAfterMs !== undefined && Date.now() - parseTimestamp(at).getTime() > staleAfterMs;
  if (stale) {
    return (
      <span
        className="last-updated last-updated--stale"
        role="status"
        title={`Showing data fetched ${parseTimestamp(at).toLocaleString()}`}
      >
        <IconClock size={12} aria-hidden /> Data from {formatRelativeTime(at)}
        {updating ? " · updating…" : ""}
      </span>
    );
  }
  if (staleOnly) return null;
  if (updating) return <span className="last-updated">Updating…</span>;
  if (!at) return null;
  return (
    <span className="last-updated" title={`Last updated ${parseTimestamp(at).toLocaleString()}`}>
      Last updated {formatRelativeTime(at)}
    </span>
  );
}
