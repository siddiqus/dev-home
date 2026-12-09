import { useState } from "react";
import type { GitHubPR } from "../types";
import { formatRelativeTime, parseTimestamp } from "../utils/time";
import { usePRBody } from "../hooks/usePRBody";
import { refreshPR } from "../services/github";
import { DescriptionModal, type PendingPR } from "./DescriptionModal";

interface PRDetailModalProps {
  /** The PR to show; null keeps the modal hidden (unless `pending`). */
  pr: GitHubPR | null;
  /** A PR still being fetched: the modal opens on it with placeholders. */
  pending?: PendingPR | null;
  onHide: () => void;
  jiraBaseUrl?: string;
  /** Shows a Refresh button; called with the refetched PR (see refreshPR). */
  onRefreshed?: (pr: GitHubPR) => void;
  /** When the data `pr` came from was fetched; the header shows its age. */
  dataAt?: string;
}

const ms = (iso: string | undefined) => (iso ? parseTimestamp(iso).getTime() : 0);

/** PR description modal; the body is fetched lazily when a PR is opened. */
export function PRDetailModal({
  pr,
  pending,
  onHide,
  jiraBaseUrl,
  onRefreshed,
  dataAt,
}: PRDetailModalProps) {
  const body = usePRBody(pr);
  const [refreshed, setRefreshed] = useState<{ url: string; at: string } | null>(null);
  const onRefresh =
    pr && onRefreshed
      ? () =>
          refreshPR(pr).then((fresh) => {
            setRefreshed({ url: fresh.html_url, at: new Date().toISOString() });
            onRefreshed(fresh);
          })
      : undefined;
  // The age is taken when a PR object arrives, so a later data refresh that
  // doesn't replace the open PR can't make it look newer than it is.
  const [held, setHeld] = useState<{ pr: GitHubPR | null; at: string | undefined }>({
    pr,
    at: dataAt,
  });
  let shownAt = held.at;
  if (held.pr !== pr) {
    shownAt =
      refreshed && refreshed.url === pr?.html_url && ms(refreshed.at) > ms(dataAt)
        ? refreshed.at
        : dataAt;
    setHeld({ pr, at: shownAt });
  }
  return (
    <DescriptionModal
      show={!!pr || !!pending}
      onHide={onHide}
      title={pr ? `#${pr.number} ${pr.title}` : ""}
      subtitle={`${pr?.user.login} · ${pr?.repo_full_name} · ${pr?.head.ref} · ${formatRelativeTime(pr?.created_at || "")}`}
      description={body.body}
      loading={body.loading}
      onImageError={body.onImageError}
      url={pr?.html_url ?? pending?.url}
      jiraBaseUrl={jiraBaseUrl}
      checks={pr?.checks}
      pr={pr ?? undefined}
      pending={pr ? undefined : (pending ?? undefined)}
      onRefresh={onRefresh}
      dataAt={shownAt}
    />
  );
}
