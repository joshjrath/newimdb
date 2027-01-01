"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/client/api";
import { useAction } from "./useAction";
import { StarInput } from "./StarInput";
import { Stars } from "./Stars";
import { formatDate } from "@/lib/format";
import type { Rewatch } from "@/lib/repo/rewatches";

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

type Draft = { watchedOn: string; rating: number | null; note: string; watchedIn: "theater" | "streaming" | null; updateRating: boolean };
const EMPTY = (): Draft => ({ watchedOn: today(), rating: null, note: "", watchedIn: null, updateRating: false });

/** A film's rewatches: log another watch without making a second entry. */
export function RewatchLog({ mediaId, initial, firstWatch, title }: { mediaId: number; initial: Rewatch[]; firstWatch: string | null; title: string }) {
  const [list, setList] = useState(initial);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [d, setD] = useState<Draft>(EMPTY);
  const { busy, run } = useAction();
  const router = useRouter();

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = { ...d, note: d.note.trim() };
    const r = await run(
      () => api<{ rewatches: Rewatch[] }>(editing ? `/api/rewatches/${editing}` : `/api/media/${mediaId}/rewatches`, { method: editing ? "PATCH" : "POST", body }),
      { ok: editing ? "Rewatch updated." : `Logged your ${ordinal(list.length + 2)} watch of ${title}.` },
    );
    if (!r) return;
    setList(r.rewatches);
    setOpen(false);
    setEditing(null);
    setD(EMPTY());
    router.refresh();
  };
  const remove = async (w: Rewatch) => {
    if (!window.confirm(`Delete the rewatch from ${formatDate(w.watchedOn)}?`)) return;
    const r = await run(() => api<{ rewatches: Rewatch[] }>(`/api/rewatches/${w.id}`, { method: "DELETE" }), { ok: "Rewatch deleted.", onUndone: () => { void api<{ rewatches: Rewatch[] }>(`/api/media/${mediaId}/rewatches`).then((x) => setList(x.rewatches)).catch(() => {}); router.refresh(); } });
    if (r) {
      setList(r.rewatches);
      router.refresh();
    }
  };
  const edit = (w: Rewatch) => {
    setEditing(w.id);
    setD({ watchedOn: w.watchedOn, rating: w.rating, note: w.note, watchedIn: w.watchedIn, updateRating: false });
    setOpen(true);
  };
  const watches = list.length + 1;

  return (
    <section className="panel rewatch-panel" aria-labelledby="rewatch-h">
      <div className="toolbar">
        <h2 id="rewatch-h" className="grow">
          <span aria-hidden="true">↻</span> Rewatches{" "}
          <span className="hint">{list.length ? `watched ${watches} times` : "only watched once so far"}</span>
        </h2>
        {!open && (
          <button className="btn primary small" onClick={() => { setEditing(null); setD(EMPTY()); setOpen(true); }}>
            + Log a rewatch
          </button>
        )}
      </div>

      {open && (
        <form className="rewatch-form" onSubmit={save}>
          <label className="field">
            <span>Watched on</span>
            <input className="input" type="date" required value={d.watchedOn} max={today()} onChange={(e) => setD({ ...d, watchedOn: e.target.value })} />
          </label>
          <div className="field">
            <span>This time (optional)</span>
            <StarInput value={d.rating} onChange={(v) => setD({ ...d, rating: v })} label="Rating for this rewatch" />
          </div>
          <div className="field">
            <span>Where</span>
            <div className="chips">
              {(["theater", "streaming"] as const).map((w) => (
                <button key={w} type="button" className="chip" aria-pressed={d.watchedIn === w} onClick={() => setD({ ...d, watchedIn: d.watchedIn === w ? null : w })}>
                  {w === "theater" ? "🎬 Theater" : "📺 Streaming"}
                </button>
              ))}
            </div>
          </div>
          <label className="field wide">
            <span>Note (optional)</span>
            <textarea className="input" rows={3} maxLength={4000} value={d.note} placeholder="Did it hold up? Anything you noticed this time?" onChange={(e) => setD({ ...d, note: e.target.value })} />
          </label>
          {d.rating != null && (
            <label className="check wide">
              <input type="checkbox" checked={d.updateRating} onChange={(e) => setD({ ...d, updateRating: e.target.checked })} />
              Make {d.rating}★ my rating for {title}
            </label>
          )}
          <div className="actions wide">
            <button type="button" className="btn ghost" onClick={() => { setOpen(false); setEditing(null); }}>Cancel</button>
            <button className="btn primary" disabled={busy || !d.watchedOn}>{editing ? "Save" : "Log rewatch"}</button>
          </div>
        </form>
      )}

      <ol className="rewatch-list">
        <li className="first">
          <span className="rw-n">1st</span>
          <span className="rw-date">{firstWatch ? formatDate(firstWatch) : "First watch"}</span>
          <span className="hint">First watch — this entry</span>
        </li>
        {list.map((w) => (
          <li key={w.id}>
            <span className="rw-n">{ordinal(w.ordinal)}</span>
            <span className="rw-date">{formatDate(w.watchedOn)}</span>
            {w.rating != null && <Stars value={w.rating} />}
            {w.watchedIn && <span className={`where-badge ${w.watchedIn}`}>{w.watchedIn === "theater" ? "🎬 Theater" : "📺 Streaming"}</span>}
            {w.note && <p className="rw-note">{w.note}</p>}
            <span className="rw-actions">
              <button className="btn small ghost" onClick={() => edit(w)} aria-label={`Edit the rewatch from ${formatDate(w.watchedOn)}`}>Edit</button>
              <button className="btn small ghost" onClick={() => remove(w)} aria-label={`Delete the rewatch from ${formatDate(w.watchedOn)}`}>✕</button>
            </span>
          </li>
        ))}
      </ol>
      <p className="hint">Rewatches stay on this one entry, so your movie count doesn&apos;t change. See them all under Movies → Rewatches.</p>
    </section>
  );
}
