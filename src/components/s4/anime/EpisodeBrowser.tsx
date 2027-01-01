"use client";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { useToast } from "@/components/Toasts";
import type { EpisodePage, EpisodeRowView, EpisodeCanon } from "@/lib/s4/anime/episodes";

const CANON_LABEL: Record<EpisodeCanon, string> = { canon: "Canon", filler: "Filler", mixed: "Mixed", original: "Anime-original", recap: "Recap", special: "Special", unknown: "Unclassified" };
const CERT: Record<string, string> = { exact: "", approximate: " (approximate)", unknown: " (uncertain)" };

/**
 * Paged episode browser (50 at a time) with filters and jump-to. Shows metadata with its source
 * and lets you correct it, write an episode review and log rewatches. Watched state and ratings
 * are still set in the Episodes grid above — this never changes them.
 */
export function EpisodeBrowser({ mediaId, initial, segments }: { mediaId: number; initial: EpisodePage; segments: { id: number; label: string; kind: string }[] }) {
  const toast = useToast();
  const [page, setPage] = useState(initial);
  const [filters, setFilters] = useState<{ segmentId?: number; canon?: string; state?: string }>({});
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [jump, setJump] = useState("");
  const load = async (args: Record<string, unknown>) => {
    setBusy(true);
    try {
      setPage(await eco<EpisodePage>("anime.episodes", { mediaId, ...Object.fromEntries(Object.entries({ ...filters, ...args }).filter(([, v]) => v !== undefined && v !== "")) }));
    } catch (e) {
      toast.push("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const setFilter = (k: "segmentId" | "canon" | "state", v: string) => {
    const next = { ...filters, [k]: v === "" ? undefined : k === "segmentId" ? Number(v) : v };
    setFilters(next);
    void (async () => {
      setBusy(true);
      try {
        setPage(await eco<EpisodePage>("anime.episodes", { mediaId, ...Object.fromEntries(Object.entries(next).filter(([, x]) => x !== undefined)) }));
      } catch (e) {
        toast.push("error", (e as Error).message);
      } finally {
        setBusy(false);
      }
    })();
  };
  return (
    <div className="an-eps">
      <div className="an-toolbar" role="group" aria-label="Filter episodes">
        {segments.length > 1 && (
          <label>Season
            <select value={filters.segmentId ?? ""} onChange={(e) => setFilter("segmentId", e.target.value)}>
              <option value="">All</option>
              {segments.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </label>
        )}
        <label>Type
          <select value={filters.canon ?? ""} onChange={(e) => setFilter("canon", e.target.value)}>
            <option value="">All episodes</option>
            <option value="not-filler">Skip filler &amp; recaps</option>
            {(Object.keys(CANON_LABEL) as EpisodeCanon[]).map((k) => <option key={k} value={k}>{CANON_LABEL[k]}</option>)}
          </select>
        </label>
        <label>Status
          <select value={filters.state ?? ""} onChange={(e) => setFilter("state", e.target.value)}>
            <option value="">Any</option>
            <option value="unwatched">Not watched</option>
            <option value="watched">Watched</option>
            <option value="skipped">Skipped</option>
          </select>
        </label>
        <form className="an-jump" onSubmit={(e) => { e.preventDefault(); if (Number(jump) > 0) void load({ around: Number(jump), page: undefined }); }}>
          <label>Go to episode <input inputMode="numeric" value={jump} onChange={(e) => setJump(e.target.value.replace(/\D/g, ""))} size={5} aria-label="Episode number in the main order" /></label>
          <button className="btn small" type="submit" disabled={busy}>Go</button>
        </form>
        {page.next && <button className="btn small" onClick={() => void load({ around: page.next, page: undefined })} disabled={busy}>Next up: episode {page.next}</button>}
      </div>
      <p className="hint" aria-live="polite">{busy ? "Loading…" : `${page.total.toLocaleString()} episode${page.total === 1 ? "" : "s"} · page ${page.page} of ${page.pages}`}</p>
      <ol className="an-eplist" role="list">
        {page.items.map((e) => (
          <EpisodeItem key={e.id} e={e} open={open === e.id} onToggle={() => setOpen(open === e.id ? null : e.id)} onChanged={() => void load({ page: page.page })} />
        ))}
      </ol>
      {page.pages > 1 && (
        <nav className="pager" aria-label="Episode pages">
          <button className="btn" disabled={busy || page.page <= 1} onClick={() => void load({ page: 1 })} aria-label="First page">«</button>
          <button className="btn" disabled={busy || page.page <= 1} onClick={() => void load({ page: page.page - 1 })}>← Previous</button>
          <span>Page {page.page} of {page.pages}</span>
          <button className="btn" disabled={busy || page.page >= page.pages} onClick={() => void load({ page: page.page + 1 })}>Next →</button>
          <button className="btn" disabled={busy || page.page >= page.pages} onClick={() => void load({ page: page.pages })} aria-label="Last page">»</button>
        </nav>
      )}
    </div>
  );
}

function EpisodeItem({ e, open, onToggle, onChanged }: { e: EpisodeRowView; open: boolean; onToggle: () => void; onChanged: () => void }) {
  const toast = useToast();
  const [canon, setCanon] = useState<EpisodeCanon>(e.meta?.canon ?? "unknown");
  const [review, setReview] = useState<{ body: string; note: string; updated_at?: string } | null>(null);
  const [rewatches, setRewatches] = useState<{ id: number; watched_on: string | null; rating: number | null; note: string }[]>([]);
  const [rwDate, setRwDate] = useState("");
  const toggle = async () => {
    onToggle();
    if (!open && review === null) {
      try {
        const r = await eco<{ review: { body: string; note: string; updated_at: string } | null; rewatches: typeof rewatches }>("anime.episode.reviewGet", { episodeId: e.id });
        setReview(r.review ?? { body: "", note: "" });
        setRewatches(r.rewatches);
      } catch (err) {
        toast.push("error", (err as Error).message);
      }
    }
  };
  const code = `${e.segmentLabel} · Ep ${e.number}`;
  const saveCanon = async () => {
    try {
      await eco("anime.episode.meta", { episodeId: e.id, canon });
      toast.push("ok", `Saved: ${code} is ${CANON_LABEL[canon].toLowerCase()}. Your correction won't be replaced by a provider.`);
      onChanged();
    } catch (err) {
      toast.push("error", (err as Error).message);
    }
  };
  const saveReview = async () => {
    if (!review) return;
    try {
      const r = await eco<{ body: string; note: string; updated_at: string }>("anime.episode.review", { episodeId: e.id, body: review.body, note: review.note, expectedUpdatedAt: review.updated_at });
      setReview(r);
      toast.push("ok", "Episode review saved.");
    } catch (err) {
      toast.push("error", (err as Error).message);
    }
  };
  const addRw = async () => {
    try {
      setRewatches(await eco("anime.episode.rewatch", { episodeId: e.id, watchedOn: rwDate || null }));
      setRwDate("");
      toast.push("ok", "Rewatch logged. Your first watch is unchanged.");
    } catch (err) {
      toast.push("error", (err as Error).message);
    }
  };
  const removeRw = async (id: number) => {
    try {
      const r = await eco<{ undoToken: string | null }>("anime.episode.rewatchRemove", { id });
      setRewatches((xs) => xs.filter((x) => x.id !== id));
      toast.push("ok", "Rewatch removed.", r.undoToken ? { label: "Undo", run: async () => { await eco("undo", { token: r.undoToken }); onChanged(); } } : undefined);
    } catch (err) {
      toast.push("error", (err as Error).message);
    }
  };
  return (
    <li className={`an-ep s-${e.state}`}>
      <button className="an-ep-row" onClick={() => void toggle()} aria-expanded={open}>
        <span className="an-ep-no">{e.position ?? "SP"}</span>
        <span className="an-ep-main">
          <span className="an-ep-code">{code}</span>
          <span className="an-ep-title">{e.title ?? (e.withheld ? <em className="an-dim">Title hidden until you watch it</em> : <em className="an-dim">Untitled</em>)}</span>
        </span>
        <span className="an-ep-side">
          {e.meta && e.meta.canon !== "unknown" && <span className={`an-tag t-${e.meta.canon}`} title={`${e.meta.source === "user" ? "Your classification" : `From ${e.meta.sourceName ?? e.meta.source}`}${CERT[e.meta.certainty]}`}>{CANON_LABEL[e.meta.canon]}{e.meta.source !== "user" ? "*" : ""}</span>}
          {e.myFiller && <span className="an-tag t-filler" title="You marked this filler">Your filler</span>}
          {e.rating != null && <span>{e.rating}★</span>}
          {e.favorite && <span aria-label="Favourite">♥</span>}
          {e.hasReview && <span aria-label="Has your review">✎</span>}
          {e.rewatches > 0 && <span>↻{e.rewatches}</span>}
          <span className="an-dim">{e.meta?.broadcastOn ?? e.airDate ?? ""}</span>
        </span>
      </button>
      {open && (
        <div className="an-ep-detail">
          {e.overview && <p className="an-ep-ov">{e.overview}</p>}
          <div className="an-field-row">
            <label>Classification
              <select value={canon} onChange={(ev) => setCanon(ev.target.value as EpisodeCanon)}>
                {(Object.keys(CANON_LABEL) as EpisodeCanon[]).map((k) => <option key={k} value={k}>{CANON_LABEL[k]}</option>)}
              </select>
            </label>
            <button className="btn small" onClick={() => void saveCanon()}>Save correction</button>
            <span className="hint">{e.meta ? (e.meta.source === "user" ? "Currently your classification." : `Currently from ${e.meta.sourceName ?? e.meta.source}${CERT[e.meta.certainty]}.`) : "No classification recorded."}</span>
          </div>
          {review && (
            <>
              <label className="an-block">Your review of this episode
                <textarea rows={3} value={review.body} onChange={(ev) => setReview({ ...review, body: ev.target.value })} maxLength={20000} />
              </label>
              <label className="an-block">Private note
                <input value={review.note} onChange={(ev) => setReview({ ...review, note: ev.target.value })} maxLength={4000} />
              </label>
              <button className="btn small primary" onClick={() => void saveReview()}>Save review</button>
            </>
          )}
          <div className="an-field-row">
            <label>Rewatched on <input type="date" value={rwDate} onChange={(ev) => setRwDate(ev.target.value)} /></label>
            <button className="btn small" onClick={() => void addRw()}>Log rewatch</button>
          </div>
          {rewatches.length > 0 && (
            <ul className="an-list" role="list">
              {rewatches.map((r) => <li key={r.id}><span>{r.watched_on ?? "Date not recorded"}</span>{r.rating != null && <span>{r.rating}★</span>}<button className="btn small ghost" onClick={() => void removeRw(r.id)} aria-label="Remove this rewatch">✕</button></li>)}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}
