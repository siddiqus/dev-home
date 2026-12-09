import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import type { GitHubPR } from "../types";
import { refreshPR } from "../services/github";
import { PRDetailModal } from "./PRDetailModal";

vi.mock("./DescriptionModal", () => ({
  DescriptionModal: (p: { dataAt?: string; onRefresh?: () => Promise<void> }) => (
    <div>
      <span data-testid="data-at">{p.dataAt ?? "none"}</span>
      <button onClick={() => void p.onRefresh?.()}>refresh</button>
    </div>
  ),
}));
vi.mock("../hooks/usePRBody", () => ({
  usePRBody: () => ({ body: "", loading: false, onImageError: vi.fn() }),
}));
vi.mock("../services/github", () => ({ refreshPR: vi.fn() }));

const pr = (o: Partial<GitHubPR> = {}) =>
  ({
    number: 1,
    title: "t",
    html_url: "https://github.com/o/r/pull/1",
    repo_full_name: "o/r",
    user: { login: "me", avatar_url: "" },
    head: { ref: "b" },
    created_at: "2026-12-01T00:00:00Z",
    ...o,
  }) as GitHubPR;

const OLD = "2026-12-09T09:00:00.000Z";
const NEWER = "2026-12-09T10:00:00.000Z";
const dataAt = () => screen.getByTestId("data-at").textContent;

describe("PRDetailModal data age", () => {
  it("keeps the age from when the PR opened while the rest of the data refreshes", () => {
    const open = pr();
    const { rerender } = render(<PRDetailModal pr={open} onHide={vi.fn()} dataAt={OLD} />);
    expect(dataAt()).toBe(OLD);
    rerender(<PRDetailModal pr={open} onHide={vi.fn()} dataAt={NEWER} />);
    expect(dataAt()).toBe(OLD);
    rerender(<PRDetailModal pr={pr()} onHide={vi.fn()} dataAt={NEWER} />);
    expect(dataAt()).toBe(NEWER);
  });

  it("dates the PR to the refresh once the modal refetches it", async () => {
    const fresh = pr({ title: "fresh" });
    vi.mocked(refreshPR).mockResolvedValue(fresh);
    let shown = pr();
    const onRefreshed = vi.fn((p: GitHubPR) => (shown = p));
    const { rerender } = render(
      <PRDetailModal pr={shown} onHide={vi.fn()} dataAt={OLD} onRefreshed={onRefreshed} />,
    );
    const before = Date.now();
    await act(async () => fireEvent.click(screen.getByText("refresh")));
    rerender(<PRDetailModal pr={shown} onHide={vi.fn()} dataAt={OLD} onRefreshed={onRefreshed} />);
    expect(shown).toBe(fresh);
    expect(new Date(dataAt()!).getTime()).toBeGreaterThanOrEqual(before);
  });
});
