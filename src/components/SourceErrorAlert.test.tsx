import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitForElementToBeRemoved } from "@testing-library/react";
import { SourceErrorAlert } from "./SourceErrorAlert";
import type { SourceFailure } from "../hooks/useDashboard";

const prs: SourceFailure = {
  source: "openPRs",
  message: "GitHub PRs: couldn't reach the server — check your connection, then retry",
};
const jira: SourceFailure = { source: "jiraIssues", message: "JIRA Issues: Bad credentials" };

const renderAlert = (failures: SourceFailure[], onRetry = vi.fn()) => {
  const view = render(<SourceErrorAlert failures={failures} onRetry={onRetry} />);
  return {
    ...view,
    onRetry,
    rerender: (next: SourceFailure[]) =>
      view.rerender(<SourceErrorAlert failures={next} onRetry={onRetry} />),
  };
};

describe("SourceErrorAlert", () => {
  it("renders nothing when no source has failed", () => {
    const { container } = renderAlert([]);
    expect(container).toBeEmptyDOMElement();
  });

  it("lists a line per failed source", () => {
    renderAlert([prs, jira]);
    expect(screen.getByText("Some data failed to load")).toBeInTheDocument();
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      prs.message,
      jira.message,
    ]);
  });

  it("retries only the sources that failed", () => {
    const { onRetry } = renderAlert([prs, jira]);
    fireEvent.click(screen.getByRole("button", { name: /Retry/ }));
    expect(onRetry).toHaveBeenCalledWith(["openPRs", "jiraIssues"]);
  });

  it("shows the retry as in progress until the sources report back", () => {
    const { rerender } = renderAlert([prs]);
    fireEvent.click(screen.getByRole("button", { name: /Retry/ }));
    expect(screen.getByRole("button", { name: /Retrying/ })).toBeDisabled();

    // Same failure, freshly published: the retry failed too, so offer another.
    rerender([{ ...prs }]);
    expect(screen.getByRole("button", { name: /^Retry/ })).toBeEnabled();
  });

  /** Dismiss the banner and let the fade finish. */
  const dismiss = () =>
    waitForElementToBeRemoved(() => {
      fireEvent.click(screen.getByRole("button", { name: "Close alert" }));
      return screen.queryByText("Some data failed to load");
    });

  it("stays dismissed while the same failure stands", async () => {
    const { rerender } = renderAlert([prs]);
    await dismiss();

    rerender([{ ...prs }]);
    expect(screen.queryByText("Some data failed to load")).not.toBeInTheDocument();
  });

  it("comes back for a different failure after a dismissal", async () => {
    const { rerender } = renderAlert([prs]);
    await dismiss();

    // Another source goes down.
    rerender([prs, jira]);
    expect(screen.getByText("Some data failed to load")).toBeInTheDocument();

    // And so does the same source failing a different way.
    await dismiss();
    rerender([{ ...prs, message: "GitHub PRs: API rate limit reached — retry in 4 min" }]);
    expect(screen.getByText("Some data failed to load")).toBeInTheDocument();
  });
});
