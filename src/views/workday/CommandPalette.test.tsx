import { act, render, screen, fireEvent, within } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { GitHubPR, JiraIssue, Note } from "../../types";
import type { MentionItem } from "./types";
import type { DeckData, DeckTicket } from "./deckTypes";

vi.mock("../../hooks/useWorkdayExtras", () => ({
  useWorkdayExtras: () => ({
    sprint: { data: [], error: null },
    offSprint: { data: [], error: null },
    doneTickets: { data: [], error: null },
    merged: { data: [], error: null },
    reviewed: { data: null, error: null },
    ticketMerged: { data: [], error: null },
  }),
}));
vi.mock("../../components/PrNotesPanel", () => ({ PrNotesPanel: () => null }));
vi.mock("../../hooks/usePRBody", () => ({
  usePRBody: () => ({ body: "PR body text", loading: false }),
}));
const getPrDetail = vi.fn();
vi.mock("../../api/github", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/github")>()),
  getPrDetail: (args: unknown) => getPrDetail(args),
}));

import { WorkdayView } from "./WorkdayView";
import { CommandPalette, UNMATCHED_CAP } from "./CommandPalette";

// The phone rail drawer is an Offcanvas, which checks a responsive breakpoint; jsdom has no matchMedia.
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

const NOW = new Date(2026, 9, 14, 10, 0);

function pr(n: number, title: string, created: string, o: Partial<GitHubPR> = {}): GitHubPR {
  return {
    id: n,
    number: n,
    title,
    html_url: `https://github.com/o/r/pull/${n}`,
    state: "open",
    draft: false,
    created_at: created,
    updated_at: "2026-10-14T08:00:00Z",
    user: { login: "me", avatar_url: "" },
    head: { ref: `branch-${n}` },
    base: { ref: "main" },
    repo_full_name: "o/r",
    checks_status: null,
    checks: [],
    review_status: null,
    requested_reviewers: [],
    ...o,
  };
}

const deckPRs: GitHubPR[] = [
  pr(1203, "CCP-412 backend: queue worker", "2026-10-01T10:00:00Z"),
  pr(1199, "CCP-401 Webhook retry policy", "2026-10-03T10:00:00Z"),
  pr(1150, "CCP-388 Bulk tag editor", "2026-10-04T10:00:00Z", {
    updated_at: "2026-10-14T09:00:00Z",
  }),
];

const issue = (key: string, summary: string): JiraIssue => ({
  key,
  summary,
  status: { name: "In Progress", statusCategory: { key: "indeterminate", colorName: "yellow" } },
  priority: { name: "Medium", iconUrl: "" },
  assignee: { displayName: "Me", avatarUrls: { "48x48": "" } },
  project: { key: "CCP", name: "Project" },
  created: "2026-10-05T10:00:00Z",
  updated: "2026-10-10T10:00:00Z",
  codeReviewers: [],
});

const deckIssues = [
  issue("CCP-412", "Move asset sync to a queue"),
  issue("CCP-401", "Webhook retry policy"),
  issue("CCP-388", "Bulk tag editor"),
];

/** A seeded deck where everything is seen except the given PR numbers. */
function seedSeen(unseen: number[] = []) {
  const seen: Record<string, string> = {};
  for (const p of deckPRs) if (!unseen.includes(p.number)) seen[p.html_url] = p.updated_at;
  for (const k of ["CCP-412", "CCP-401", "CCP-388"]) seen[`ticket:${k}`] = NOW.toISOString();
  localStorage.setItem("dev-home-workday-v2", JSON.stringify({ v: 1, seeded: true, seen }));
}
const stored = () => JSON.parse(localStorage.getItem("dev-home-workday-v2") ?? "{}");

function renderDeck(extra: Partial<React.ComponentProps<typeof WorkdayView>> = {}) {
  const addNote = vi.fn(
    async (type, content, reference_id, title) =>
      ({ id: 7, type, content, reference_id, title }) as Note,
  );
  render(
    <WorkdayView
      configured
      openPRs={deckPRs}
      reviewRequests={[]}
      reviewingPRs={[]}
      assignedIssues={[]}
      allIssues={deckIssues}
      loading={false}
      jiraBaseUrl="https://example.atlassian.net"
      weekendDays={[5, 6]}
      refreshKey={0}
      onRefresh={() => {}}
      notes={[]}
      notesLoaded
      addNote={addNote}
      editNote={vi.fn(async () => {})}
      now={NOW}
      {...extra}
    />,
  );
  return { addNote };
}

