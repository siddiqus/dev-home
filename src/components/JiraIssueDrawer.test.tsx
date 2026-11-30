import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";

vi.mock("../hooks/useIssueDescription", () => ({
  useIssueDescription: () => ({ description: null, loading: false }),
}));

const fetchEpicChildren = vi.fn();
vi.mock("../services/jira", () => ({ fetchEpicChildren: (k: string) => fetchEpicChildren(k) }));

import { JiraIssueDrawer } from "./JiraIssueDrawer";
import type { JiraIssue } from "../types";

// Offcanvas checks a responsive breakpoint; jsdom has no matchMedia.
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addEventListener: () => {},
  removeEventListener: () => {},
  addListener: () => {},
  removeListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

describe("JiraIssueDrawer", () => {
  it("closes when the backdrop outside the drawer is clicked", async () => {
    const onHide = vi.fn();
    render(<JiraIssueDrawer issue={null} show={false} loadingKey="CCP-1" onHide={onHide} />);
    await screen.findByText("CCP-1");
    const backdrop = document.querySelector(".offcanvas-backdrop");
    expect(backdrop).toBeTruthy();
    fireEvent.click(backdrop as Element);
    expect(onHide).toHaveBeenCalledTimes(1);
  });

  it("takes the full screen width on a phone, and its side-panel width elsewhere", async () => {
    const desktop = window.matchMedia;
    render(<JiraIssueDrawer issue={null} show={false} loadingKey="CCP-1" onHide={() => {}} />);
    await screen.findByText("CCP-1");
    expect(document.querySelector(".offcanvas")).not.toHaveClass("jira-issue-drawer--phone");
    cleanup();

    window.matchMedia = ((query: string) => ({
      ...desktop(query),
      matches: true,
    })) as typeof window.matchMedia;
    try {
      render(<JiraIssueDrawer issue={null} show={false} loadingKey="CCP-1" onHide={() => {}} />);
      await screen.findByText("CCP-1");
      expect(document.querySelector(".offcanvas")).toHaveClass("jira-issue-drawer--phone");
    } finally {
      window.matchMedia = desktop;
    }
  });

  it("adds a Close button at the bottom on a phone only", async () => {
    const desktop = window.matchMedia;
    render(<JiraIssueDrawer issue={null} show={false} loadingKey="CCP-1" onHide={() => {}} />);
    await screen.findByText("CCP-1");
    expect(document.querySelector(".jira-drawer-footer")).toBeNull();
    cleanup();

    window.matchMedia = ((query: string) => ({
      ...desktop(query),
      matches: true,
    })) as typeof window.matchMedia;
    try {
      const onHide = vi.fn();
      render(<JiraIssueDrawer issue={null} show={false} loadingKey="CCP-1" onHide={onHide} />);
      await screen.findByText("CCP-1");
      const footer = document.querySelector(".jira-drawer-footer") as HTMLElement;
      fireEvent.click(within(footer).getByRole("button", { name: "Close" }));
      expect(onHide).toHaveBeenCalledTimes(1);
    } finally {
      window.matchMedia = desktop;
    }
  });

  it("shows the issue status in the header", async () => {
    const issue = {
      key: "CCP-2",
      summary: "Fix it",
      status: { name: "In Review", statusCategory: { key: "indeterminate", colorName: "yellow" } },
      priority: { name: "Medium", iconUrl: "" },
      assignee: null,
      project: { key: "CCP", name: "Content" },
      issueType: { name: "Story", iconUrl: "" },
    } as unknown as JiraIssue;
    render(<JiraIssueDrawer issue={issue} show onHide={() => {}} />);
    const header = (await screen.findByText("CCP-2: Fix it")).closest(
      ".jira-drawer-header",
    ) as HTMLElement;
    expect(within(header).getByText("In Review")).toBeInTheDocument();
  });

  it("stays open on clicks inside the drawer", async () => {
    const onHide = vi.fn();
    render(<JiraIssueDrawer issue={null} show={false} loadingKey="CCP-1" onHide={onHide} />);
    fireEvent.click(await screen.findByText("CCP-1"));
    expect(onHide).not.toHaveBeenCalled();
  });

  const issueOfType = (key: string, type: string) =>
    ({
      key,
      summary: "Big thing",
      status: {
        name: "In Progress",
        statusCategory: { key: "indeterminate", colorName: "yellow" },
      },
      priority: { name: "Medium", iconUrl: "" },
      assignee: null,
      project: { key: "CCP", name: "Content" },
      issueType: { name: type, iconUrl: "" },
    }) as unknown as JiraIssue;

  it("lists an epic's child issues with their keys and statuses", async () => {
    fetchEpicChildren.mockReset().mockResolvedValue([
      {
        ...issueOfType("CCP-11", "Task"),
        summary: "First part",
        status: { name: "Done", statusCategory: { key: "done", colorName: "green" } },
      },
      { ...issueOfType("CCP-12", "Bug"), summary: "Second part" },
    ]);
    render(
      <JiraIssueDrawer
        issue={issueOfType("CCP-10", "Epic")}
        show
        baseUrl="https://x.atlassian.net"
        onHide={() => {}}
      />,
    );
    const section = (await screen.findByText("Child issues (2)")).closest(
      ".jira-drawer-children",
    ) as HTMLElement;
    expect(fetchEpicChildren).toHaveBeenCalledWith("CCP-10");
    expect(within(section).getByRole("link", { name: "CCP-11" })).toHaveAttribute(
      "href",
      "https://x.atlassian.net/browse/CCP-11",
    );
    expect(within(section).getByText("First part")).toBeInTheDocument();
    expect(within(section).getByText("Done")).toBeInTheDocument();
    expect(within(section).getByText("Second part")).toBeInTheDocument();
  });

  it("doesn't look up children for issues that aren't epics", async () => {
    fetchEpicChildren.mockReset();
    render(<JiraIssueDrawer issue={issueOfType("CCP-3", "Story")} show onHide={() => {}} />);
    await screen.findByText("CCP-3: Big thing");
    expect(screen.queryByText(/Child issues/)).toBeNull();
    expect(fetchEpicChildren).not.toHaveBeenCalled();
  });
});
