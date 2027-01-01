"use client";
import Link from "next/link";
import { useEco, fmtMinutes } from "@/components/eco/hub/useEco";
import type { ReadingSummary } from "@/lib/s4/track/reading";
import type { MediaType } from "@/lib/domain/types";

const PRECISION: Record<string, string> = { exact: "exact", approximate: "approximate", user: "your mapping", unknown: "unknown" };

/**
 * Reading detail: the subtype (audiobook, webtoon, light novel… on the same stored kind), recorded
 * reading and listening time, rereads, credits and adaptation links. For other kinds it is only
 * the format picker (documentary, concert film, western animation…).
 */
export function ReadingDetail({ mediaId, type, summary, subtypes, currentSubtype }: { mediaId: number; type: MediaType; summary: ReadingSummary | null; subtypes: { value: string; label: string }[]; currentSubtype?: string | null }) {
  const { busy, run } = useEco();
  const subtype = summary?.subtype ?? currentSubtype ?? null;
  const picker = (
    <label className="trk-inline">
      <span>Format</span>
      <select className="select" value={subtype ?? ""} disabled={busy} onChange={(e) => run("reading.subtype", { mediaId, subtype: e.target.value || null }, { ok: "Format saved. The title's kind is unchanged." })}>
        <option value="">Not set</option>
        {subtypes.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
      </select>
    </label>
  );
  if (!summary)
    return (
      <section className="panel eco-panel trk-format" aria-label="Format">
        <header className="eco-head"><h2>Format</h2>{picker}</header>
        <p className="hint">Refines how this {type === "movie" ? "film" : "series"} is described and filtered. Nothing about your tracking changes.</p>
      </section>
    );
  return (
    <section className="panel eco-panel trk-reading" aria-labelledby={`rd-h-${mediaId}`}>
      <header className="eco-head"><h2 id={`rd-h-${mediaId}`}>{summary.listening ? "Listening" : "Reading detail"}</h2>{picker}</header>
      <dl className="trk-facts">
        {summary.listening ? <div><dt>Listened (recorded)</dt><dd>{summary.listenMin ? fmtMinutes(summary.listenMin) : "None logged"}</dd></div> : <div><dt>Read (recorded time)</dt><dd>{summary.readMin ? fmtMinutes(summary.readMin) : "None logged"}</dd></div>}
        {summary.listening && summary.readMin > 0 && <div><dt>Also read</dt><dd>{fmtMinutes(summary.readMin)}</dd></div>}
        <div><dt>Pages recorded</dt><dd>{summary.pagesRecorded != null ? summary.pagesRecorded.toLocaleString() : "—"}</dd></div>
        <div><dt>Rereads</dt><dd>{summary.rereads || "—"}</dd></div>
      </dl>
      <p className="hint">Time comes only from sessions you logged; it's never estimated from pages.</p>
      {summary.credits.length > 0 && (
        <p className="trk-credits">{summary.credits.map((c, i) => <span key={i}>{i ? " · " : ""}{c.person} <small>({c.role})</small></span>)}</p>
      )}
      {summary.adaptations.length > 0 ? (
        <div className="trk-adapt">
          <h3>Adaptations</h3>
          <ul>
            {summary.adaptations.map((a) => (
              <li key={`${a.direction}${a.mediaId}`}>
                {a.direction === "adapted-as" ? "Adapted as " : "Adapts "}<Link href={a.href}>{a.title}</Link>
                <small> · {a.mapped} mapped section{a.mapped === 1 ? "" : "s"} ({a.precisions.map((p) => PRECISION[p] ?? p).join(", ") || "unknown"}){a.furthest ? ` · latest mapped: ${a.furthest}` : ""}</small>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="hint">No adaptation mappings yet. Mappings are never guessed: add them from the anime or franchise page.</p>
      )}
    </section>
  );
}
