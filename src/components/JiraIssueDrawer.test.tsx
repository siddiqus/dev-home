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

  it("keeps an epic's child issues on their own tab, grouped by status", async () => {
    fetchEpicChildren.mockReset().mockResolvedValue([
      {
        ...issueOfType("CCP-11", "Task"),
        summary: "First part",
        status: { name: "Done", statusCategory: { key: "done", colorName: "green" } },
      },
      { ...issueOfType("CCP-12", "Bug"), summary: "Second part" },
      {
        ...issueOfType("CCP-13", "Task"),
        summary: "Third part",
        status: { name: "To Do", statusCategory: { key: "new", colorName: "blue-gray" } },
      },
    ]);
    render(
      <JiraIssueDrawer
        issue={issueOfType("CCP-10", "Epic")}
        show
        baseUrl="https://x.atlassian.net"
        onHide={() => {}}
      />,
    );
    const tab = await screen.findByRole("button", { name: "Child issues 3" });
    expect(fetchEpicChildren).toHaveBeenCalledWith("CCP-10");
    expect(screen.getByText("1 of 3 done")).toBeInTheDocument();
    expect(screen.queryByText("First part")).toBeNull();

    fireEvent.click(tab);
    const groups = document.querySelectorAll(".issue-status-groups__group");
    expect([...groups].map((g) => g.querySelector("h3")?.textContent)).toEqual([
      "In Progress1",
      "To Do1",
      "Done1",
    ]);
    expect(within(groups[2] as HTMLElement).getByRole("link", { name: "CCP-11" })).toHaveAttribute(
      "href",
      "https://x.atlassian.net/browse/CCP-11",
    );
    expect(within(groups[2] as HTMLElement).getByText("First part")).toBeInTheDocument();
    expect(within(groups[0] as HTMLElement).getByText("Second part")).toBeInTheDocument();
  });

  it("lists a ticket group, like No epic, without looking anything up", async () => {
    fetchEpicChildren.mockReset();
    render(
      <JiraIssueDrawer
        issue={null}
        show={false}
        ticketGroup={{
          name: "No epic",
          issues: [
            { key: "CCP-21", summary: "Loose end", status: "Done", statusCategory: "done" },
            {
              key: "CCP-22",
              summary: "Odd job",
              status: "Code Review",
              statusCategory: "indeterminate",
            },
          ],
        }}
        onHide={() => {}}
      />,
    );
    expect(await screen.findByText("No epic")).toBeInTheDocument();
    expect(screen.getByText("1 of 2 done")).toBeInTheDocument();
    const groups = document.querySelectorAll(".issue-status-groups__group");
    expect([...groups].map((g) => g.querySelector("h3")?.textContent)).toEqual([
      "In Review1",
      "Done1",
    ]);
    expect(screen.getByText("Odd job")).toBeInTheDocument();
    expect(fetchEpicChildren).not.toHaveBeenCalled();
  });

  it("doesn't look up children for issues that aren't epics", async () => {
    fetchEpicChildren.mockReset();
    render(<JiraIssueDrawer issue={issueOfType("CCP-3", "Story")} show onHide={() => {}} />);
    await screen.findByText("CCP-3: Big thing");
    expect(screen.queryByText(/Child issues/)).toBeNull();
    expect(fetchEpicChildren).not.toHaveBeenCalled();
  });
});
