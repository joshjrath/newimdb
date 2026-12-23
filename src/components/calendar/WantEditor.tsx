"use client";
import { useEffect, useRef, useState } from "react";
import { api, posterSrc } from "@/lib/client/api";
import { useAction } from "../useAction";
import { formatDate } from "@/lib/format";
import { hypeColor, hypeLabel, type PlannedIn, type ReleaseMine, type ReleaseMovie } from "@/lib/domain/releases";

export interface Plan {
  plannedIn: PlannedIn | null;
  priority: number;
  note: string;
  people: number[];
}

/** What the editor is about: a release from the calendar, or a movie already on your watchlist. */
export interface EditTarget {
  movie: Pick<ReleaseMovie, "title" | "posterUrl" | "backdropUrl" | "overview" | "genres" | "theater" | "digital" | "limited"> &
    Partial<Pick<ReleaseMovie, "physical" | "certification" | "tmdbId" | "originalTitle" | "hype" | "popularity" | "imdbId" | "imdbVotes" | "imdbRating" | "tmdbVotes">>;
  mediaId?: number;
  wanted: boolean;
  plan: Plan;
}

const PRIORITY = [
  { v: 0, label: "Want to see" },
  { v: 1, label: "Really want to" },
  { v: 2, label: "★ Must see" },
];

