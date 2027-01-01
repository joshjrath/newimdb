"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { useToast } from "@/components/Toasts";
import { Sheet } from "@/components/ui/Sheet";
import { mediaHref } from "@/lib/domain/links";
import { posterSrc } from "@/lib/posterSrc";
import { TYPE_LABEL, type MediaType } from "@/lib/domain/types";
import { parseDay } from "@/components/eco/calendar/calendarModel";
import type { DiaryEntry } from "@/lib/repo/eco/diary";

type Correction = { id: number; at: string; field: string; before: string | null; after: string | null; reverted_at: string | null };
const DATE_ONLY = new Set(["film", "rewatch", "finish"]);
const parseJson = (s: string | null) => {
  try {
    return s == null ? null : (JSON.parse(s) as string | null);
  } catch {
    return s;
  }
};
const showAt = (v: string | null) => {
  if (!v) return "no date";
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return parseDay(v).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : d.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
};
const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

export function DiaryList({ entries, corrections, emptyText }: { entries: DiaryEntry[]; corrections: Record<string, Correction[]>; emptyText: string }) {
  const [editing, setEditing] = useState<DiaryEntry | null>(null);
  if (!entries.length) return <p className="empty-state">{emptyText}</p>;
  const groups: [string, DiaryEntry[]][] = [];
  for (const e of entries) {
    if (!groups.length || groups[groups.length - 1][0] !== e.day) groups.push([e.day, []]);
    groups[groups.length - 1][1].push(e);
  }
  return (
    <>
      <ol className="dy-days">
        {groups.map(([day, es]) => (
          <li key={day} className="dy-day">
            <h3>
              <time dateTime={day}>{parseDay(day).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</time>
              <span className="n">{es.length}</span>
            </h3>
            <ul className="dy-entries">
              {runs(es).map((run) =>
                run.length >= 3 ? (
                  <li key={`run-${run[0].key}`} className="dy-run">
                    <details>
                      <summary className={`dy-entry t-${run[0].type}`}>
                        <span className="dy-poster" aria-hidden="true">{run[0].posterUrl ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={posterSrc(run[0].posterUrl)!} alt="" loading="lazy" /> : <span />}</span>
                        <span className="dy-main">
                          <span className="dy-title">{run[0].title}</span>
                          <span className="dy-line">
                            <span className={`kind-tag t-${run[0].type}`}>{TYPE_LABEL[run[0].type as MediaType]}</span> {run.length} entries · {run[0].line} … {run[run.length - 1].line}
                            {run.some((e) => e.together) && <span className="dy-together">Together</span>}
                          </span>
                        </span>
                        <span className="btn small ghost" aria-hidden="true">Show all</span>
                      </summary>
                      <ul className="dy-entries dy-run-list">{run.map((e) => row(e))}</ul>
                    </details>
                  </li>
                ) : (
                  run.map((e) => row(e))
                ),
              )}
            </ul>
          </li>
        ))}
      </ol>
      {editing && <DateEditor key={editing.key} entry={editing} history={corrections[editing.key] ?? []} onClose={() => setEditing(null)} />}
    </>
  );

  function row(e: DiaryEntry) {
    return (
                <li key={e.key} className={`dy-entry t-${e.type}`}>
                  <Link className="dy-poster" href={mediaHref({ id: e.mediaId, type: e.type as MediaType, title: e.title })} tabIndex={-1} aria-hidden="true">
                    {e.posterUrl ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={posterSrc(e.posterUrl)!} alt="" loading="lazy" /> : <span />}
                  </Link>
                  <div className="dy-main">
                    <Link className="dy-title" href={mediaHref({ id: e.mediaId, type: e.type as MediaType, title: e.title })}>{e.title}</Link>
                    <div className="dy-line">
                      <span className={`kind-tag t-${e.type}`}>{TYPE_LABEL[e.type as MediaType]}</span> {e.line}
                      {e.minutes != null && e.source === "session" && <span> · {e.minutes} min</span>}
                      {e.rating != null && <span> · ★ {e.rating}</span>}
                      {e.together && <span className="dy-together">Together</span>}
                      {e.corrected && <span className="dy-corrected" title="Date corrected">Date corrected</span>}
                    </div>
                  </div>
                  <button className="btn small ghost" onClick={() => setEditing(e)} aria-label={`Edit the date of ${e.title}, ${e.line}`}>Edit date</button>
                </li>
    );
  }
}

/** Consecutive entries for the same title (e.g. 30 chapters in one sitting) fold into one row. */
function runs(es: DiaryEntry[]): DiaryEntry[][] {
  const out: DiaryEntry[][] = [];
  for (const e of es) {
    const last = out[out.length - 1];
    if (last && last[0].mediaId === e.mediaId && last[0].source === e.source) last.push(e);
    else out.push([e]);
  }
  return out;
}

function DateEditor({ entry, history, onClose }: { entry: DiaryEntry; history: Correction[]; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const dateOnly = DATE_ONLY.has(entry.source);
  const [value, setValue] = useState(dateOnly ? entry.at.slice(0, 10) : toLocalInput(entry.at));
  const active = history.filter((h) => !h.reverted_at);
  const original = active.length ? parseJson(active[active.length - 1].before) : null;
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await eco("diary.correct", { source: entry.source, sourceId: entry.sourceId, value: dateOnly ? value : new Date(value).toISOString() });
      toast.push("ok", `Date changed for ${entry.title}. The original is kept.`);
      onClose();
      router.refresh();
    } catch (err) {
      toast.push("error", (err as Error).message);
    }
  };
  const revert = async (id: number) => {
    try {
      await eco("diary.revert", { editId: id });
      toast.push("ok", "Date put back.");
      onClose();
      router.refresh();
    } catch (err) {
      toast.push("error", (err as Error).message);
    }
  };
  return (
    <Sheet open onClose={onClose} title={`When: ${entry.title}`}>
      <p className="hint">{entry.line}</p>
      <form className="stack" onSubmit={save}>
        <label className="field">
          <span>{dateOnly ? "Date" : "Date and time"}</span>
          <input className="input" type={dateOnly ? "date" : "datetime-local"} value={value} onChange={(e) => setValue(e.target.value)} required />
        </label>
        <p className="hint">Currently recorded as {showAt(entry.at)}.{original !== null && <> Originally {showAt(original)}.</>}</p>
        <div className="toolbar">
          <button className="btn primary">Save date</button>
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
        </div>
      </form>
      {history.length > 0 && (
        <section className="dy-history" aria-label="Corrections">
          <h3 className="label">Corrections</h3>
          <ul className="plain-list">
            {history.map((h) => (
              <li key={h.id}>
                {showAt(parseJson(h.before))} → {showAt(parseJson(h.after))} <span className="hint">on {showAt(h.at)}</span>
                {h.reverted_at ? <span className="hint"> · put back</span> : h === active[0] && <button className="btn small ghost" onClick={() => revert(h.id)}>Put back</button>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </Sheet>
  );
}
