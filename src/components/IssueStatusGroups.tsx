import React from "react";
import { ticketClickHandler, useOptionalJiraDrawer } from "../context/JiraDrawerContext";
import { jiraBrowseUrl } from "../utils/tickets";
import { IssueTypeIcon } from "./IssueTypeIcon";
import {
  STATUS_COLORS,
  STATUS_LABELS,
  STATUS_ORDER,
  statusBucket,
  type StatusBucket,
} from "../views/teams/cockpit/memberSignals";
import "./IssueStatusGroups.css";

export interface StatusListIssue {
  key: string;
  summary: string;
  issueType?: { name: string | null } | null;
  status: string;
  statusCategory: string;
}

const GROUP_ORDER: StatusBucket[] = ["indeterminate", "inReview", "new", "done"];

function groupByBucket(issues: StatusListIssue[]): Record<StatusBucket, StatusListIssue[]> {
  const groups: Record<StatusBucket, StatusListIssue[]> = {
    new: [],
    indeterminate: [],
    inReview: [],
    done: [],
  };
  for (const issue of issues) groups[statusBucket(issue)].push(issue);
  return groups;
}

/** A stacked status bar with "n of N done" and a count per status. */
export const IssueProgress: React.FC<{ issues: StatusListIssue[] }> = ({ issues }) => {
  const groups = groupByBucket(issues);
  const total = issues.length;
  return (
    <div className="issue-progress">
      <div className="issue-progress__bar" aria-hidden>
        {STATUS_ORDER.map((k) => (
          <span
            key={k}
            style={{ width: `${(groups[k].length / total) * 100}%`, background: STATUS_COLORS[k] }}
          />
        ))}
      </div>
      <div className="issue-progress__legend">
        <span>
          {groups.done.length} of {total} done
        </span>
        {GROUP_ORDER.filter((k) => k !== "done" && groups[k].length > 0).map((k) => (
          <span key={k} className="issue-progress__item">
            <span className="issue-status-dot" style={{ background: STATUS_COLORS[k] }} />
            {groups[k].length} {STATUS_LABELS[k].toLowerCase()}
          </span>
        ))}
      </div>
    </div>
  );
};

/** Issues grouped In Progress, In Review, To Do, Done, keeping their order within each group. */
export const IssueStatusGroups: React.FC<{ issues: StatusListIssue[]; baseUrl?: string }> = ({
  issues,
  baseUrl,
}) => {
  const openIssue = useOptionalJiraDrawer();
  const groups = groupByBucket(issues);
  return (
    <div className="issue-status-groups">
      {GROUP_ORDER.filter((k) => groups[k].length > 0).map((k) => (
        <section key={k} className="issue-status-groups__group">
          <h3 className="issue-status-groups__head">
            <span className="issue-status-dot" style={{ background: STATUS_COLORS[k] }} />
            {STATUS_LABELS[k]}
            <span className="issue-status-groups__count">{groups[k].length}</span>
          </h3>
          <ul className="issue-status-groups__list">
            {groups[k].map((issue) => (
              <li key={issue.key} className="issue-status-groups__item" title={issue.status}>
                <IssueTypeIcon type={issue.issueType} size={14} />
                <a
                  href={jiraBrowseUrl(baseUrl, issue.key)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="issue-status-groups__key"
                  onClick={ticketClickHandler(openIssue, issue.key)}
                >
                  {issue.key}
                </a>
                <span className="issue-status-groups__summary">{issue.summary}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
};
