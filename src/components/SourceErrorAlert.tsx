import { useEffect, useState } from "react";
import Alert from "react-bootstrap/Alert";
import Button from "react-bootstrap/Button";
import { IconRefresh } from "@tabler/icons-react";
import type { DataSource } from "../config/tabData";
import type { SourceFailure } from "../hooks/useDashboard";

interface SourceErrorAlertProps {
  /** The sources that failed, one line each. Empty renders nothing. */
  failures: readonly SourceFailure[];
  /** Force-refetch just these sources. */
  onRetry(sources: DataSource[]): void;
}

/** Identity of the current failures: their sources and what each one says. */
function failureKey(failures: readonly SourceFailure[]): string {
  return failures.map((f) => `${f.source}: ${f.message}`).join("; ");
}

/**
 * The "Some data failed to load" banner. Each failed source gets a line and the
 * set gets one Retry, which refetches only those sources — the rest of the
 * dashboard is still good, and a full refresh would re-hit every service.
 *
 * Keyed on the failures: Alert tracks its own dismissed state, so without a
 * remount, dismissing one failure would silently swallow the next, different
 * one for the rest of the session.
 */
export function SourceErrorAlert({ failures, onRetry }: SourceErrorAlertProps) {
  if (failures.length === 0) return null;
  return <FailureAlert key={failureKey(failures)} failures={failures} onRetry={onRetry} />;
}

function FailureAlert({ failures, onRetry }: SourceErrorAlertProps) {
  const [retrying, setRetrying] = useState(false);
  // Each source publishes its failures afresh when a fetch settles, so a new
  // array means the retry has landed — as a success (this unmounts) or as the
  // same failure again (the button goes live for another try).
  useEffect(() => setRetrying(false), [failures]);

  return (
    <Alert variant="danger" className="small" dismissible>
      <Alert.Heading className="h6 mb-1" style={{ fontSize: "0.8125rem" }}>
        Some data failed to load
      </Alert.Heading>
      <ul className="mb-2 ps-3">
        {failures.map((f) => (
          <li key={f.source}>{f.message}</li>
        ))}
      </ul>
      <Button
        variant="outline-danger"
        size="sm"
        className="d-inline-flex align-items-center gap-1"
        disabled={retrying}
        onClick={() => {
          setRetrying(true);
          onRetry(failures.map((f) => f.source));
        }}
      >
        <IconRefresh size={14} aria-hidden="true" />
        {retrying ? "Retrying…" : "Retry"}
      </Button>
    </Alert>
  );
}
