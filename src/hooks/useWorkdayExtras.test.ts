import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { GitHubPR, JiraIssue } from "../types";

vi.mock("../services/workday", async (orig) => ({
  ...(await orig<typeof import("../services/workday")>()),
  fetchWorkdayStable: vi.fn(),
  fetchWorkdaySince: vi.fn(),
}));

import { clearWorkdayCache, fetchWorkdaySince, fetchWorkdayStable } from "../services/workday";
import { SETTINGS_EVENT } from "../services/config";
import { useWorkdayExtras } from "./useWorkdayExtras";

const ok = <T>(data: T) => ({ data, error: null });
const since = new Date("2026-10-27T00:00:00Z");
const noneAssigned = { issues: [] as JiraIssue[], loaded: true, error: null };

beforeEach(() => {
  clearWorkdayCache();
  vi.mocked(fetchWorkdayStable).mockReset();
  vi.mocked(fetchWorkdaySince).mockReset();
  vi.mocked(fetchWorkdayStable).mockResolvedValue({
    ticketMerged: ok([]),
  });
  vi.mocked(fetchWorkdaySince).mockResolvedValue({
    doneTickets: ok([]),
    reviewed: ok([]),
  });
});

/** Mounts the hook and waits for both groups to land. */
async function mountLoaded(refreshKey: number) {
  const hook = renderHook(
    (key: number) =>
      useWorkdayExtras(true, since, key, { needsDone: true, assigned: noneAssigned }),
    {
      initialProps: refreshKey,
    },
  );
  await waitFor(() => {
    expect(hook.result.current.sprint.data).not.toBeNull();
    expect(hook.result.current.merged.data).not.toBeNull();
  });
  return hook;
}

