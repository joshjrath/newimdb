"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, posterSrc } from "@/lib/client/api";
import { useAction } from "@/components/useAction";
import { ImdbSlider, passesImdb } from "@/components/ImdbSlider";
import { MAX_SEASONS, SeasonGrid } from "./SeasonGrid";
import {
  FORMAT_LABEL,
  SEASON_ICON,
  sameSeason,
  seasonFor,
  seasonLabel,
  seasonParam,
  shiftSeason,
  type SeasonEntry,
  type SeasonKey,
  type SeasonState,
  type SeasonView,
} from "@/lib/domain/animeSeasons";

/**
 * Anime by season: the previous, current and next season's chart, matched against your
 * list cour by cour. Your own shows come first (keep watching, a new cour of something you
 * finished…); everything else is a pick you can add in one click.
 */

const STATE: Record<SeasonState, { label: string; tone: string }> = {
  continue: { label: "Watching", tone: "go" },
  seen: { label: "Seen", tone: "done" },
  planned: { label: "On your list", tone: "plan" },
  dropped: { label: "Dropped", tone: "drop" },
  sequel: { label: "Coming back", tone: "seq" },
  sequel_dropped: { label: "You dropped this", tone: "drop" },
  new: { label: "", tone: "" },
};

type Sort = "popularity" | "imdb" | "mal" | "anilist" | "date";
const SORTS: Sort[] = ["popularity", "imdb", "mal", "anilist", "date"];
const FMTS: Fmt[] = ["all", "tv", "movie", "other"];
/** Your filters, kept between visits. The season is remembered relative to now (e.g. "next season"). */
const PREFS = "as-prefs";
/** "This season", "Last season", "Next season", "3 seasons ago", "In 2 seasons". */
const relSeason = (d: number) => (d === 0 ? "This season" : d === -1 ? "Last season" : d === 1 ? "Next season" : d < 0 ? `${-d} seasons ago` : `In ${d} seasons`);
const seasonIndex = (k: SeasonKey) => k.year * 4 + ["WINTER", "SPRING", "SUMMER", "FALL"].indexOf(k.season);
type Fmt = "all" | "tv" | "movie" | "other";

function stored<T extends string>(key: string, fallback: T, allowed: readonly T[]): T {
  if (typeof window === "undefined") return fallback;
  const v = window.localStorage.getItem(key) as T | null;
  return v && allowed.includes(v) ? v : fallback;
}

const fmtOf = (f: string | null): Fmt => (f === "TV" || f === "TV_SHORT" ? "tv" : f === "MOVIE" ? "movie" : "other");

function airing(e: SeasonEntry, now: number): string | null {
  if (e.nextEpisode) {
    const ms = Date.parse(e.nextEpisode.airingAt) - now;
    const d = Math.floor(ms / 86_400_000);
    const h = Math.floor(ms / 3_600_000);
    return `Ep ${e.nextEpisode.episode} ${d >= 1 ? `in ${d}d` : h >= 1 ? `in ${h}h` : "soon"}`;
  }
  if (e.status === "NOT_YET_RELEASED") return e.startDate ? `Starts ${new Date(e.startDate + "T00:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" })}` : "Date TBA";
  if (e.status === "FINISHED") return "Finished";
  return null;
}

