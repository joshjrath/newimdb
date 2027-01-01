import { statusLabel, type WatchStatus } from "@/lib/domain/types";

/** The stored status in the kind's own words ("Playing", "Read"); the stored value never changes. */
export function StatusPill({ status, type }: { status: WatchStatus | null; type?: string }) {
  if (!status) return null;
  return <span className={`pill ${status}`}>{statusLabel(type ?? "movie", status)}</span>;
}
