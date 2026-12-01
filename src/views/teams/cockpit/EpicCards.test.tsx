import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { EpicCards } from "./EpicCards";
import dashboardFixture from "../__fixtures__/dashboardFixture";

describe("EpicCards", () => {
  it("renders empty state when no epics", () => {
    render(<EpicCards epics={[]} />);
    expect(screen.getByText("No epics")).toBeInTheDocument();
  });

  it("opens the No epic bucket's tickets when its card is clicked", () => {
    const onOpenNoEpic = vi.fn();
    const onOpenRef = vi.fn();
    render(
      <EpicCards
        epics={dashboardFixture.epics}
        onOpenRef={onOpenRef}
        onOpenNoEpic={onOpenNoEpic}
      />,
    );
    fireEvent.click(screen.getByText("No epic"));
    expect(onOpenNoEpic).toHaveBeenCalledTimes(1);
    expect(onOpenRef).not.toHaveBeenCalled();
  });

  it("marks each real epic with the epic icon instead of a header", () => {
    render(<EpicCards epics={dashboardFixture.epics} />);
    expect(screen.queryByText(/Epics ·/i)).not.toBeInTheDocument();
    // Cockpit and Auth revamp; the No epic bucket's icon is decorative.
    expect(screen.getAllByRole("img", { name: "Epic" })).toHaveLength(2);
  });

  it("renders all epic names", () => {
    render(<EpicCards epics={dashboardFixture.epics} />);
    expect(screen.getByText("Cockpit")).toBeInTheDocument();
    expect(screen.getByText("Auth revamp")).toBeInTheDocument();
    expect(screen.getByText("No epic")).toBeInTheDocument();
  });

  it("renders the epic key alongside the name for real epics", () => {
    render(<EpicCards epics={dashboardFixture.epics} />);
    // Both the human-readable name and the Jira key are visible on the card.
    expect(screen.getByText("Cockpit")).toBeInTheDocument();
    expect(screen.getByText("PLAT-100")).toBeInTheDocument();
    expect(screen.getByText("Auth revamp")).toBeInTheDocument();
    expect(screen.getByText("PLAT-200")).toBeInTheDocument();
  });

  it("renders done/total progress labels", () => {
    render(<EpicCards epics={dashboardFixture.epics} />);
    // Cockpit: 3/8 done
    expect(screen.getByText("3/8 done")).toBeInTheDocument();
    // Auth revamp: 4/5 done
    expect(screen.getByText("4/5 done")).toBeInTheDocument();
    // No epic: 0/3 done
    expect(screen.getByText("0/3 done")).toBeInTheDocument();
  });

  it("renders stalled chip on Cockpit epic", () => {
    render(<EpicCards epics={dashboardFixture.epics} />);
    expect(screen.getByText("2 stalled")).toBeInTheDocument();
  });

  it("puts the stalled chip on the same row as the done label", () => {
    render(<EpicCards epics={dashboardFixture.epics} />);
    expect(screen.getByText("2 stalled").parentElement).toBe(
      screen.getByText("3/8 done").parentElement,
    );
  });

  it("does not render stalled chip on Auth revamp (0 stalled)", () => {
    render(<EpicCards epics={dashboardFixture.epics} />);
    const stalledChips = screen.queryAllByText(/stalled/i);
    // Only 2 stalled (Cockpit) and 1 stalled (No epic) should appear
    expect(stalledChips).toHaveLength(2);
  });

  it("renders No epic bucket with distinct styling", () => {
    render(<EpicCards epics={dashboardFixture.epics} />);
    // The "No epic" card has a specific title attribute
    const noEpicCard = screen.getByTitle("View the tickets without an epic");
    expect(noEpicCard).toHaveClass("epic-card--none");
  });

  it("calls onOpenRef with {kind:'issue', key} when clicking real epic", () => {
    const onOpenRef = vi.fn();
    render(<EpicCards epics={dashboardFixture.epics} onOpenRef={onOpenRef} />);

    const cockpitCard = screen.getByText("Cockpit");
    fireEvent.click(cockpitCard);

    expect(onOpenRef).toHaveBeenCalledWith({ kind: "issue", key: "PLAT-100" });
  });

  it("does not call onOpenRef when clicking No epic bucket", () => {
    const onOpenRef = vi.fn();
    render(<EpicCards epics={dashboardFixture.epics} onOpenRef={onOpenRef} />);

    const noEpicCard = screen.getByText("No epic");
    fireEvent.click(noEpicCard);

    expect(onOpenRef).not.toHaveBeenCalled();
  });
});