/** The sheet for one release: details, and your plan (where, with whom, how much you want it, lists). */
export function WantEditor({
  target,
  people,
  lists,
  onClose,
  onSaved,
}: {
  target: EditTarget;
  people: { id: number; name: string }[];
  lists: { id: number; name: string }[];
  onClose: () => void;
  onSaved: (mine: ReleaseMine | null) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [plan, setPlan] = useState<Plan>(target.plan);
  const [listIds, setListIds] = useState<number[]>([]);
  const { busy, run } = useAction();
  const m = target.movie;

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const base = { plannedIn: plan.plannedIn, priority: plan.priority, note: plan.note.trim(), people: plan.people };
    if (m.tmdbId) {
      const r = await run(
        () =>
          api<{ mine: ReleaseMine }>("/api/calendar/want", {
            body: {
              ...base,
              tmdbId: m.tmdbId,
              title: m.title,
              posterUrl: m.posterUrl,
              backdropUrl: m.backdropUrl,
              overview: m.overview,
              genres: m.genres,
              releaseDate: m.theater,
              digitalDate: m.digital,
              listIds: listIds.length ? listIds : undefined,
            },
          }),
        { ok: target.wanted ? "Plans saved." : `${m.title} is on your watchlist.` },
      );
      if (r) onSaved(r.mine);
    } else if (target.mediaId) {
      const r = await run(() => api(`/api/calendar/want/${target.mediaId}`, { method: "PATCH", body: base }), { ok: "Plans saved." });
      if (r) onSaved(null);
    }
  };

  const remove = async () => {
    if (!target.mediaId) return;
    const r = await run(() => api(`/api/calendar/want/${target.mediaId}`, { method: "DELETE" }), { ok: `Took ${m.title} off your watchlist (it stays in your library).` });
    if (r) onSaved(null);
  };

  const togglePerson = (id: number) => setPlan((p) => ({ ...p, people: p.people.includes(id) ? p.people.filter((x) => x !== id) : [...p.people, id] }));
  const backdrop = posterSrc(m.backdropUrl ?? m.posterUrl);

  return (
    <dialog ref={ref} className="modal want-sheet" onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}>
      <div className="want-hero" style={backdrop ? { backgroundImage: `linear-gradient(180deg, rgba(24,24,28,.15), var(--card) 96%), url(${backdrop})` } : undefined}>
        {posterSrc(m.posterUrl) && (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="want-poster" src={posterSrc(m.posterUrl)!} alt="" onError={(e) => (e.currentTarget.style.display = "none")} />
        )}
        <div className="want-title">
          <h2>{m.title}</h2>
          {m.originalTitle && <span className="hint">{m.originalTitle}</span>}
          <div className="want-dates">
            {m.theater && <span className="rel-tag cinema">{m.limited ? "Limited" : "Cinemas"} · {formatDate(m.theater)}</span>}
            {m.digital && <span className="rel-tag digital">Digital · {formatDate(m.digital)}</span>}
            {m.physical && <span className="rel-tag disc">Disc · {formatDate(m.physical)}</span>}
            {m.certification && <span className="rel-tag">{m.certification}</span>}
          </div>
        </div>
        <button type="button" className="btn ghost small want-x" onClick={() => ref.current?.close()} aria-label="Close">✕</button>
      </div>
      <form className="want-body" onSubmit={save}>
        {m.hype != null && m.hype > 0 && (
          <div className="want-hype">
            <div className="want-hype-score" style={{ color: hypeColor(m.hype) }}>
              <b>🔥 {m.hype.toFixed(1)}</b>
              <span>{hypeLabel(m.hype)}</span>
            </div>
            <div className="want-hype-bar"><span style={{ width: `${m.hype * 10}%`, background: hypeColor(m.hype) }} /></div>
            <ul className="want-hype-why">
              {m.popularity != null && <li><b>{Math.round(m.popularity).toLocaleString("en-GB")}</b> TMDB popularity</li>}
              {m.imdbVotes != null ? (
                <li>
                  <b>{m.imdbVotes.toLocaleString("en-GB")}</b> IMDb votes{m.imdbRating ? ` · ★ ${m.imdbRating}/10` : ""}
                </li>
              ) : (
                <li>No IMDb votes yet</li>
              )}
              {!!m.tmdbVotes && <li><b>{m.tmdbVotes.toLocaleString("en-GB")}</b> TMDB votes</li>}
              {m.imdbId && <li><a href={`https://www.imdb.com/title/${m.imdbId}/`} target="_blank" rel="noreferrer">IMDb ↗</a></li>}
              {m.tmdbId && <li><a href={`https://www.themoviedb.org/movie/${m.tmdbId}`} target="_blank" rel="noreferrer">TMDB ↗</a></li>}
            </ul>
          </div>
        )}
        {m.overview && <p className="want-overview">{m.overview}</p>}
        {m.genres.length > 0 && <div className="chips">{m.genres.map((g) => <span key={g} className="chip static">{g}</span>)}</div>}

        <fieldset className="want-field">
          <legend>Where</legend>
          <div className="pick-row">
            {([["theater", "🎬 In a cinema"], ["streaming", "📺 At home"], [null, "Not sure yet"]] as const).map(([v, l]) => (
              <button key={String(v)} type="button" className="pick-btn" aria-pressed={plan.plannedIn === v} onClick={() => setPlan((p) => ({ ...p, plannedIn: v }))}>{l}</button>
            ))}
          </div>
        </fieldset>

        <fieldset className="want-field">
          <legend>With</legend>
          {people.length ? (
            <div className="chips">
              {people.map((p) => (
                <button key={p.id} type="button" className="chip person-chip" aria-pressed={plan.people.includes(p.id)} onClick={() => togglePerson(p.id)}>
                  <span className="avatar" aria-hidden="true">{p.name.slice(0, 1).toUpperCase()}</span>
                  {p.name}
                </button>
              ))}
            </div>
          ) : (
            <p className="hint">Add people in Studio → Settings to plan who you&apos;ll go with.</p>
          )}
        </fieldset>

        <fieldset className="want-field">
          <legend>How much</legend>
          <div className="pick-row">
            {PRIORITY.map((p) => (
              <button key={p.v} type="button" className={`pick-btn prio-${p.v}`} aria-pressed={plan.priority === p.v} onClick={() => setPlan((x) => ({ ...x, priority: p.v }))}>{p.label}</button>
            ))}
          </div>
        </fieldset>

        <label className="field">
          <span>Note</span>
          <input className="input" value={plan.note} maxLength={2000} placeholder="IMAX? Opening night? Who's paying?" onChange={(e) => setPlan((p) => ({ ...p, note: e.target.value }))} />
        </label>

        {m.tmdbId && lists.length > 0 && (
          <fieldset className="want-field">
            <legend>Also add to a list</legend>
            <div className="chips">
              {lists.map((l) => (
                <button key={l.id} type="button" className="chip" aria-pressed={listIds.includes(l.id)} onClick={() => setListIds((x) => (x.includes(l.id) ? x.filter((y) => y !== l.id) : [...x, l.id]))}>
                  {listIds.includes(l.id) ? "✓ " : "+ "}
                  {l.name}
                </button>
              ))}
            </div>
          </fieldset>
        )}

        <div className="actions">
          {target.wanted && target.mediaId && (
            <button type="button" className="btn danger push-right" disabled={busy} onClick={remove}>Remove from watchlist</button>
          )}
          <button type="button" className="btn ghost" onClick={() => ref.current?.close()}>Cancel</button>
          <button className="btn primary" disabled={busy}>{target.wanted ? "Save plans" : "★ Add to my watchlist"}</button>
        </div>
      </form>
    </dialog>
  );
}