describe("useWorkdayExtras", () => {
  it("shows the last load on a revisit within the polling interval, without refetching", async () => {
    (await mountLoaded(0)).unmount();

    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 5 * 60 * 1000);
    const { result } = renderHook(() =>
      useWorkdayExtras(true, since, 0, { needsDone: true, assigned: noneAssigned, pollKey: 4 }),
    );
    vi.restoreAllMocks();

    // Data on the very first render: no loading skeletons on the way back.
    expect(result.current.sprint.data).toEqual([]);
    expect(result.current.merged.data).toEqual([]);
    expect(result.current.updating).toBe(false);
    expect(fetchWorkdayStable).toHaveBeenCalledTimes(1);
    expect(fetchWorkdaySince).toHaveBeenCalledTimes(1);
  });

  it("shows an older load at once on a revisit, with its age, and refetches it quietly", async () => {
    (await mountLoaded(0)).unmount();
    const loadedAt = Date.now();

    const later = loadedAt + 3 * 60 * 60 * 1000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    let land!: (v: Awaited<ReturnType<typeof fetchWorkdayStable>>) => void;
    vi.mocked(fetchWorkdayStable).mockReturnValueOnce(new Promise((r) => (land = r)));
    const { result } = renderHook(() =>
      useWorkdayExtras(true, since, 0, { needsDone: false, assigned: noneAssigned }),
    );

    expect(result.current.merged.data).toEqual([]);
    expect(result.current.dataAt).toBeLessThanOrEqual(loadedAt);
    expect(result.current.updating).toBe(true);
    // The shared merged list is as old as the group, so it's skipped too.
    expect(vi.mocked(fetchWorkdayStable).mock.calls[1][2]).toEqual({ force: true });

    await act(async () => land({ ticketMerged: ok([]) }));
    expect(result.current.updating).toBe(false);
    expect(result.current.dataAt).toBe(later);
    vi.restoreAllMocks();
  });

  it("paints lists saved by an earlier session, labelled with their age, while they refetch", async () => {
    vi.mocked(fetchWorkdayStable).mockResolvedValueOnce({
      ticketMerged: ok([{ number: 7, merged_at: "2026-10-28T09:00:00Z" } as GitHubPR]),
    });
    (await mountLoaded(0)).unmount();
    const savedAt = Date.now();
    // A new session: the in-memory groups are gone, the saved ones aren't.
    window.dispatchEvent(new Event(SETTINGS_EVENT));

    let land!: (v: Awaited<ReturnType<typeof fetchWorkdayStable>>) => void;
    vi.mocked(fetchWorkdayStable).mockReturnValueOnce(new Promise((r) => (land = r)));
    const { result } = renderHook(() =>
      useWorkdayExtras(true, since, 0, { needsDone: false, assigned: noneAssigned }),
    );
    expect(result.current.merged.data?.map((p) => p.number)).toEqual([7]);
    expect(result.current.dataAt).toBeLessThanOrEqual(savedAt);
    expect(result.current.updating).toBe(true);

    // A failed refetch keeps the saved list, and its age.
    await act(async () => land({ ticketMerged: { data: null, error: "gh down" } }));
    expect(result.current.merged.data?.map((p) => p.number)).toEqual([7]);
    expect(result.current.dataAt).toBeLessThanOrEqual(savedAt);
    expect(result.current.updating).toBe(false);
  });

  it("refetches quietly when the polling interval fires while mounted", async () => {
    const hook = renderHook(
      (pollKey: number) =>
        useWorkdayExtras(true, since, 0, { needsDone: true, assigned: noneAssigned, pollKey }),
      { initialProps: 0 },
    );
    await waitFor(() => expect(hook.result.current.doneTickets.data).toEqual([]));

    let land!: (v: Awaited<ReturnType<typeof fetchWorkdaySince>>) => void;
    vi.mocked(fetchWorkdaySince).mockReturnValueOnce(new Promise((r) => (land = r)));
    vi.mocked(fetchWorkdayStable).mockResolvedValueOnce({
      ticketMerged: ok([{ number: 7, merged_at: "2026-10-28T09:00:00Z" } as GitHubPR]),
    });
    hook.rerender(1);

    // The merged list skips the shared cache, and the done lists stay up meanwhile.
    expect(vi.mocked(fetchWorkdayStable).mock.calls[1][2]).toEqual({ force: true });
    expect(hook.result.current.doneTickets.data).toEqual([]);
    await waitFor(() => expect(hook.result.current.merged.data?.map((p) => p.number)).toEqual([7]));
    await act(async () => land({ doneTickets: ok([]), reviewed: ok([]) }));
    expect(fetchWorkdaySince).toHaveBeenCalledTimes(2);
  });

  it("keeps what's on screen when a polling refetch fails", async () => {
    const hook = renderHook(
      (pollKey: number) =>
        useWorkdayExtras(true, since, 0, { needsDone: false, assigned: noneAssigned, pollKey }),
      { initialProps: 0 },
    );
    await waitFor(() => expect(hook.result.current.ticketMerged.data).toEqual([]));
    vi.mocked(fetchWorkdayStable).mockResolvedValueOnce({
      ticketMerged: { data: null, error: "gh down" },
    });
    hook.rerender(1);
    await waitFor(() => expect(fetchWorkdayStable).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(hook.result.current.ticketMerged).toEqual(ok([]));
  });

  it("refetches when refreshKey bumps while mounted", async () => {
    const { rerender } = await mountLoaded(0);
    rerender(1);
    await waitFor(() => expect(fetchWorkdayStable).toHaveBeenCalledTimes(2));
    expect(fetchWorkdaySince).toHaveBeenCalledTimes(2);
  });

  it("refetches on a revisit after a refresh elsewhere, e.g. a merge from My PRs", async () => {
    (await mountLoaded(0)).unmount();
    renderHook(() => useWorkdayExtras(true, since, 1, { needsDone: true }));
    await waitFor(() => expect(fetchWorkdayStable).toHaveBeenCalledTimes(2));
    expect(fetchWorkdaySince).toHaveBeenCalledTimes(2);
  });

  it("derives Merged recently from the ticket list by since, with no request of its own", async () => {
    vi.mocked(fetchWorkdayStable).mockResolvedValue({
      ticketMerged: ok([
        { number: 1, merged_at: "2026-10-28T09:00:00Z" },
        { number: 2, merged_at: "2026-10-20T09:00:00Z" },
      ] as GitHubPR[]),
    });
    const { result, rerender } = renderHook(
      (s: Date) => useWorkdayExtras(true, s, 0, { needsDone: true, assigned: noneAssigned }),
      {
        initialProps: since,
      },
    );
    await waitFor(() => expect(result.current.merged.data?.map((p) => p.number)).toEqual([1]));
    rerender(new Date("2026-10-19T00:00:00Z"));
    expect(result.current.merged.data?.map((p) => p.number)).toEqual([1, 2]);
    expect(fetchWorkdayStable).toHaveBeenCalledTimes(1);
  });

  it("swaps a PR refreshed from its modal into the merged list, kept for the next visit", async () => {
    const url = "https://github.com/o/r/pull/1";
    vi.mocked(fetchWorkdayStable).mockResolvedValue({
      ticketMerged: ok([
        { number: 1, html_url: url, title: "old", merged_at: "2026-10-28T09:00:00Z" },
      ] as GitHubPR[]),
    });
    const hook = await mountLoaded(0);
    const fresh = { number: 1, html_url: url, title: "new", merged_at: "2026-10-28T09:00:00Z" };
    act(() => hook.result.current.patchMerged(fresh as GitHubPR));
    expect(hook.result.current.ticketMerged.data?.[0].title).toBe("new");
    hook.unmount();

    const { result } = renderHook(() => useWorkdayExtras(true, since, 0, { needsDone: true }));
    expect(result.current.ticketMerged.data?.[0].title).toBe("new");
    expect(fetchWorkdayStable).toHaveBeenCalledTimes(1);
  });

  it("leaves the done-since parts unfetched while Focus or List is showing", async () => {
    const { result } = renderHook(() =>
      useWorkdayExtras(true, since, 0, { needsDone: false, assigned: noneAssigned }),
    );
    await waitFor(() => expect(result.current.ticketMerged.data).not.toBeNull());
    expect(fetchWorkdaySince).not.toHaveBeenCalled();
    expect(result.current.doneTickets).toEqual({ data: null, error: null });
  });

  it("fetches the done-since parts once Standup opens", async () => {
    const { result, rerender } = renderHook(
      (needsDone: boolean) =>
        useWorkdayExtras(true, since, 0, { needsDone, assigned: noneAssigned }),
      { initialProps: false },
    );
    await waitFor(() => expect(result.current.ticketMerged.data).not.toBeNull());
    rerender(true);
    await waitFor(() => expect(result.current.doneTickets.data).toEqual([]));
    expect(fetchWorkdaySince).toHaveBeenCalledTimes(1);
  });

  it("splits sprint and off-sprint from the assigned list instead of fetching them", () => {
    const assigned = {
      issues: [
        {
          key: "CCP-1",
          summary: "One",
          status: { name: "To Do", statusCategory: { key: "new", colorName: "" } },
          updated: new Date().toISOString(),
          openSprint: "Sprint 42",
        } as JiraIssue,
      ],
      loaded: true,
      error: null,
    };
    const { result } = renderHook(() =>
      useWorkdayExtras(true, since, 0, { needsDone: false, assigned }),
    );
    expect(result.current.sprint.data?.map((t) => t.key)).toEqual(["CCP-1"]);
    expect(result.current.offSprint.data).toEqual([]);
  });
});