export function AnimeSeasons() {
  const now = useMemo(() => new Date(), []);
  const current = useMemo(() => seasonFor(now), [now]);
  const [key, setKeyState] = useState<SeasonKey>(current);
  // Several seasons at once, picked in the season calendar (null = just `key`)
  const [multi, setMulti] = useState<SeasonKey[] | null>(null);
  const [gridOpen, setGridOpen] = useState(false);
  const setKey = (k: SeasonKey) => {
    setMulti(null);
    setKeyState(k);
  };
  const applyGrid = (keys: SeasonKey[]) => {
    setGridOpen(false);
    if (keys.length === 1) setKey(keys[0]);
    else if (keys.length > 1) {
      setKeyState(keys[keys.length - 1]);
      setMulti(keys);
    }
  };
  const [cache, setCache] = useState<Record<string, SeasonView>>({});
  const [loading, setLoading] = useState(false);
  const [sort, setSortState] = useState<Sort>("popularity");
  const [fmt, setFmt] = useState<Fmt>("all");
  const [genre, setGenre] = useState("");
  const [q, setQ] = useState("");
  const [showDropped, setShowDroppedState] = useState(false);
  // Later seasons of shows you haven't watched are rarely a place to start: hide them if you like.
  const [hideSequels, setHideSequels] = useState(false);
  // IMDb at least…: new shows often have no IMDb score yet, so those stay unless you say otherwise.
  const [minImdb, setMinImdb] = useState(0);
  const [keepUnrated, setKeepUnrated] = useState(true);
  const [open, setOpen] = useState<SeasonEntry | null>(null);
  const { busy, run } = useAction();

  const [restored, setRestored] = useState(false);
  useEffect(() => {
    let p: { sort?: string; fmt?: string; genre?: string; q?: string; dropped?: boolean; offset?: number; multi?: number[]; hideSequels?: boolean; minImdb?: number; keepUnrated?: boolean } = {};
    try {
      p = JSON.parse(window.localStorage.getItem(PREFS) ?? "{}") ?? {};
    } catch {}
    // older versions kept these on their own
    const oldSort = stored<Sort>("as-sort", "popularity", SORTS);
    setSortState(SORTS.includes(p.sort as Sort) ? (p.sort as Sort) : oldSort);
    if (FMTS.includes(p.fmt as Fmt)) setFmt(p.fmt as Fmt);
    if (typeof p.genre === "string") setGenre(p.genre.slice(0, 60));
    if (typeof p.q === "string") setQ(p.q.slice(0, 100));
    if (typeof p.hideSequels === "boolean") setHideSequels(p.hideSequels);
    if (typeof p.minImdb === "number" && p.minImdb >= 0 && p.minImdb <= 10) setMinImdb(p.minImdb);
    if (typeof p.keepUnrated === "boolean") setKeepUnrated(p.keepUnrated);
    setShowDroppedState(typeof p.dropped === "boolean" ? p.dropped : window.localStorage.getItem("as-dropped") === "1");
    const s = new URLSearchParams(window.location.search).get("season");
    const fromUrl = (s ?? "")
      .split(",")
      .map((x) => /^(winter|spring|summer|fall)-(\d{4})$/.exec(x))
      .filter((m): m is RegExpExecArray => Boolean(m))
      .map((m) => ({ season: m[1].toUpperCase() as SeasonKey["season"], year: Number(m[2]) }))
      .slice(0, MAX_SEASONS);
    const fromPrefs = Array.isArray(p.multi) ? p.multi.filter((o) => typeof o === "number" && Math.abs(o) <= 400).slice(0, MAX_SEASONS).map((o) => shiftSeason(current, Math.round(o))) : [];
    if (fromUrl.length) applyGrid(fromUrl);
    else if (fromPrefs.length > 1) applyGrid(fromPrefs);
    else if (typeof p.offset === "number" && Math.abs(p.offset) <= 400) setKey(shiftSeason(current, Math.round(p.offset)));
    setRestored(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const setSort = (s: Sort) => setSortState(s);
  const setShowDropped = (v: boolean) => setShowDroppedState(v);
  useEffect(() => {
    if (!restored) return;
    try {
      window.localStorage.setItem(PREFS, JSON.stringify({ sort, fmt, genre, q, dropped: showDropped, hideSequels, minImdb, keepUnrated, offset: seasonIndex(key) - seasonIndex(current), multi: multi?.map((k) => seasonIndex(k) - seasonIndex(current)) }));
    } catch {}
  }, [restored, sort, fmt, genre, q, showDropped, hideSequels, minImdb, keepUnrated, key, current, multi]);

  const param = seasonParam(key);
  const active = useMemo(() => multi ?? [key], [multi, key]);
  const activeParams = active.map(seasonParam);
  const activeSig = activeParams.join(",");
  const load = useCallback(
    async (k: SeasonKey, force = false) => {
      const p = seasonParam(k);
      if (cache[p] && !force) return;
      setLoading(true);
      try {
        const v = await api<SeasonView>(`/api/anime/seasons?season=${p}`);
        setCache((c) => ({ ...c, [p]: v }));
      } catch (e) {
        setCache((c) => ({ ...c, [p]: { key: k, label: seasonLabel(k), fetchedAt: null, entries: [], error: (e as Error).message } }));
      } finally {
        setLoading(false);
      }
    },
    [cache],
  );
  useEffect(() => {
    let stop = false;
    void (async () => {
      for (const k of active) {
        if (stop) return;
        await load(k);
      }
    })();
    const u = new URL(window.location.href);
    u.searchParams.set("season", activeSig);
    window.history.replaceState(null, "", u);
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSig]);

  // One season, or several merged (each show once, tagged with its season)
  const view: SeasonView | undefined = useMemo(() => {
    if (!multi) return cache[param];
    const got = multi.map((k) => cache[seasonParam(k)]).filter((v): v is SeasonView => Boolean(v));
    if (!got.length) return undefined;
    const seen = new Set<number>();
    const entries: SeasonEntry[] = [];
    for (const v of got)
      for (const e of v.entries)
        if (!seen.has(e.id)) {
          seen.add(e.id);
          entries.push({ ...e, seasonTag: v.label });
        }
    const errors = got.filter((v) => v.error).map((v) => `${v.label}: ${v.error}`);
    return { key, label: multi.map(seasonLabel).join(" + "), fetchedAt: null, entries, ...(errors.length ? { error: errors.join(" · ") } : {}) };
  }, [multi, cache, param, key]);
  const stillLoading = multi ? multi.filter((k) => !cache[seasonParam(k)]).length : 0;
  // IMDb scores are matched in the background the first time a season is opened: check back.
  const pendingParams = activeParams.filter((p) => cache[p]?.imdbPending);
  const pendingParam = pendingParams[0] ?? null;
  const pending = Boolean(pendingParam);
  const [imdbProg, setImdbProg] = useState<{ stage: string; fraction: number | null } | null>(null);
  useEffect(() => {
    if (!pendingParam) return;
    const param = pendingParam;
    setImdbProg(cache[param]?.imdbProgress ?? null);
    let stopped = false;
    let tries = 0;
    const t = setInterval(async () => {
      if (stopped || ++tries > 600) return clearInterval(t); // give up after ~15 minutes
      try {
        const r = await api<{ running: boolean; progress: { stage: string; fraction: number | null } | null }>(`/api/anime/seasons/imdb-progress?season=${param}`);
        if (r.progress) setImdbProg(r.progress);
        if (!r.running) {
          clearInterval(t);
          const v = await api<SeasonView>(`/api/anime/seasons?season=${param}`);
          if (!stopped) setCache((c) => ({ ...c, [param]: v }));
        }
      } catch {}
    }, 1500);
    return () => {
      stopped = true;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingParam]);
  const genres = useMemo(() => {
    const c = new Map<string, number>();
    for (const e of view?.entries ?? []) for (const g of e.genres) c.set(g, (c.get(g) ?? 0) + 1);
    return [...c].sort((a, b) => b[1] - a[1]).map(([g]) => g);
  }, [view]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = (view?.entries ?? []).filter(
      (e) =>
        (fmt === "all" || fmtOf(e.format) === fmt) &&
        passesImdb(e.imdbRating, minImdb, keepUnrated) &&
        (!genre || e.genres.includes(genre)) &&
        (!needle || e.title.toLowerCase().includes(needle) || (e.romaji ?? "").toLowerCase().includes(needle) || e.studios.some((s) => s.toLowerCase().includes(needle))),
    );
    const by: Record<Sort, (a: SeasonEntry, b: SeasonEntry) => number> = {
      popularity: (a, b) => b.popularity - a.popularity,
      imdb: (a, b) => (b.imdbRating ?? -1) - (a.imdbRating ?? -1) || (b.imdbVotes ?? 0) - (a.imdbVotes ?? 0) || b.popularity - a.popularity,
      mal: (a, b) => (b.malScore ?? -1) - (a.malScore ?? -1) || b.popularity - a.popularity,
      anilist: (a, b) => (b.averageScore ?? -1) - (a.averageScore ?? -1) || b.popularity - a.popularity,
      date: (a, b) => (a.startDate ?? "9999").localeCompare(b.startDate ?? "9999") || b.popularity - a.popularity,
    };
    return list.sort(by[sort]);
  }, [view, fmt, genre, q, sort, minImdb, keepUnrated]);

  const yours = filtered.filter((e) => e.state !== "new" && e.state !== "sequel_dropped" && e.state !== "dropped");
  const dropped = filtered.filter((e) => e.state === "sequel_dropped" || e.state === "dropped");
  const freshAll = filtered.filter((e) => e.state === "new");
  const fresh = hideSequels ? freshAll.filter((e) => !e.prequelTitle && !e.courLabel) : freshAll;
  const hiddenSequels = freshAll.length - fresh.length;

  const add = async (e: SeasonEntry, into?: number) => {
    const r = await run(
      () =>
        api<{ mediaId: number; href: string; folded: boolean }>("/api/anime/seasons/add", {
          body: {
            anilistId: e.id,
            malId: e.idMal,
            title: e.title,
            coverUrl: e.coverUrl,
            description: e.description,
            genres: e.genres,
            startDate: e.startDate,
            episodes: e.episodes,
            format: e.format,
            intoMediaId: into ?? null,
            romaji: e.romaji,
            spinoff: Boolean(e.spinoffOf),
          },
        }),
      { ok: (r) => (r.folded ? `Added the sequel to ${e.mine?.title}` : `Added ${e.title} to Plan to watch`) },
    );
    if (r) for (const k of active) await load(k, true);
  };

  // The season you're looking at is always the middle tab; the arrows move one season at a time.
  const tabs = [shiftSeason(key, -1), key, shiftSeason(key, 1)];
  const away = seasonIndex(key) - seasonIndex(current);
  const nowMs = now.getTime();

  return (
    <section className="as" aria-label="Anime by season">
      {gridOpen && <SeasonGrid current={current} active={active} onApply={applyGrid} onClose={() => setGridOpen(false)} />}
      {multi ? (
        <div className="as-multi">
          <button type="button" className="as-cal-btn" onClick={() => setGridOpen(true)} aria-label="Open the season calendar">▦</button>
          <div className="as-multi-list">
            <small>{multi.length} seasons together</small>
            <span>
              {multi.map((k) => (
                <button key={seasonParam(k)} type="button" className={`as-multi-chip s-${k.season.toLowerCase()}`} onClick={() => setMulti(multi.length > 2 ? multi.filter((x) => !sameSeason(x, k)) : null)} title={`Remove ${seasonLabel(k)}`}>
                  {SEASON_ICON[k.season]} {seasonLabel(k)} <i aria-hidden="true">×</i>
                </button>
              ))}
            </span>
          </div>
          <button type="button" className="btn small ghost" onClick={() => setKey(current)}>Back to this season</button>
        </div>
      ) : (
      <div className="as-head">
        <button type="button" className="as-cal-btn" onClick={() => setGridOpen(true)} aria-label="Open the season calendar" title="Season calendar: browse years, pick several seasons">▦</button>
        <button type="button" className="as-arrow" aria-label={`Back to ${seasonLabel(shiftSeason(key, -1))}`} title={`Back to ${seasonLabel(shiftSeason(key, -1))}`} onClick={() => setKey(shiftSeason(key, -1))}>
          ‹
        </button>
        <nav className="as-tabs" aria-label="Season">
          {tabs.map((t, i) => (
            <button
              key={seasonParam(t)}
              type="button"
              aria-pressed={i === 1}
              className={`as-tab s-${t.season.toLowerCase()}${i !== 1 ? " side" : ""}${sameSeason(t, current) ? " now" : ""}`}
              onClick={() => setKey(t)}
            >
              <small>{relSeason(seasonIndex(t) - seasonIndex(current))}</small>
              <span>{SEASON_ICON[t.season]} {seasonLabel(t)}</span>
            </button>
          ))}
        </nav>
        <button type="button" className="as-arrow" aria-label={`On to ${seasonLabel(shiftSeason(key, 1))}`} title={`On to ${seasonLabel(shiftSeason(key, 1))}`} onClick={() => setKey(shiftSeason(key, 1))}>
          ›
        </button>
      </div>
      )}
      {!multi && away !== 0 && (
        <button type="button" className="as-back-now" onClick={() => setKey(current)}>
          {away < 0 ? "→" : "←"} Back to this season ({seasonLabel(current)})
        </button>
      )}

      <div className="as-controls">
        <input type="search" className="input" placeholder="Search title or studio" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search this season" />
        <span className="mini-seg" role="group" aria-label="Format">
          {(["all", "tv", "movie", "other"] as Fmt[]).map((f) => (
            <button key={f} type="button" aria-pressed={fmt === f} onClick={() => setFmt(f)}>{{ all: "All", tv: "TV", movie: "Movies", other: "ONA · OVA" }[f]}</button>
          ))}
        </span>
        <select className="input" value={genre} onChange={(e) => setGenre(e.target.value)} aria-label="Genre">
          <option value="">All genres</option>
          {genre && !genres.includes(genre) && <option value={genre}>{genre}</option>}
          {genres.map((g) => <option key={g}>{g}</option>)}
        </select>
        <button type="button" className="chip as-seq-toggle" aria-pressed={hideSequels} onClick={() => setHideSequels(!hideSequels)} title="Hide later seasons of shows you haven't watched. Sequels of your own shows always stay.">
          {hideSequels ? "Sequels hidden" : "Hide sequels"}
        </button>
        <ImdbSlider value={minImdb} onChange={setMinImdb} unrated={keepUnrated} onUnrated={setKeepUnrated} unratedLabel="Keep shows IMDb hasn't scored" />
        <label className="as-sort">
          Sort
          <select className="input" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            <option value="popularity">Most popular</option>
            <option value="imdb">IMDb score</option>
            <option value="mal">MAL score</option>
            <option value="anilist">AniList score</option>
            <option value="date">Start date</option>
          </select>
        </label>
      </div>

      {!view && loading && <div className="as-grid">{Array.from({ length: 8 }, (_, i) => <div key={i} className="as-card skel" />)}</div>}
      {view?.error && <p className="as-error">{view.error}</p>}
      {stillLoading > 0 && <p className="as-loading-note">Loading {stillLoading} more {stillLoading === 1 ? "season" : "seasons"}…</p>}
      {pending && <ImdbBar p={imdbProg} season={multi ? cache[pendingParam!]?.label : undefined} left={pendingParams.length} />}
      {view && !view.error && view.entries.length === 0 && <p className="empty-state">Nothing listed for {view.label} yet.</p>}

      {yours.length > 0 && (
        <div className="as-group">
          <h2>Your shows <span className="as-count">{yours.length}</span></h2>
          <div className="as-mine">
            {yours.map((e) => <MineRow key={e.id} e={e} now={nowMs} busy={busy} onAdd={add} onOpen={setOpen} />)}
          </div>
        </div>
      )}

      {(fresh.length > 0 || hiddenSequels > 0) && (
        <div className="as-group">
          <h2>{multi ? "From these seasons" : sameSeason(key, current) ? "Airing this season" : key.year * 4 + ["WINTER", "SPRING", "SUMMER", "FALL"].indexOf(key.season) > current.year * 4 + ["WINTER", "SPRING", "SUMMER", "FALL"].indexOf(current.season) ? "Coming up" : "From that season"} <span className="as-count">{fresh.length} new to you</span>
            {hiddenSequels > 0 && (
              <button type="button" className="as-hidden-note" onClick={() => setHideSequels(false)}>
                {hiddenSequels} {hiddenSequels === 1 ? "sequel" : "sequels"} hidden · show
              </button>
            )}</h2>
          <div className="as-grid">
            {fresh.map((e) => <Card key={e.id} e={e} now={nowMs} busy={busy} onAdd={add} onOpen={setOpen} />)}
          </div>
        </div>
      )}

      {dropped.length > 0 && (
        <div className="as-group dim">
          <h2>
            From shows you dropped <span className="as-count">{dropped.length}</span>
            <button type="button" className="btn small ghost" onClick={() => setShowDropped(!showDropped)} aria-expanded={showDropped}>{showDropped ? "Hide" : "Show"}</button>
          </h2>
          {showDropped && <div className="as-mine">{dropped.map((e) => <MineRow key={e.id} e={e} now={nowMs} busy={busy} onAdd={add} onOpen={setOpen} />)}</div>}
        </div>
      )}

      {open && <Sheet e={open} now={nowMs} busy={busy} onAdd={add} onClose={() => setOpen(null)} />}
    </section>
  );
}

/** The IMDb lookup's progress: IMDb's title list is big, so the first look at a season takes a while. */
function ImdbBar({ p, season, left = 1 }: { p: { stage: string; fraction: number | null } | null; season?: string; left?: number }) {
  const pct = p?.fraction != null ? Math.max(1, Math.min(100, Math.round(p.fraction * 100))) : null;
  return (
    <div className="as-imdb-load" role="progressbar" aria-label="Finding IMDb scores" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
      <div className="as-imdb-top">
        <span><b>IMDb</b> Finding IMDb scores for {season ?? "this season"}{left > 1 ? ` (${left} seasons to go)` : ""}</span>
        <span className="as-imdb-pct">{pct != null ? `${pct}%` : "…"}</span>
      </div>
      <div className={`as-imdb-track${pct == null ? " indet" : ""}`}><i style={pct != null ? { width: `${pct}%` } : undefined} /></div>
      <span className="as-imdb-stage">{p?.stage ?? "Starting"} · the shows are all here already; scores fill in when it&apos;s done</span>
    </div>
  );
}

function Cover({ e }: { e: SeasonEntry }) {
  const [failed, setFailed] = useState(false);
  const src = posterSrc(e.coverUrl);
  return (
    <span className="as-cover" style={{ ["--tint" as string]: e.color ?? "#333" }}>
      {src && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />
      ) : (
        <span className="rel-noposter">{e.title}</span>
      )}
    </span>
  );
}

function Scores({ e }: { e: SeasonEntry }) {
  if (e.malScore == null && e.averageScore == null && e.imdbRating == null) return <span className="as-score none">Not scored yet</span>;
  return (
    <span className="as-scores">
      {e.imdbRating != null && (
        <a
          className="as-score imdb"
          href={`https://www.imdb.com/title/${e.imdbId}/`}
          target="_blank"
          rel="noreferrer"
          title={`${e.imdbScope === "series" ? "IMDb score for the whole show" : "IMDb score"}${e.imdbVotes ? ` · ${e.imdbVotes.toLocaleString()} votes` : ""}`}
        >
          <b>IMDb</b> {e.imdbRating.toFixed(1)}
          {e.imdbScope === "series" && <small>series</small>}
        </a>
      )}
      {e.malScore != null && <span className="as-score mal" title={e.malMembers ? `${e.malMembers.toLocaleString()} MyAnimeList members` : undefined}>★ {e.malScore.toFixed(2)} <small>MAL</small></span>}
      {e.averageScore != null && <span className="as-score ani">{e.averageScore}% <small>AniList</small></span>}
    </span>
  );
}

function meta(e: SeasonEntry) {
  return [e.format ? FORMAT_LABEL[e.format] ?? e.format : null, e.episodes ? `${e.episodes} eps` : null, e.studios[0]].filter(Boolean).join(" · ");
}

interface RowProps {
  e: SeasonEntry;
  now: number;
  busy: boolean;
  onAdd: (e: SeasonEntry, into?: number) => void;
  onOpen?: (e: SeasonEntry) => void;
}

const isSequel = (e: SeasonEntry) => (e.state === "sequel" || e.state === "sequel_dropped") && e.mine && !e.mine.segmentLabel;

function Action({ e, busy, onAdd }: Omit<RowProps, "now">) {
  const m = e.mine;
  if (isSequel(e) && m) {
    // Shows linked to TVmaze/TMDB get new seasons added by the automatic episode check.
    if (m.autoSync)
      return (
        <span className="as-acts">
          <span className="as-auto">↻ Added to {m.title} automatically when it airs</span>
          <Link className="btn small ghost" href={m.href}>Open</Link>
        </span>
      );
    return (
      <span className="as-acts">
        <button type="button" className="btn small primary" disabled={busy} onClick={() => onAdd(e, m.mediaId)} title={`Adds ${e.courLabel ?? "it"} to ${m.title} as its next season`}>+ Add sequel</button>
        <Link className="btn small ghost" href={m.href}>Open</Link>
      </span>
    );
  }
  if (m)
    return (
      <span className="as-acts">
        <Link className={`btn small${e.state === "continue" ? " primary" : ""}`} href={m.href}>{e.state === "continue" ? "Continue watching" : e.state === "seen" ? "View" : "Open"}</Link>
      </span>
    );
  return (
    <span className="as-acts">
      <button type="button" className="btn small" disabled={busy} onClick={() => onAdd(e)}>+ Plan to watch</button>
    </span>
  );
}

/** "Sequel · Season 3" (and what it follows), so a continuation never looks like a new show. */
function SequelTag({ e }: { e: SeasonEntry }) {
  if (e.spinoffOf) return <span className="as-seq spin" title={`A separate show set in the world of ${e.spinoffOf}`}>Spin-off of {e.spinoffOf}</span>;
  if (!e.prequelTitle && !e.courLabel) return null;
  const label = e.courLabel && e.courLabel !== "Sequel" ? `Sequel · ${e.courLabel}` : "Sequel";
  return <span className="as-seq">{label}</span>;
}

function Titles({ e, onOpen, as = "row" }: { e: SeasonEntry; onOpen?: (e: SeasonEntry) => void; as?: "row" | "card" }) {
  return (
    <span className="as-titles">
      <button type="button" className={`as-${as}-title`} onClick={() => onOpen?.(e)}>{e.title}</button>
      {e.romaji && e.romaji.toLowerCase() !== e.title.toLowerCase() && <span className="as-romaji">{e.romaji}</span>}
    </span>
  );
}

/** One of your shows: what this season means for you, with progress. */
function MineRow({ e, now, busy, onAdd, onOpen }: RowProps) {
  const m = e.mine!;
  const st = STATE[e.state];
  const segDone = m.segmentTotal ? m.segmentWatched! / m.segmentTotal : null;
  const allDone = m.total ? m.watched / m.total : 0;
  const earlier = m.status === "completed" ? "You finished everything before it" : m.status === "dropped" ? "You dropped it" : m.total ? `${m.watched}/${m.total} eps watched so far` : "";
  const line = isSequel(e)
    ? earlier
    : m.segmentLabel && e.courLabel
      ? `${m.segmentLabel} of ${m.title} · ${m.segmentWatched}/${m.segmentTotal} eps`
      : m.segmentLabel
        ? `${m.segmentWatched}/${m.segmentTotal} eps watched`
        : `${m.watched}/${m.total || "?"} eps watched`;
  const air = airing(e, now);
  return (
    <article className={`as-row t-${st.tone}`}>
      <button type="button" className="as-row-cover" onClick={() => onOpen?.(e)} aria-label={`About ${e.title}`}><Cover e={e} /></button>
      <div className="as-row-main">
        <span className="as-tags">
          <span className={`as-state t-${st.tone}`}>{st.label}</span>
          <SequelTag e={e} />
          {air && <span className="as-air-tag">{air}</span>}
        </span>
        {e.seasonTag && <span className="as-season-tag">{e.seasonTag}</span>}
        <Titles e={e} onOpen={onOpen} />
        {e.prequelTitle && <span className="as-follows">Follows <b>{m.title !== e.prequelTitle && isSequel(e) ? `${e.prequelTitle} (${m.title})` : e.prequelTitle}</b></span>}
        <span className="as-meta">{meta(e)}</span>
        {line && <span className="as-line">{line}</span>}
        <span className="as-prog" aria-hidden><i style={{ width: `${Math.round((segDone ?? allDone) * 100)}%` }} /></span>
      </div>
      <div className="as-row-foot">
        <Scores e={e} />
        <Action e={e} busy={busy} onAdd={onAdd} />
      </div>
    </article>
  );
}

function Card({ e, now, busy, onAdd, onOpen }: RowProps) {
  const air = airing(e, now);
  return (
    <article className="as-card" style={{ ["--tint" as string]: e.color ?? "#444" }}>
      <button type="button" className="as-card-cover" onClick={() => onOpen?.(e)} aria-label={`About ${e.title}`}>
        <Cover e={e} />
        {air && <span className="as-air">{air}</span>}
      </button>
      <div className="as-card-body">
        {e.seasonTag && <span className="as-season-tag">{e.seasonTag}</span>}
        <SequelTag e={e} />
        <Titles e={e} onOpen={onOpen} as="card" />
        <span className="as-meta">{meta(e)}</span>
        {e.genres.length > 0 && <span className="as-genres">{e.genres.slice(0, 3).join(" · ")}</span>}
        <span className="as-card-foot">
          <Scores e={e} />
          <Action e={e} busy={busy} onAdd={onAdd} />
        </span>
      </div>
    </article>
  );
}

function Sheet({ e, now, busy, onAdd, onClose }: RowProps & { onClose: () => void }) {
  useEffect(() => {
    const k = (ev: KeyboardEvent) => ev.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  const st = STATE[e.state];
  return (
    <div className="as-sheet-bg" onClick={onClose}>
      <div className="as-sheet panel" role="dialog" aria-modal="true" aria-label={e.title} onClick={(ev) => ev.stopPropagation()}>
        <button type="button" className="as-close" onClick={onClose} aria-label="Close">×</button>
        <div className="as-sheet-top">
          <Cover e={e} />
          <div>
            {st.label && <span className={`as-state t-${st.tone}`}>{st.label}</span>}
            <h2>{e.title}</h2>
            {e.romaji && e.romaji !== e.title && <p className="hint">{e.romaji}</p>}
            <p className="as-meta">{meta(e)}{e.source ? ` · from ${e.source.replace(/_/g, " ").toLowerCase()}` : ""}</p>
            {airing(e, now) && <p className="as-meta">{airing(e, now)}</p>}
            <SequelTag e={e} />
            {e.prequelTitle && <p className="as-meta">Follows <b>{e.prequelTitle}</b></p>}
            <Scores e={e} />
            <p className="as-genres">{e.genres.join(" · ")}</p>
          </div>
        </div>
        {e.description && <p className="as-desc">{e.description}</p>}
        <div className="as-sheet-acts">
          <Action e={e} busy={busy} onAdd={onAdd} />
          {e.siteUrl && <a className="btn small ghost" href={e.siteUrl} target="_blank" rel="noreferrer">AniList ↗</a>}
          {e.idMal && <a className="btn small ghost" href={`https://myanimelist.net/anime/${e.idMal}`} target="_blank" rel="noreferrer">MyAnimeList ↗</a>}
          {e.imdbId && <a className="btn small ghost" href={`https://www.imdb.com/title/${e.imdbId}/`} target="_blank" rel="noreferrer">IMDb ↗</a>}
        </div>
      </div>
    </div>
  );
}
