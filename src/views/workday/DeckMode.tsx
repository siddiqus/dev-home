import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Button from "react-bootstrap/Button";
import Offcanvas from "react-bootstrap/Offcanvas";
import {
  IconChevronLeft,
  IconChevronRight,
  IconListDetails,
  IconSearch,
} from "@tabler/icons-react";
import type { GitHubPR, Note } from "../../types";
import { useSwipe } from "../../hooks/useSwipe";
import { useWheelSwipe } from "../../hooks/useWheelSwipe";
import { useBackClose } from "../../hooks/useBackClose";
import { DeckCard } from "./DeckCard";
import { DeckRail } from "./DeckRail";
import { deckKind, type DeckJump } from "./deckJumps";
import { loopWindow, outgoingOffset, type SwipeDirection } from "./deckCarousel";
import type { DeckData, DeckPR, DeckTicket } from "./deckTypes";
import type { MentionItem } from "./types";
import { useDeckCarousel } from "./useDeckCarousel";

export type { SwipeDirection };

export interface DeckModeProps {
  deck: DeckData;
  selectedId: string | null;
  onSelect(id: string): void;
  selectedPrUrl: string | null;
  /** The selected card's PRs in their frozen per-visit order; defaults to the ticket's. */
  cardPRs?: DeckPR[];
  /** The selected card's Jira mention, held for the visit; defaults to the ticket's. */
  cardJiraMention?: MentionItem | null;
  onSelectPr(url: string): void;
  onOpen(pr: GitHubPR): void;
  jiraBaseUrl: string;
  now: Date;
  closedFolded?: boolean;
  onToggleClosed?(): void;
  onReopen?(id: string): void;
  onlyCurrent?: boolean;
  onOpenNote?(note: Note): void;
  /** The `.` note composer is open on the selected card. */
  composing?: boolean;
  onSaveNote?(text: string): Promise<void>;
  onCancelNote?(): void;
  onResolveNote?(note: Note): void;
  /** The selected card's merged PRs are unfolded (folded by default). */
  mergedOpen?: boolean;
  onToggleMerged?(): void;
  /** Direction of the selection change that produced this card; null = no motion. */
  swipe?: SwipeDirection | null;
  /**
   * The Prev / Next order the phone's carousel loops through (the rail, less
   * Merged recently); defaults to the selected card alone, with no neighbours.
   */
  stops?: DeckTicket[];
  /** Step to the previous / next stop, wrapping: the phone's bar, swipes and neighbour taps. */
  onPrev?(): void;
  onNext?(): void;
  /** First load with no data yet: rail and card skeletons (spec §5.13). */
  loading?: boolean;
  /** Every source has landed: until then the rail and the phone bar hide their counts. */
  countsReady?: boolean;
  /** Source error banner text for the top of the rail. */
  sourceError?: string | null;
  onRetry?(): void;
  /** Assigned not-started tickets, counted on the empty deck. */
  notStartedCount?: number;
  onShowClosed?(): void;
  onSwitchToStandup?(): void;
  /** The big ← previous / next → hint under the card; follows the key-hint toggle. */
  navHints?: boolean;
  /**
   * Phone layout: the carousel takes the full width and the rail opens as a
   * drawer from the left. A Prev / Next bar steps through the cards too.
   */
  phone?: PhoneDeck;
}

