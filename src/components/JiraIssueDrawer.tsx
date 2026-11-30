import React from "react";
import Offcanvas from "react-bootstrap/Offcanvas";
import Button from "react-bootstrap/Button";
import Spinner from "react-bootstrap/Spinner";
import { IconExternalLink, IconRefresh } from "@tabler/icons-react";
import { JiraIssue } from "../types";
import type { LinkedPR } from "../types/teams";
import { useIssueDescription } from "../hooks/useIssueDescription";
import { useEpicChildren } from "../hooks/useEpicChildren";
import { ticketClickHandler, useOptionalJiraDrawer } from "../context/JiraDrawerContext";
import { useIsPhone } from "../hooks/useIsPhone";
import { useBackClose } from "../hooks/useBackClose";
import { Avatar } from "./primitives/Avatar";
import { IssueTypeIcon } from "./IssueTypeIcon";
import { StatusBadge } from "./StatusBadge";
import { staleTone } from "../views/teams/cockpit/staleTone";
import { Markdown } from "./Markdown";
import "./JiraIssueDrawer.css";
import { jiraBrowseUrl } from "../utils/tickets";
import { prNoteKey } from "../utils/prNotes";
import { PRIcon } from "./prIndicators";

interface JiraIssueDrawerProps {
  issue: JiraIssue | null;
  show: boolean;
  onHide: () => void;
  baseUrl?: string;
  /** PRs linked to this issue, shown at the bottom of the drawer. */
  linkedPRs?: LinkedPR[];
  staleDays?: number;
  /** Refetch the issue, bypassing the cache. Shows a reload button when set. */
  onReload?: () => void;
  reloading?: boolean;
  /** Key of an issue still being fetched: the drawer opens on it with a spinner. */
  loadingKey?: string | null;
  /** An issue that failed to load: the drawer stays open on it with the reason. */
  error?: { key: string; message: string } | null;
}

export const JiraIssueDrawer: React.FC<JiraIssueDrawerProps> = ({
  issue,
  show,
  onHide,
  baseUrl,
  linkedPRs,
  staleDays,
  onReload,
  reloading,
  loadingKey,
  error = null,
}) => {
  // Still fetching: the header shows the key with placeholders for the rest.
  const loading = !issue && !!loadingKey;
  const issueKey = issue?.key ?? loadingKey ?? error?.key;
  const url = issueKey ? jiraBrowseUrl(baseUrl, issueKey) : undefined;

  // Lists omit the description; lazy-load it (cached) when the drawer opens.
  const { description, loading: isDescLoading } = useIssueDescription(issue, show);
  // On a phone the drawer takes the whole width: a 40vw panel would be unreadable.
  const phone = useIsPhone();
  const open = show || !!loadingKey || !!error;
  useBackClose(open, onHide);

  // The backdrop swallows outside clicks so they never reach the page (a stray
  // click can't open another modal); clicking it closes the drawer, as do the
  // close button and Escape.
  return (
    <Offcanvas
      show={open}
      onHide={onHide}
      placement="end"
      backdrop
      keyboard
      className={`jira-issue-drawer${phone ? " jira-issue-drawer--phone" : ""}`}
    >
      <Offcanvas.Header closeButton>
        <div className="jira-drawer-header">
          {loading ? (
            <div className="jira-drawer-type" aria-hidden="true">
              <span className="jira-drawer-skeleton" style={{ width: 56 }} />
            </div>
          ) : (
            (issue?.issueType?.name || issue?.status?.name) && (
              <div className="jira-drawer-meta">
                {issue.issueType?.name && (
                  <div className="jira-drawer-type">
                    <IssueTypeIcon type={issue.issueType} />
                    <span>{issue.issueType.name}</span>
                  </div>
                )}
                {issue.status?.name && (
                  <span className="jira-drawer-status">
                    <StatusBadge
                      statusName={issue.status.name}
                      colorName={issue.status.statusCategory?.colorName ?? ""}
                    />
                  </span>
                )}
              </div>
            )
          )}
          <div className="jira-drawer-title">
            {issue ? `${issue.key}: ${issue.summary}` : (issueKey ?? "")}
          </div>
          {loading ? (
            <div className="jira-drawer-subtitle" aria-hidden="true">
              <span className="jira-drawer-skeleton" style={{ width: 120 }} />
            </div>
          ) : (
            issue?.project.name && <div className="jira-drawer-subtitle">{issue.project.name}</div>
          )}
          <div className="jira-drawer-actions">
            {url && (
              <a href={url} target="_blank" rel="noopener noreferrer" className="jira-drawer-link">
                Open in Jira
                <IconExternalLink size={13} stroke={1.5} />
              </a>
            )}
            {onReload && (
              <button
                type="button"
                className="jira-drawer-link jira-drawer-reload"
                onClick={onReload}
                disabled={reloading || loading}
                title="Reload from Jira"
              >
                {reloading ? (
                  <Spinner animation="border" size="sm" style={{ width: 12, height: 12 }} />
                ) : (
                  <IconRefresh size={13} stroke={1.5} />
                )}
                Reload
              </button>
            )}
          </div>
        </div>
      </Offcanvas.Header>

      <Offcanvas.Body className="jira-drawer-body">
        {issue ? (
          <JiraDrawerDetails
            issue={issue}
            description={description}
            isDescLoading={isDescLoading}
            linkedPRs={linkedPRs}
            staleDays={staleDays}
            baseUrl={baseUrl}
            show={show}
          />
        ) : loading ? (
          <LoadingRow />
        ) : (
          error && (
            <p className="jira-drawer-error" role="alert">
              Couldn't load this issue: {error.message}
            </p>
          )
        )}
      </Offcanvas.Body>

      {/* The × is a stretch for a thumb: a Close button at the bottom too. */}
      {phone && (
        <div className="jira-drawer-footer">
          <Button variant="outline-secondary" size="sm" onClick={onHide}>
            Close
          </Button>
        </div>
      )}
    </Offcanvas>
  );
};

