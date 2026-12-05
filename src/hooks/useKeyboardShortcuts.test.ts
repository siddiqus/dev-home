import { describe, it, expect } from "vitest";
import { getShortcutTitle } from "./useKeyboardShortcuts";

describe("getShortcutTitle", () => {
  it("gives Workday the landing tab's 0, not W (Cmd/Ctrl+W closes the window)", () => {
    expect(getShortcutTitle("workday", "Workday")).toMatch(/\((⌘|Ctrl\+)0\)$/);
  });
});
