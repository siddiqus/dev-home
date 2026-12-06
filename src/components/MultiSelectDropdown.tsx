import React, { useState, useEffect, useRef, useMemo } from "react";
import Form from "react-bootstrap/Form";
import Spinner from "react-bootstrap/Spinner";
import { IconSearch, IconX, IconCheck } from "@tabler/icons-react";
import { DropdownItem, bySection, itemMatches } from "./SearchableDropdown";
import { Avatar } from "./primitives/Avatar";
import "./MultiSelectDropdown.css";

interface MultiSelectDropdownProps {
  items: DropdownItem[];
  values: string[];
  onChange: (values: string[]) => void;
  placeholder: string;
  allLabel: string;
  width?: number | string;
  /** Trigger height; 30 matches an inline-control SegmentedTabs beside it. */
  height?: number;
  loading?: boolean;
  /** Icon shown at the left of the trigger. Defaults to a search icon. */
  triggerIcon?: React.ReactNode;
  /** The trigger's text for the current picks, in place of "label" / "N items". */
  selectionLabel?: string | null;
}

export const MultiSelectDropdown: React.FC<MultiSelectDropdownProps> = ({
  items,
  values,
  onChange,
  placeholder,
  allLabel,
  width = 240,
  height = 28,
  loading = false,
  triggerIcon = <IconSearch size={14} style={{ opacity: 0.5, flexShrink: 0 }} />,
  selectionLabel,
}) => {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  // Index of the keyboard-highlighted option. 0 is the "All" row; items follow
  // at 1..filtered.length, matching the render order below.
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const selectedSet = useMemo(() => new Set(values), [values]);

  const filtered = useMemo(() => {
    const base = search ? items.filter((item) => itemMatches(item, search)) : items;
    const selected = base.filter((item) => selectedSet.has(item.value));
    const unselected = base.filter((item) => !selectedSet.has(item.value));
    // Picks sit at the top of the list in their own block, then the rest by section.
    return [...bySection(selected, items), ...bySection(unselected, items)];
  }, [items, search, selectedSet]);

  // Picks come first in `filtered`. In a sectioned list they get a "Selected" header
  // above them; the rest keep their section headers.
  const selectedCount = useMemo(
    () => filtered.filter((item) => selectedSet.has(item.value)).length,
    [filtered, selectedSet],
  );
  const sectioned = useMemo(() => items.some((item) => item.group), [items]);

  const groupHeader = (i: number): string | undefined => {
    if (!sectioned) return undefined;
    if (selectedCount > 0 && i === 0) return "Selected";
    if (i < selectedCount) return undefined;
    const group = filtered[i].group;
    return i === selectedCount || group !== filtered[i - 1]?.group ? group : undefined;
  };

  // Derive a noun from allLabel for count display (e.g., "All authors" -> "authors")
  const noun = useMemo(() => {
    const parts = allLabel.split(" ");
    return parts.length > 1 ? parts.slice(1).join(" ") : allLabel;
  }, [allLabel]);

  const triggerLabel = useMemo(() => {
    if (values.length === 0) return allLabel;
    if (selectionLabel) return selectionLabel;
    if (values.length === 1) {
      const item = items.find((i) => i.value === values[0]);
      return item ? item.label : values[0];
    }
    return `${values.length} ${noun}`;
  }, [items, values, allLabel, noun, selectionLabel]);

  // Build tooltip lines listing all selected item labels
  const selectedLabels = useMemo(() => {
    if (values.length <= 1) return [];
    const itemMap = new Map(items.map((i) => [i.value, i.label]));
    return values.map((v) => itemMap.get(v) || v);
  }, [items, values]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setSearch("");
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const handleToggle = (val: string) => {
    if (selectedSet.has(val)) {
      onChange(values.filter((v) => v !== val));
    } else {
      onChange([...values, val]);
    }
  };

  const handleClearAll = () => {
    onChange([]);
    setSearch("");
  };

  const openDropdown = () => {
    setOpen(true);
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  // Reset the highlight to the top whenever the list changes (open/close, typing)
  // so arrow navigation always starts from a predictable spot.
  useEffect(() => {
    setHighlightedIndex(0);
  }, [search, open]);

  // Keep the highlighted option scrolled into view as the user arrows through.
  useEffect(() => {
    if (!open) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${highlightedIndex}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [highlightedIndex, open]);

  // Arrow keys move the highlight, Enter activates it, Escape closes. Total option
  // count is the "All" row plus the filtered items.
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (loading) return;
    const total = filtered.length + 1;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightedIndex((i) => (i + 1) % total);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightedIndex((i) => (i - 1 + total) % total);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (highlightedIndex === 0) {
        handleClearAll();
      } else {
        const item = filtered[highlightedIndex - 1];
        if (item) handleToggle(item.value);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      setSearch("");
      inputRef.current?.blur();
    }
  };

  return (
    <div ref={containerRef} style={{ position: "relative", width }}>
      <div
        className="d-flex align-items-center"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        tabIndex={0}
        style={{
          border: "1px solid var(--color-border)",
          borderRadius: 6,
          padding: "0 8px",
          height,
          fontSize: "0.8125rem",
          cursor: "pointer",
          background: "var(--color-bg-input)",
        }}
        onClick={() => {
          if (open) {
            setOpen(false);
          } else {
            openDropdown();
          }
        }}
        onKeyDown={(e) => {
          if (!open && (e.key === "Enter" || e.key === " " || e.key === "ArrowDown")) {
            e.preventDefault();
            openDropdown();
          }
        }}
      >
        {triggerIcon}
        {open ? (
          <Form.Control
            ref={inputRef}
            type="text"
            size="sm"
            placeholder={placeholder}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={handleKeyDown}
            style={{
              border: "none",
              boxShadow: "none",
              padding: "2px 6px",
              fontSize: "0.8125rem",
              background: "transparent",
            }}
          />
        ) : (
          <span className="text-truncate" style={{ padding: "3px 6px", flex: 1 }}>
            {triggerLabel}
          </span>
        )}
        {values.length > 1 && (
          <span className="multi-select-count-wrapper">
            <span className="multi-select-count">{values.length}</span>
            <span className="multi-select-tooltip">
              {/* Labels can repeat (e.g. two repos with the same name). */}
              {selectedLabels.map((label, i) => (
                <span key={`${i}:${label}`} className="multi-select-tooltip-item">
                  {label}
                </span>
              ))}
            </span>
          </span>
        )}
        {values.length > 0 && (
          <IconX
            size={14}
            style={{ opacity: 0.5, flexShrink: 0, cursor: "pointer" }}
            onClick={(e) => {
              e.stopPropagation();
              handleClearAll();
              setOpen(false);
            }}
          />
        )}
      </div>

      {open && (
        <div
          ref={listRef}
          style={{
            position: "absolute",
            top: "100%",
            left: 0,
            right: 0,
            zIndex: 1000,
            marginTop: 4,
            border: "1px solid var(--color-border)",
            borderRadius: 6,
            background: "var(--color-bg-panel)",
            boxShadow: "0 4px 12px rgba(0,0,0,0.15)",
            maxHeight: 240,
            overflowY: "auto",
          }}
        >
          {loading ? (
            <div className="d-flex justify-content-center align-items-center py-3">
              <Spinner animation="border" size="sm" variant="secondary" />
            </div>
          ) : (
            <>
              {/* "All" option -- clears selection */}
              <div
                data-index={0}
                className={`multi-select-item ${values.length === 0 ? "fw-bold" : ""} ${
                  highlightedIndex === 0 ? "multi-select-item--active" : ""
                }`}
                onMouseEnter={() => setHighlightedIndex(0)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  handleClearAll();
                }}
              >
                <span className="multi-select-check">
                  {values.length === 0 && <IconCheck size={14} />}
                </span>
                {allLabel}
              </div>

              {filtered.map((item, i) => {
                const header = groupHeader(i);
                return (
                  <React.Fragment key={item.value}>
                    {header && (
                      <div className="multi-select-group" role="presentation">
                        {header}
                      </div>
                    )}
                    <div
                      data-index={i + 1}
                      className={`multi-select-item ${selectedSet.has(item.value) ? "fw-bold" : ""} ${
                        highlightedIndex === i + 1 ? "multi-select-item--active" : ""
                      } ${item.count === 0 ? "multi-select-item--empty" : ""}`}
                      onMouseEnter={() => setHighlightedIndex(i + 1)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handleToggle(item.value);
                      }}
                    >
                      <span className="multi-select-check">
                        {selectedSet.has(item.value) && <IconCheck size={14} />}
                      </span>
                      {item.glyph ??
                        (item.icon && (
                          <Avatar
                            src={item.icon}
                            alt={item.label}
                            size="sm"
                            style={{ width: 18, height: 18 }}
                          />
                        ))}
                      {item.tag && (
                        <span className={`multi-select-tag multi-select-tag--${item.tag.tone}`}>
                          {item.tag.label}
                        </span>
                      )}
                      {/* Only a hinted label is wrapped (and truncated); others stay bare and wrap. */}
                      {item.hint ? (
                        <span className="multi-select-label">
                          {item.label}
                          <span className="dropdown-item-hint">{item.hint}</span>
                        </span>
                      ) : (
                        item.label
                      )}
                      {item.count !== undefined && (
                        <span className="multi-select-count-badge">{item.count}</span>
                      )}
                    </div>
                  </React.Fragment>
                );
              })}
              {filtered.length === 0 && (
                <div className="px-3 py-2 text-secondary-custom" style={{ fontSize: "0.8125rem" }}>
                  No matches
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};