export interface PhoneDeck {
  railOpen: boolean;
  onRailOpenChange(open: boolean): void;
  /** The card's 1-based place among the Prev / Next stops, and how many there are. */
  position: number;
  total: number;
  /** The rail's length, for the drawer title and the deck bar's Tickets button. */
  tickets: number;
  /** The deck bar's jump chips: one per kind of card on the deck. */
  jumps: DeckJump[];
  /** Old-data callout for the bar's middle, ahead of the jump chips. */
  staleNote?: ReactNode;
  /** Something merged that the drawer hasn't shown yet: a purple dot on the Items button. */
  mergedNew?: boolean;
  /** Unseen activity on an item that isn't on the deck's card: a blue dot beside it. */
  activityNew?: boolean;
  /** The deck bar's last button: opens the ⌘K palette. */
  onFind(): void;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The Items button names what its dots stand for, so a screen reader gets it too. */
function railTriggerLabel({ activityNew, mergedNew }: PhoneDeck): string {
  const waiting = [activityNew && "new activity", mergedNew && "new merges"].filter(Boolean);
  return waiting.length > 0 ? `Show items, ${waiting.join(" and ")}` : "Show items";
}

/** Stands in for the deck while loading, so no cached tab shows under the skeletons. */
const LOADING_DECK: DeckData = {
  current: [],
  merged: [],
  open: [],
  closed: [],
  unmatched: [],
  counts: { tickets: 0, current: 0, unseen: 0 },
};

const noop = () => {};

/** The card on show, and a card that left the loop, kept beside it until the glide ends. */
interface Shown {
  id: string | null;
  ticket: DeckTicket | null;
  outgoing: { ticket: DeckTicket; offset: number } | null;
  /** Where the previous card sits on this card's track: the glide starts there. */
  from: number | null;
}

/**
 * Focus mode: the rail and one centred card with two ghost cards behind it
 * (spec §5.1). On a phone, the card is the centre of a looping carousel, its
 * neighbours shrunk and faded either side. WorkdayView owns selection and
 * keys; the carousel only reports where a swipe or a neighbour tap lands.
 */
export function DeckMode({
  deck,
  selectedId,
  onSelect,
  selectedPrUrl,
  cardPRs,
  cardJiraMention,
  onSelectPr,
  onOpen,
  jiraBaseUrl,
  now,
  closedFolded,
  onToggleClosed,
  onReopen,
  onlyCurrent,
  onOpenNote,
  composing,
  onSaveNote,
  onCancelNote,
  onResolveNote,
  mergedOpen,
  onToggleMerged,
  swipe = null,
  stops,
  onPrev,
  onNext,
  loading = false,
  countsReady = true,
  sourceError = null,
  onRetry,
  notStartedCount = 0,
  onShowClosed,
  onSwitchToStandup,
  navHints = false,
  phone,
}: DeckModeProps) {
  // Phone: swiping the drawer left closes it.
  const swipeDrawer = useSwipe((s) => {
    if (s === "left") phone?.onRailOpenChange(false);
  });
  useBackClose(!!phone?.railOpen, () => phone?.onRailOpenChange(false));
  const showCounts = countsReady && !loading;
  if (loading) {
    deck = LOADING_DECK;
    selectedId = null;
  }
  const found =
    [...deck.current, ...deck.merged, ...deck.open].find((t) => t.id === selectedId) ?? null;
  const ticket = found && {
    ...found,
    prs: cardPRs ?? found.prs,
    jiraMention: cardJiraMention ?? found.jiraMention,
  };
  const empty = !loading && deck.current.length === 0 && deck.open.length === 0;
  const loop = stops ?? (found ? [found] : []);

  // On a move, find where the previous card sits on the new track, so the
  // glide starts from it. A card that left the loop (a jump, a close) joins
  // the track on the side it leaves by, until the glide ends.
  const [shown, setShown] = useState<Shown>(() => ({
    id: found?.id ?? null,
    ticket: found,
    outgoing: null,
    from: null,
  }));
  if (shown.id !== (found?.id ?? null) || shown.ticket !== found) {
    let { outgoing, from } = shown;
    if (shown.id !== (found?.id ?? null)) {
      outgoing = null;
      from = null;
      if (swipe && shown.ticket && found) {
        from = outgoingOffset(loopWindow(loop, found), shown.ticket.id, swipe);
        if (from === null) {
          outgoing = { ticket: shown.ticket, offset: swipe === "next" ? -1 : 1 };
          from = outgoing.offset;
        }
      }
    }
    setShown({ id: found?.id ?? null, ticket: found, outgoing, from });
  }
  const slots = phone && ticket ? loopWindow(loop, ticket, shown.outgoing) : [];

  // A swipe that lands on a neighbour, or a tap on one, steps to it.
  const goTo = (offset: number) => {
    if (offset === 1) onNext?.();
    else if (offset === -1) onPrev?.();
    else {
      const slot = slots.find((s) => s.offset === offset);
      if (slot) onSelect(slot.ticket.id);
    }
  };
  const [track, setTrack] = useState<HTMLDivElement | null>(null);
  useDeckCarousel(track, {
    selectedId: found?.id ?? null,
    from: shown.from,
    onSettle: goTo,
    onGlideEnd: () => setShown((s) => (s.outgoing ? { ...s, outgoing: null } : s)),
  });
  // Desktop: a two-finger trackpad swipe on the card steps like ← / →. Off on
  // a phone, whose track scrolls itself, and while a note is being written.
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  useWheelSwipe(stage, (s) => (s === "left" ? onNext?.() : onPrev?.()), !phone && !composing);
  const rail = (select: (id: string) => void, reopen?: (id: string) => void) => (
    <DeckRail
      deck={deck}
      selectedId={selectedId}
      onSelect={select}
      closedFolded={closedFolded}
      onToggleClosed={onToggleClosed}
      onReopen={reopen}
      onlyCurrent={onlyCurrent}
      loading={loading}
      showCounts={showCounts}
      sourceError={sourceError}
      onRetry={onRetry}
    />
  );
  const card = ticket && (
    <DeckCard
      ticket={ticket}
      selectedPrUrl={selectedPrUrl}
      onSelectPr={onSelectPr}
      onOpen={onOpen}
      jiraBaseUrl={jiraBaseUrl}
      now={now}
      onOpenNote={onOpenNote}
      composing={composing}
      onSaveNote={onSaveNote}
      onCancelNote={onCancelNote}
      onResolveNote={onResolveNote}
      mergedOpen={mergedOpen}
      onToggleMerged={onToggleMerged}
    />
  );
  // In the drawer, a pick (or a reopen) is a jump: the drawer closes on it.
  const closeAfter = (fn: (id: string) => void) => (id: string) => {
    fn(id);
    phone?.onRailOpenChange(false);
  };
  return (
    <div className={`deck-mode${phone ? " deck-mode--phone" : ""}`} data-testid="deck-mode">
      {phone ? (
        <Offcanvas
          show={phone.railOpen}
          onHide={() => phone.onRailOpenChange(false)}
          placement="start"
          className="deck-rail-drawer"
          aria-labelledby="deck-rail-drawer-title"
        >
          <Offcanvas.Header closeButton>
            <Offcanvas.Title id="deck-rail-drawer-title">All Items</Offcanvas.Title>
          </Offcanvas.Header>
          <Offcanvas.Body {...swipeDrawer}>
            {rail(closeAfter(onSelect), onReopen && closeAfter(onReopen))}
          </Offcanvas.Body>
        </Offcanvas>
      ) : (
        rail(onSelect, onReopen)
      )}
      {phone && (
        // Above the carousel, which doesn't scroll (each card does), so it stays put.
        <div className="deck-phone-bar" data-testid="deck-phone-bar">
          <button
            type="button"
            className="deck-rail-trigger"
            aria-label={railTriggerLabel(phone)}
            aria-expanded={phone.railOpen}
            onClick={() => phone.onRailOpenChange(true)}
          >
            <IconListDetails size={14} aria-hidden="true" />
            <span className="deck-rail-trigger-label">All Items</span>
            {(phone.activityNew || phone.mergedNew) && (
              // Same two dots the rail's rows carry, so the button says what's
              // waiting inside: blue for new activity, purple for new merges.
              <span className="deck-rail-trigger-dots" aria-hidden="true">
                {phone.activityNew && <span className="deck-rail-trigger-dot" />}
                {phone.mergedNew && (
                  <span className="deck-rail-trigger-dot deck-rail-trigger-dot--merged" />
                )}
              </span>
            )}
          </button>
          <div className="deck-phone-mid">
            {phone.staleNote}
            {showCounts && phone.jumps.length > 0 && (
              // A tap goes to the kind's first card, as a pick from the drawer does;
              // the chip of the card on show is tinted, so the bar says where you are.
              <div className="deck-phone-jumps" role="group" aria-label="Jump to">
                {phone.jumps.map((j) => {
                  const on = ticket !== null && deckKind(ticket) === j.kind;
                  return (
                    <button
                      key={j.kind}
                      type="button"
                      className={`deck-jump${on ? " deck-jump--on" : ""}`}
                      aria-current={on || undefined}
                      onClick={() => onSelect(j.firstId)}
                    >
                      {j.label} <span className="deck-jump-count">{j.count}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <button
            type="button"
            className="deck-rail-trigger deck-phone-find"
            aria-label="Find and act"
            onClick={phone.onFind}
          >
            <IconSearch size={14} aria-hidden="true" />
          </button>
        </div>
      )}
      <div ref={setStage} className="deck-stage">
        {loading && (
          <div className="deck-column" data-testid="deck-card-skeleton" aria-hidden="true">
            <div className="deck-card deck-card--skeleton">
              <span className="deck-skeleton deck-skeleton--title" />
              <span className="deck-skeleton deck-skeleton--sub" />
              <span className="deck-skeleton deck-skeleton--pr" />
              <span className="deck-skeleton deck-skeleton--pr" />
            </div>
          </div>
        )}
        {empty && (
          <div className="deck-empty">
            <p className="deck-empty-title">
              {/* A source is down: the deck may be empty only because data is missing. */}
              {sourceError ? "Nothing to show" : "Nothing open. Nice."}
            </p>
            <p className="deck-empty-counts">
              {plural(deck.closed.length, "closed tab")} ·{" "}
              {plural(notStartedCount, "assigned ticket")} not started
            </p>
            <p className="deck-empty-links">
              {onShowClosed && deck.closed.length > 0 && (
                <button type="button" className="deck-link" onClick={onShowClosed}>
                  Show closed
                </button>
              )}
              {onSwitchToStandup && (
                <button type="button" className="deck-link" onClick={onSwitchToStandup}>
                  Switch to Standup
                </button>
              )}
            </p>
          </div>
        )}
        {ticket && !phone && (
          // Keyed on the ticket so each new selection restarts the swipe from scratch.
          <div key={ticket.id} className="deck-column" data-swipe={swipe ?? undefined}>
            {swipe && <div className="deck-swipe-out" aria-hidden="true" />}
            <div className="deck-ghost deck-ghost--back" aria-hidden="true" />
            <div className="deck-ghost deck-ghost--mid" aria-hidden="true" />
            {card}
          </div>
        )}
        {ticket && phone && (
          // Sideways swiping is off while a note is being written, so a swipe
          // on the text box can't carry the card away.
          <div
            ref={setTrack}
            className={`deck-track${composing ? " deck-track--locked" : ""}`}
            data-testid="deck-track"
            data-swipe={swipe ?? undefined}
          >
            {slots.map((slot) =>
              slot.offset === 0 ? (
                <div key={slot.key} className="deck-slide" data-offset={0}>
                  <div className="deck-slide-card">{card}</div>
                </div>
              ) : (
                // A neighbour is a picture of its card: inert inside, a tap on it steps there.
                <div
                  key={slot.key}
                  className="deck-slide deck-slide--peek"
                  data-offset={slot.offset}
                  onClick={() => goTo(slot.offset)}
                >
                  <div className="deck-slide-card" aria-hidden="true" {...{ inert: "" }}>
                    <DeckCard
                      ticket={slot.ticket}
                      selectedPrUrl={null}
                      onSelectPr={noop}
                      onOpen={noop}
                      jiraBaseUrl={jiraBaseUrl}
                      now={now}
                    />
                  </div>
                </div>
              ),
            )}
          </div>
        )}
        {ticket && navHints && !phone && (
          <div className="deck-nav-hint" data-testid="deck-nav-hint" aria-hidden="true">
            <span>
              <kbd>←</kbd> previous
            </span>
            <span>
              next <kbd>→</kbd>
            </span>
          </div>
        )}
      </div>
      {phone &&
        ticket &&
        // Fixed to the viewport from <body>: inside the page, the tab's fade-in
        // transform would anchor it to the page instead.
        createPortal(
          <div className="deck-phone-nav">
            <Button variant="outline-secondary" aria-label="Previous ticket" onClick={onPrev}>
              <IconChevronLeft size={14} aria-hidden="true" /> Prev
            </Button>
            <span className="deck-phone-position">
              {phone.position} / {phone.total}
            </span>
            <Button variant="outline-secondary" aria-label="Next ticket" onClick={onNext}>
              Next <IconChevronRight size={14} aria-hidden="true" />
            </Button>
          </div>,
          document.body,
        )}
    </div>
  );
}
