import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LastUpdated } from "./LastUpdated";

describe("LastUpdated", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-02T12:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("says how long ago the data was synced", () => {
    render(<LastUpdated at="2026-11-02T11:55:00Z" />);
    expect(screen.getByText("Last updated 5m ago")).toBeInTheDocument();
  });

  it("keeps the label current as time passes", () => {
    render(<LastUpdated at="2026-11-02T11:59:30Z" />);
    expect(screen.getByText("Last updated just now")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(2 * 60_000);
    });
    expect(screen.getByText("Last updated 2m ago")).toBeInTheDocument();
  });

  it("shows the exact time on hover", () => {
    render(<LastUpdated at="2026-11-02T11:55:00Z" />);
    const time = new Date("2026-11-02T11:55:00Z").toLocaleString();
    expect(screen.getByText("Last updated 5m ago")).toHaveAttribute(
      "title",
      `Last updated ${time}`,
    );
  });

  it("says it's updating while a refresh is in flight", () => {
    render(<LastUpdated at="2026-11-02T11:55:00Z" updating />);
    expect(screen.getByText("Updating…")).toBeInTheDocument();
    expect(screen.queryByText(/Last updated/)).not.toBeInTheDocument();
  });

  it("renders nothing with no timestamp and no refresh", () => {
    const { container } = render(<LastUpdated at={undefined} />);
    expect(container).toBeEmptyDOMElement();
  });

  describe("with staleAfterMs", () => {
    const TEN_MIN = 10 * 60_000;

    it("calls out data older than the threshold with its age, even while updating", () => {
      render(<LastUpdated at="2026-11-02T10:00:00Z" staleAfterMs={TEN_MIN} updating />);
      expect(screen.getByRole("status")).toHaveTextContent("Data from 2h ago · updating…");
    });

    it("keeps calling it out once the refresh ends without fresh data", () => {
      render(<LastUpdated at="2026-11-02T10:00:00Z" staleAfterMs={TEN_MIN} />);
      expect(screen.getByRole("status")).toHaveTextContent("Data from 2h ago");
      expect(screen.queryByText(/updating/)).not.toBeInTheDocument();
    });

    it("turns stale as time passes without a refresh", () => {
      render(<LastUpdated at="2026-11-02T11:55:00Z" staleAfterMs={TEN_MIN} />);
      expect(screen.getByText("Last updated 5m ago")).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(6 * 60_000);
      });
      expect(screen.getByRole("status")).toHaveTextContent("Data from 11m ago");
    });

    it("shows the usual labels for recent data", () => {
      render(<LastUpdated at="2026-11-02T11:55:00Z" staleAfterMs={TEN_MIN} updating />);
      expect(screen.getByText("Updating…")).toBeInTheDocument();
    });

    it("shows nothing for recent data when staleOnly", () => {
      const { container } = render(
        <LastUpdated at="2026-11-02T11:55:00Z" staleAfterMs={TEN_MIN} staleOnly />,
      );
      expect(container).toBeEmptyDOMElement();
    });
  });
});