const LoadingRow: React.FC = () => (
  <div className="d-flex align-items-center gap-2 text-secondary-custom">
    <Spinner animation="border" size="sm" variant="secondary" />
    <span style={{ fontSize: "0.8125rem" }}>Loading…</span>
  </div>
);

const JiraDrawerDetails: React.FC<{
  issue: JiraIssue;
  description: string;
  isDescLoading: boolean;
  linkedPRs?: LinkedPR[];
  staleDays?: number;
  baseUrl?: string;
  show: boolean;
}> = ({ issue, description, isDescLoading, linkedPRs, staleDays, baseUrl, show }) => (
  <>
    <div className="jira-drawer-content">
      <div className="modal-body-section-header">Description</div>
      {isDescLoading ? (
        <LoadingRow />
      ) : description ? (
        <Markdown>{description}</Markdown>
      ) : (
        <p className="text-secondary-custom" style={{ fontStyle: "italic" }}>
          No description provided.
        </p>
      )}
    </div>

    <div className="jira-drawer-assignee">
      <div className="modal-body-section-header">Assignee</div>
      {issue.assignee ? (
        <div className="d-flex align-items-center gap-2">
          <Avatar
            src={issue.assignee.avatarUrls ? issue.assignee.avatarUrls["48x48"] : ""}
            alt={issue.assignee.displayName}
            size="sm"
          />
          <span style={{ fontSize: "0.8125rem" }}>{issue.assignee.displayName}</span>
        </div>
      ) : (
        <span className="text-secondary-custom" style={{ fontSize: "0.8125rem" }}>
          Unassigned
        </span>
      )}
    </div>

    {staleDays != null && staleDays > 0 && (
      <div className="jira-drawer-assignee">
        <div className="modal-body-section-header">Staleness</div>
        <span style={{ fontSize: "0.8125rem", color: staleTone(staleDays) }}>
          No update in {staleDays} days
        </span>
      </div>
    )}

    <EpicChildren issue={issue} show={show} baseUrl={baseUrl} />

    {linkedPRs && linkedPRs.length > 0 && (
      <div className="jira-drawer-linked-prs">
        <div className="modal-body-section-header">Linked PRs</div>
        <div className="d-flex flex-column gap-2">
          {linkedPRs.map((pr) => (
            <a
              key={prNoteKey(pr)}
              href={pr.html_url}
              target="_blank"
              rel="noopener noreferrer"
              className="d-flex align-items-start gap-2 text-decoration-none"
              style={{ fontSize: "0.8125rem" }}
            >
              <PRIcon
                pr={{ state: pr.state, merged_at: pr.mergedAt ?? undefined }}
                size={15}
                stroke={1.5}
                style={{ flexShrink: 0, marginTop: 2 }}
              />
              <span style={{ minWidth: 0 }}>
                <span className="text-secondary-custom">{pr.repo_full_name}</span>{" "}
                <span className="text-secondary-custom">#{pr.number}</span>
                <span className="d-block">{pr.title}</span>
              </span>
            </a>
          ))}
        </div>
      </div>
    )}
  </>
);

const EpicChildren: React.FC<{ issue: JiraIssue; show: boolean; baseUrl?: string }> = ({
  issue,
  show,
  baseUrl,
}) => {
  const { children, loading, failed } = useEpicChildren(issue, show);
  const openIssue = useOptionalJiraDrawer();
  if (issue.issueType?.name?.toLowerCase() !== "epic") return null;
  return (
    <div className="jira-drawer-children">
      <div className="modal-body-section-header">
        Child issues{!loading && !failed ? ` (${children.length})` : ""}
      </div>
      {loading ? (
        <LoadingRow />
      ) : failed ? (
        <span className="text-secondary-custom" style={{ fontSize: "0.8125rem" }}>
          Couldn't load the child issues.
        </span>
      ) : children.length === 0 ? (
        <span className="text-secondary-custom" style={{ fontSize: "0.8125rem" }}>
          No child issues.
        </span>
      ) : (
        <ul className="jira-drawer-children__list">
          {children.map((child) => (
            <li key={child.key} className="jira-drawer-children__item">
              <IssueTypeIcon type={child.issueType} size={14} />
              <a
                href={jiraBrowseUrl(baseUrl, child.key)}
                target="_blank"
                rel="noopener noreferrer"
                className="jira-drawer-children__key"
                onClick={ticketClickHandler(openIssue, child.key)}
              >
                {child.key}
              </a>
              <span className="jira-drawer-children__summary">{child.summary}</span>
              <StatusBadge
                statusName={child.status.name}
                colorName={child.status.statusCategory?.colorName ?? ""}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
