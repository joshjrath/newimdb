import Link from "next/link";
import type { LeisureHint } from "@/lib/s5/bridge/leisure";

/**
 * An optional hint from an authorised Ash HQ leisure window (Workflow F). Shows where it came from
 * and that it is a suggestion only: nothing is added to the calendar from here.
 */
export function LeisureHintCard({ hint }: { hint: LeisureHint | undefined | null }) {
  if (!hint) return null;
  const w = hint.window;
  return (
    <aside className="bx-leisure" aria-label="Suggestion from a connected app" data-testid="leisure-hint">
      <div className="bx-leisure-head">
        <span className="bx-app-badge app-ash_hq" aria-hidden="true">AH</span>
        <span>
          <strong>{hint.size === "long" ? "Time for a film" : "A short window"}</strong>
          <span className="hint"> · {w.activeNow ? "now" : `${w.start}–${w.end}`} {w.tz} · ~{w.usableMinutes} min</span>
        </span>
        <span className={`bx-prov p-${w.provenance}`}>{w.provenance === "mock" ? "Mock" : "Live"} · Ash HQ</span>
      </div>
      {hint.suggestion && (
        <p className="bx-leisure-pick">
          <Link href={hint.suggestion.href}>{hint.suggestion.title}</Link> — {hint.suggestion.what}
          {hint.suggestion.duration.minutes != null && <span className="hint"> · {hint.suggestion.duration.minutes} min ({hint.suggestion.duration.basis === "verified" ? "runtime on record" : hint.suggestion.duration.basis === "user" ? "your estimate" : "typical length"})</span>}
        </p>
      )}
      <p className="hint">{hint.note}</p>
    </aside>
  );
}