const press = (key: string, init: Partial<KeyboardEventInit> = {}) =>
  fireEvent.keyDown(document.body, { key, ...init });
const openPalette = () => press("k", { metaKey: true });
const input = () => screen.getByRole("combobox", { name: /Find a ticket/ });
const queryInput = () => screen.queryByRole("combobox", { name: /Find a ticket/ });
const type = (text: string) => fireEvent.change(input(), { target: { value: text } });
const key = (k: string, init: Partial<KeyboardEventInit> = {}) =>
  fireEvent.keyDown(input(), { key: k, ...init });
const card = () => screen.getByRole("region", { name: /^CCP-/ });
const activeOption = () => document.getElementById(input().getAttribute("aria-activedescendant")!);
const flush = () => act(async () => {});

describe("⌘K command palette", () => {
  let writeText: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    localStorage.clear();
    getPrDetail.mockReset();
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });

  it("opens with ⌘K (and Ctrl+K), closes with Esc, and ⌘K toggles it", () => {
    renderDeck();
    expect(queryInput()).toBeNull();
    openPalette();
    expect(input()).toHaveFocus();
    expect(input()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("↑↓ move · ⏎ open · Tab actions, commands · esc close")).toBeTruthy();
    fireEvent.keyDown(input(), { key: "Escape", code: "Escape", keyCode: 27 });
    expect(queryInput()).toBeNull();

    press("k", { ctrlKey: true });
    expect(input()).toBeTruthy();
    fireEvent.keyDown(input(), { key: "k", metaKey: true });
    expect(queryInput()).toBeNull();
  });

  it("opens from the header button", () => {
    renderDeck();
    fireEvent.click(screen.getByRole("button", { name: /find & act/ }));
    expect(input()).toBeTruthy();
  });

  it("does not open over the PR modal", async () => {
    renderDeck();
    press("Enter");
    await screen.findByRole("dialog");
    openPalette();
    expect(queryInput()).toBeNull();
  });

  it("lists unseen PRs and the commands for an empty query", () => {
    seedSeen([1150]);
    renderDeck();
    openPalette();
    const updated = screen.getByRole("group", { name: "Updated since you looked" });
    const rows = within(updated).getAllByRole("option");
    expect(rows[0].textContent).toContain("r#1150 CCP-388 Bulk tag editor");
    const commands = within(screen.getByRole("listbox", { name: "Commands" }))
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(commands).toEqual([
      "Next updated ticketn",
      "Show only currentg c",
      "Show closed",
      "Refreshr",
      "Switch to List ViewL",
      "Switch to Standup SheetS",
      "Hide key hints",
    ]);
  });

  it("jumps to a pasted PR URL's card", async () => {
    renderDeck();
    openPalette();
    type("https://github.com/o/r/pull/1150/files#discussion_r1");
    key("Enter");
    await flush();
    expect(queryInput()).toBeNull();
    expect(card()).toHaveAccessibleName(/^CCP-388/);
  });

  it("jumps to a ticket by key and reopens a closed one", async () => {
    renderDeck();
    press("ArrowRight"); // CCP-401
    press("x");
    expect(stored().closed).toHaveProperty("CCP-401");
    openPalette();
    type("CCP-401");
    expect(activeOption()?.textContent).toContain("closed");
    key("Enter");
    await flush();
    expect(card()).toHaveAccessibleName(/^CCP-401/);
    expect(stored().closed ?? {}).not.toHaveProperty("CCP-401");
  });

  it("⌘B copies the branch name and confirms with the toast", async () => {
    renderDeck();
    openPalette();
    type("1199");
    key("b", { metaKey: true });
    await flush();
    expect(writeText).toHaveBeenCalledWith("branch-1199");
    expect(screen.getByText("Copied branch name to clipboard")).toHaveClass("is-visible");
    expect(queryInput()).toBeNull();
  });

  it("⌘L copies the PR link", async () => {
    renderDeck();
    openPalette();
    type("1199");
    key("l", { metaKey: true });
    await flush();
    expect(writeText).toHaveBeenCalledWith("https://github.com/o/r/pull/1199");
  });

  it("Space toggles current with an empty query; with a query it types", () => {
    seedSeen([1150]);
    renderDeck();
    openPalette();
    key(" ");
    expect(stored().current).toEqual(["pr:https://github.com/o/r/pull/1150"]);
    expect(input()).toBeTruthy(); // stays open
    expect(within(activeOption()!).getByText("current")).toBeTruthy();

    type("bulk");
    const typed = fireEvent.keyDown(input(), { key: " " });
    expect(typed).toBe(true); // not prevented: the space goes into the query
    expect(stored().current).toEqual(["pr:https://github.com/o/r/pull/1150"]);
    key(" ", { metaKey: true, shiftKey: true });
    expect(stored().current ?? []).toEqual([]);
  });

  it("Tab moves into the actions; ↓ and ⏎ run one, and plain b copies the branch there", async () => {
    renderDeck();
    openPalette();
    type("1203");
    const actions = () =>
      screen.getAllByRole("option").filter((o) => o.classList.contains("deck-palette-action"));
    expect(actions().map((a) => a.textContent)).toEqual([
      "Jump to card⏎",
      "Toggle “I'm on it”⌘⇧Space",
      "Open PR (modal)⌥⏎",
      "Open on GitHub⌘⏎",
      "Copy branch name⌘B",
      "Copy PR link⌘L",
      "Add note…⌘.",
      "Close tab⌘⌫",
      "Mark unread⌘U",
    ]);
    key("Tab");
    expect(activeOption()).toBe(actions()[0]);
    key("ArrowDown");
    expect(activeOption()).toBe(actions()[1]);
    key("Enter");
    expect(stored().current).toEqual(["pr:https://github.com/o/r/pull/1203"]);
    key("b");
    await flush();
    expect(writeText).toHaveBeenCalledWith("branch-1203");
  });

  it("keeps the commands in the tray while typing; Tab cycles results, actions and commands", () => {
    renderDeck();
    openPalette();
    type("1199");
    const commands = within(screen.getByRole("listbox", { name: "Commands" })).getAllByRole(
      "option",
    );
    expect(commands.length).toBeGreaterThan(0);
    // Actions live in the tray, not under the row.
    const results = screen.getByRole("listbox", { name: "Results" });
    expect(within(results).queryByText("Jump to card")).toBeNull();

    key("Tab");
    expect(activeOption()?.textContent).toBe("Jump to card⏎");
    key("Tab");
    expect(activeOption()).toBe(commands[0]);
    key("ArrowRight");
    expect(activeOption()).toBe(commands[1]);
    key("ArrowLeft");
    expect(activeOption()).toBe(commands[0]);
    key("Tab", { shiftKey: true });
    expect(activeOption()?.textContent).toBe("Jump to card⏎");
    key("Tab", { shiftKey: true });
    expect(activeOption()?.textContent).toContain("#1199");
  });

  it("hovering a row shades it but doesn't move the selection", () => {
    seedSeen([1199, 1150]);
    renderDeck();
    openPalette();
    const before = activeOption();
    const rows = within(
      screen.getByRole("group", { name: "Updated since you looked" }),
    ).getAllByRole("option");
    fireEvent.mouseMove(rows.find((r) => r !== before)!);
    expect(activeOption()).toBe(before);
  });

  it("⌥⏎ opens the PR modal and marks it seen", async () => {
    seedSeen([1150]);
    renderDeck();
    openPalette();
    key("Enter", { altKey: true });
    await flush();
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Bulk tag editor");
    expect(stored().seen["https://github.com/o/r/pull/1150"]).toBe("2026-10-14T09:00:00Z");
  });

  it("⌘. jumps to the card and opens the note composer", async () => {
    const { addNote } = renderDeck();
    openPalette();
    type("1199");
    key(".", { metaKey: true });
    await flush();
    expect(card()).toHaveAccessibleName(/^CCP-401/);
    const box = screen.getByRole("textbox", { name: /^New note/ });
    expect(box).toHaveFocus();
    fireEvent.change(box, { target: { value: "retry later" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await flush();
    expect(addNote).toHaveBeenCalledWith("github_pr", "retry later", "o/r#1199");
  });

  it("⌘⌫ closes and reopens the tab; ⌘U marks unread", () => {
    renderDeck();
    openPalette();
    type("1199");
    key("Backspace", { metaKey: true });
    expect(stored().closed).toHaveProperty("CCP-401");
    expect(within(activeOption()!).getByText("closed")).toBeTruthy();
    key("Backspace", { metaKey: true });
    expect(stored().closed ?? {}).not.toHaveProperty("CCP-401");
    key("u", { metaKey: true });
    expect(stored().seen?.["https://github.com/o/r/pull/1199"]).toBeUndefined();
    expect(screen.getByText("Marked unread")).toHaveClass("is-visible");
  });

  it("opens the PR modal at once on a PR that isn't in the deck, with placeholders until it loads", async () => {
    let resolve!: (v: unknown) => void;
    getPrDetail.mockReturnValue(new Promise((r) => (resolve = r)));
    renderDeck();
    openPalette();
    type("https://github.com/x/y/pull/5");
    expect(activeOption()?.textContent).toContain("not in deck");
    key("Enter");
    await flush();
    expect(getPrDetail).toHaveBeenCalledWith({ owner: "x", repo: "y", number: 5 });
    const loading = screen.getByRole("dialog");
    expect(loading.textContent).toContain("x/y#5");
    expect(loading.querySelector('[aria-busy="true"]')).not.toBeNull();
    await act(async () => {
      resolve({
        pr: pr(5, "Outside change", "2026-10-01T10:00:00Z", {
          html_url: "https://github.com/x/y/pull/5",
          repo_full_name: "x/y",
        }),
      });
    });
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Outside change");
    expect(dialog.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it("opens repo#123 outside the deck from a deck repo, or else the configured org", async () => {
    getPrDetail.mockReturnValue(new Promise(() => {}));
    localStorage.setItem("dev-home-settings", JSON.stringify({ githubOrg: "acme" }));
    renderDeck();
    openPalette();
    type("r#5");
    expect(activeOption()?.textContent).toContain("not in deck");
    key("Enter");
    await flush();
    expect(getPrDetail).toHaveBeenLastCalledWith({ owner: "o", repo: "r", number: 5 });
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
    await flush();
    openPalette();
    type("tools#6");
    key("Enter");
    await flush();
    expect(getPrDetail).toHaveBeenLastCalledWith({ owner: "acme", repo: "tools", number: 6 });
  });

  it("toasts and closes the loading modal when an outside PR can't be loaded", async () => {
    getPrDetail.mockRejectedValue(new Error("nope"));
    renderDeck();
    openPalette();
    type("x/y#5");
    key("Enter");
    await flush();
    expect(screen.getByText("Couldn't load that PR")).toHaveClass("is-visible");
    expect(document.querySelector('.description-modal [aria-busy="true"]')).toBeNull();
  });

  it("drops an outside PR that loads after its loading modal was closed", async () => {
    let resolve!: (v: unknown) => void;
    getPrDetail.mockReturnValue(new Promise((r) => (resolve = r)));
    renderDeck();
    openPalette();
    type("x/y#5");
    key("Enter");
    await flush();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
    await act(async () => {
      resolve({
        pr: pr(5, "Outside change", "2026-10-01T10:00:00Z", {
          html_url: "https://github.com/x/y/pull/5",
          repo_full_name: "x/y",
        }),
      });
    });
    expect(screen.queryByText(/Outside change/)).toBeNull();
  });

  it("repeated ⌘⌫ on an empty query toggles the same row, not its neighbour", () => {
    seedSeen([1199, 1150]);
    renderDeck();
    openPalette();
    const group = screen.getByRole("group", { name: "Updated since you looked" });
    expect(group.querySelectorAll(".deck-palette-option")).toHaveLength(2);
    const first = activeOption()!.textContent!;
    const [mine, other] = first.includes("#1199") ? ["CCP-401", "CCP-388"] : ["CCP-388", "CCP-401"];
    key("Backspace", { metaKey: true });
    expect(stored().closed).toHaveProperty(mine);
    // The closed row stays put and selected, now offering Reopen.
    expect(activeOption()!.textContent).toBe(first + "closed");
    key("Tab");
    expect(screen.getByRole("option", { name: /Reopen tab/ })).toBeTruthy();
    key("Tab");
    key("Backspace", { metaKey: true });
    expect(stored().closed ?? {}).not.toHaveProperty(mine);
    expect(stored().closed ?? {}).not.toHaveProperty(other);
  });

  it("restores focus after copy, GitHub and command actions, not after opening a modal", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    renderDeck();
    const trigger = screen.getByRole("button", { name: /find & act/ });
    const reopen = () => {
      trigger.focus();
      fireEvent.click(trigger);
    };
    reopen();
    type("1199");
    key("l", { metaKey: true });
    await flush();
    expect(queryInput()).toBeNull();
    expect(trigger).toHaveFocus();

    reopen();
    type("1199");
    key("Enter", { metaKey: true });
    await flush();
    expect(trigger).toHaveFocus();

    reopen();
    fireEvent.click(screen.getByRole("option", { name: /Hide key hints/ }));
    await flush();
    expect(trigger).toHaveFocus();

    reopen();
    type("1199");
    key("Enter", { altKey: true });
    await flush();
    expect(trigger).not.toHaveFocus();
    open.mockRestore();
  });

  it("doesn't hand focus back to a card's GitHub link after jumping to a card", async () => {
    // A focused link swallows the deck's next Enter and opens a browser tab.
    renderDeck();
    // Jump within the card on screen, so the link stays mounted.
    const link = card().querySelector<HTMLAnchorElement>('a.pr-cluster-ext[href*="/pull/"]')!;
    const number = link.href.split("/pull/")[1];
    link.focus();
    openPalette();
    type(number);
    key("Enter");
    await flush();
    expect(queryInput()).toBeNull();
    expect(link).not.toHaveFocus();
  });

  it("opens a ticket that isn't in the deck in Jira when there's no drawer", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    renderDeck();
    openPalette();
    type("ABC-9");
    key("Enter");
    await flush();
    expect(open).toHaveBeenCalledWith(
      "https://example.atlassian.net/browse/ABC-9",
      "_blank",
      "noopener,noreferrer",
    );
    open.mockRestore();
  });

  it("opens a ticket key whose PRs are in the deck in Jira from the row after them", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    renderDeck();
    openPalette();
    type("ccp-401");
    expect(activeOption()?.textContent).toContain("Webhook retry policy");
    key("ArrowDown");
    expect(activeOption()?.textContent).toBe("CCP-401Open in Jira drawer");
    key("Enter");
    await flush();
    expect(open).toHaveBeenCalledWith(
      "https://example.atlassian.net/browse/CCP-401",
      "_blank",
      "noopener,noreferrer",
    );
    open.mockRestore();
  });

  it("runs commands: Switch to Standup, and ⌘K still works there", async () => {
    renderDeck();
    openPalette();
    type("");
    const cmd = screen.getByRole("option", { name: /Switch to Standup/ });
    fireEvent.click(cmd);
    await flush();
    expect(screen.getByTestId("standup-sheet")).toBeTruthy();
    openPalette();
    expect(screen.getByRole("option", { name: /Switch to Focus/ })).toBeTruthy();
  });

  it("deck keys and mode keys stand down while it's open", () => {
    renderDeck();
    openPalette();
    press("ArrowRight");
    press("s");
    expect(card()).toHaveAccessibleName(/^CCP-412/);
  });
});

describe("⌘K on a phone", () => {
  let writeText: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    localStorage.clear();
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });
  const openFromBar = () =>
    fireEvent.click(
      within(screen.getByTestId("deck-phone-bar")).getByRole("button", { name: "Find and act" }),
    );
  const sheetFor = (label: RegExp) => {
    fireEvent.click(
      within(screen.getByRole("option", { name: label })).getByRole("button", {
        name: "More actions",
      }),
    );
    return screen.getByRole("menu", { name: label });
  };

  it("opens from the deck bar with the phone's commands and no key hints", () => {
    seedSeen([1150]);
    renderDeck({ phone: true });
    openFromBar();
    expect(screen.getByRole("option", { name: /r#1150/ })).toBeTruthy();
    expect(input()).toBeTruthy();
    const commands = within(screen.getByRole("listbox", { name: "Commands" }))
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(commands).toEqual(["Next updated ticket", "Show only current", "Show closed"]);
    expect(screen.queryByRole("listbox", { name: "Actions" })).toBeNull();
    expect(screen.queryByText(/esc close/)).toBeNull();
    expect(document.querySelector(".deck-palette-option--active")).toBeNull();
  });

  it("opens the Items drawer for Show closed, where a phone keeps the Closed group", async () => {
    renderDeck({ phone: true });
    openFromBar();
    fireEvent.click(screen.getByRole("option", { name: "Show closed" }));
    await flush();
    expect(queryInput()).toBeNull();
    expect(screen.getByRole("dialog", { name: "All Items" })).toBeTruthy();
  });

  it("closes on Cancel", () => {
    renderDeck({ phone: true });
    openFromBar();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(queryInput()).toBeNull();
  });

  it("hides the keyboard on Search instead of opening the top result", () => {
    renderDeck({ phone: true });
    openFromBar();
    type("1199");
    key("Enter");
    expect(input()).not.toHaveFocus();
    expect(screen.getByRole("option", { name: /r#1199/ })).toBeTruthy();
  });

  it("runs a row's action from its ⋯ sheet", async () => {
    renderDeck({ phone: true });
    openFromBar();
    type("1199");
    const sheet = sheetFor(/r#1199/);
    expect(input()).not.toHaveFocus();
    expect(
      within(sheet)
        .getAllByRole("menuitem")
        .map((m) => m.textContent),
    ).toEqual([
      "Jump to card",
      "Toggle “I'm on it”",
      "Open PR",
      "Open on GitHub",
      "Copy branch name",
      "Copy PR link",
      "Add note…",
      "Close tab",
      "Mark unread",
    ]);
    fireEvent.click(within(sheet).getByRole("menuitem", { name: "Copy branch name" }));
    await flush();
    expect(writeText).toHaveBeenCalledWith("branch-1199");
    expect(queryInput()).toBeNull();
  });

  it("stays open after Close tab from the sheet, the row marked closed", () => {
    renderDeck({ phone: true });
    openFromBar();
    type("1199");
    fireEvent.click(within(sheetFor(/r#1199/)).getByRole("menuitem", { name: "Close tab" }));
    expect(stored().closed).toHaveProperty("CCP-401");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(within(screen.getByRole("option", { name: /r#1199/ })).getByText("closed")).toBeTruthy();
  });

  it("drops Open PR (modal) for an outside PR, whose Open PR already opens it", () => {
    renderDeck({ phone: true });
    openFromBar();
    type("https://github.com/x/other/pull/77");
    const sheet = sheetFor(/other#77/);
    expect(
      within(sheet)
        .getAllByRole("menuitem")
        .map((m) => m.textContent),
    ).toEqual(["Open PR", "Open on GitHub", "Copy PR link"]);
  });
});

describe("CommandPalette", () => {
  const mention = (i: number): MentionItem => ({
    id: `m${i}`,
    source: "GitHub",
    who: `user${i}`,
    ticketKey: null,
    where: `other#${i}`,
    snippet: `comment ${i}`,
    at: new Date(Date.UTC(2026, 9, 1, i)).toISOString(),
    url: `https://github.com/x/other/pull/${i}#c${i}`,
  });
  const deck = (unmatched: MentionItem[]): DeckData =>
    ({
      current: [],
      merged: [],
      open: [],
      closed: [],
      unmatched,
      counts: { tickets: 0, current: 0, unseen: 0 },
    }) as DeckData;

  it("caps unmatched mentions to the newest few and opens one on ⏎", async () => {
    const onOpenMention = vi.fn();
    const mentions = Array.from({ length: UNMATCHED_CAP + 3 }, (_, i) => mention(i));
    render(
      <CommandPalette
        show
        onHide={() => {}}
        deck={deck(mentions)}
        commands={[]}
        onAction={vi.fn()}
        onOpenMention={onOpenMention}
      />,
    );
    const rows = within(
      screen.getByRole("group", { name: "Updated since you looked" }),
    ).getAllByRole("option");
    expect(rows).toHaveLength(UNMATCHED_CAP);
    expect(rows[0].textContent).toContain(`user${UNMATCHED_CAP + 2}`);
    fireEvent.keyDown(input(), { key: "Enter" });
    // Closing actions wait for the parent to hide the palette.
    expect(onOpenMention).not.toHaveBeenCalled();
  });

  it("offers Open comment for a mention in the tray", () => {
    render(
      <CommandPalette
        show
        onHide={() => {}}
        deck={deck([mention(1)])}
        commands={[]}
        onAction={vi.fn()}
        onOpenMention={vi.fn()}
      />,
    );
    const actions = within(screen.getByRole("listbox", { name: "Actions" })).getAllByRole("option");
    expect(actions.map((a) => a.textContent)).toEqual(["Open comment⏎"]);
  });

  it("offers only read-only actions for a Merged recently tab", () => {
    const shipped = pr(42, "Ship thing", "2026-10-10T10:00:00Z", {
      merged_at: "2026-10-14T09:00:00Z",
    });
    const tab = {
      id: "merged:CCP-9",
      key: "CCP-9",
      title: "Summary",
      prs: [{ pr: shipped, current: false }],
      todos: [],
      noteItem: null,
    } as unknown as DeckTicket;
    render(
      <CommandPalette
        show
        onHide={() => {}}
        deck={{ ...deck([]), merged: [tab] }}
        commands={[]}
        onAction={vi.fn()}
        onOpenMention={vi.fn()}
      />,
    );
    type("ship");
    const actions = within(screen.getByRole("listbox", { name: "Actions" })).getAllByRole("option");
    expect(actions.map((a) => a.textContent)).toEqual([
      "Jump to card⏎",
      "Open PR (modal)⌥⏎",
      "Open on GitHub⌘⏎",
      "Copy branch name⌘B",
      "Copy PR link⌘L",
    ]);
  });

  it("has no ⋯ on a phone for a row with one action", () => {
    render(
      <CommandPalette
        phone
        show
        onHide={() => {}}
        deck={deck([mention(1)])}
        commands={[]}
        onAction={vi.fn()}
        onOpenMention={vi.fn()}
      />,
    );
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
    type("CCP-999");
    expect(screen.getByRole("option", { name: /CCP-999/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  });

  it("fits a phone's palette above the on-screen keyboard", () => {
    const listeners = new Set<() => void>();
    const viewport = {
      height: 400,
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    };
    Object.defineProperty(window, "visualViewport", { value: viewport, configurable: true });
    try {
      render(
        <CommandPalette
          phone
          show
          onHide={() => {}}
          deck={deck([])}
          commands={[]}
          onAction={vi.fn()}
          onOpenMention={vi.fn()}
        />,
      );
      const body = document.querySelector<HTMLElement>(".deck-palette-body")!;
      expect(body.style.maxHeight).toBe("400px");
      viewport.height = 300;
      act(() => listeners.forEach((fn) => fn()));
      expect(body.style.maxHeight).toBe("300px");
    } finally {
      delete (window as { visualViewport?: unknown }).visualViewport;
    }
  });

  it("says when nothing is new or nothing matches", () => {
    render(
      <CommandPalette
        show
        onHide={() => {}}
        deck={deck([])}
        commands={[]}
        onAction={vi.fn()}
        onOpenMention={vi.fn()}
      />,
    );
    expect(screen.getByText("Nothing new since you looked")).toBeTruthy();
    type("zzz");
    expect(screen.getByText("No matches")).toBeTruthy();
  });
});
