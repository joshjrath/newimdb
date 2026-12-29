"use client";
import Link from "next/link";
import { ImdbSlider, passesImdb } from "@/components/ImdbSlider";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, posterSrc } from "@/lib/client/api";
import { useAction } from "../useAction";
import { formatDate } from "@/lib/format";
import {
  RELEASE_RANGES,
  RELEASE_REGIONS,
  hypeColor,
  hypeLabel,
  addDays,
  daysBetween,
  relativeDay,
  weekOf,
  type Anticipated,
  type AnticipationStats,
  type ReleaseMine,
  type ReleaseMovie,
  type ReleaseTimeline,
} from "@/lib/domain/releases";
import { WantEditor, type EditTarget } from "./WantEditor";
import { Ring } from "../Ring";

type Person = { id: number; name: string };
type Kind = "cinema" | "limited" | "digital";
interface Event {
  key: string;
  date: string;
  kind: Kind;
  movie: ReleaseMovie;
}

const localToday = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const parts = (iso: string) => {
  const d = new Date(iso + "T12:00:00Z");
  return { wd: WD[d.getUTCDay()], day: d.getUTCDate(), mon: MON[d.getUTCMonth()], year: d.getUTCFullYear() };
};
const KIND_LABEL: Record<Kind, string> = { cinema: "In cinemas", limited: "Limited", digital: "Digital" };

function stored<T extends string>(key: string, fallback: T, ok: readonly string[]): T {
  if (typeof window === "undefined") return fallback;
  const v = window.localStorage.getItem(key);
  return v && ok.includes(v) ? (v as T) : fallback;
}

export function ReleaseCalendar({
  people,
  lists,
  defaultRegion,
  initialTab,
  initialWatchlist,
}: {
  people: Person[];
  lists: Person[];
  defaultRegion: string;
  initialTab: "timeline" | "watchlist";
  initialWatchlist: { items: Anticipated[]; stats: AnticipationStats };
}) {
  const [tab, setTab] = useState(initialTab);
  const [watch, setWatch] = useState(initialWatchlist);
  const [editing, setEditing] = useState<EditTarget | null>(null);
  const [data, setData] = useState<ReleaseTimeline | null>(null);
  const [loading, setLoading] = useState(false);

  const regions = RELEASE_REGIONS.map(([c]) => c);
  const [range, setRange] = useState<string>("3m");
  const [region, setRegion] = useState<string>(defaultRegion);
  useEffect(() => {
    setRange(stored("rcal-range", "3m", RELEASE_RANGES.map((r) => r.key)));
    setRegion(stored("rcal-region", defaultRegion, regions));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await api<ReleaseTimeline>(`/api/calendar?range=${range}&region=${region}`));
    } catch (e) {
      setData({ region, from: localToday(), to: localToday(), fetchedAt: "", movies: [], mine: {}, error: (e as Error).message });
    } finally {
      setLoading(false);
    }
  }, [range, region]);
  useEffect(() => {
    void load();
  }, [load]);

  const reloadWatch = useCallback(async () => {
    try {
      setWatch(await api<{ items: Anticipated[]; stats: AnticipationStats }>("/api/calendar/want"));
    } catch {
      /* keep what we have */
    }
  }, []);

  const switchTab = (t: typeof tab) => {
    setTab(t);
    const u = new URL(window.location.href);
    if (t === "timeline") u.searchParams.delete("tab");
    else u.searchParams.set("tab", t);
    window.history.replaceState(null, "", u);
  };

  const openRelease = (m: ReleaseMovie) => {
    const mine = data?.mine[m.tmdbId];
    setEditing({
      movie: m,
      mediaId: mine?.mediaId,
      wanted: Boolean(mine?.wanted),
      plan: { plannedIn: mine?.plannedIn ?? null, priority: mine?.priority ?? 0, note: "", people: mine?.people.map((p) => p.id) ?? [] },
    });
  };
  const openWanted = (a: Anticipated) => {
    const fromCal = a.tmdbId ? data?.movies.find((m) => m.tmdbId === a.tmdbId) : undefined;
    setEditing({
      movie: fromCal ?? { title: a.title, posterUrl: a.posterUrl, backdropUrl: null, overview: null, genres: [], theater: a.releaseDate, digital: a.digitalDate, limited: false, tmdbId: a.tmdbId ?? undefined },
      mediaId: a.mediaId,
      wanted: true,
      plan: { plannedIn: a.plannedIn, priority: a.priority, note: a.note, people: a.people.map((p) => p.id) },
    });
  };

  const saved = (mine: ReleaseMine | null) => {
    const t = editing;
    setEditing(null);
    if (data && t?.movie.tmdbId) {
      const next = { ...data.mine };
      if (mine) next[t.movie.tmdbId] = mine;
      else if (next[t.movie.tmdbId]) next[t.movie.tmdbId] = { ...next[t.movie.tmdbId], wanted: false };
      setData({ ...data, mine: next });
    }
    void reloadWatch();
  };

  const wantedCount = watch.stats.upcoming + watch.stats.out;

  return (
    <div className="rcal">
      <div className="rcal-top">
        <nav className="seg rcal-tabs" aria-label="Calendar views">
          <a href="?" aria-current={tab === "timeline" ? "page" : undefined} onClick={(e) => (e.preventDefault(), switchTab("timeline"))}>
            Release timeline
          </a>
          <a href="?tab=watchlist" aria-current={tab === "watchlist" ? "page" : undefined} onClick={(e) => (e.preventDefault(), switchTab("watchlist"))}>
            My watchlist <span className="n">{wantedCount}</span>
          </a>
        </nav>
      </div>

      {tab === "timeline" ? (
        <Timeline
          data={data}
          loading={loading}
          range={range}
          region={region}
          setRange={(r) => (setRange(r), window.localStorage.setItem("rcal-range", r))}
          setRegion={(r) => (setRegion(r), window.localStorage.setItem("rcal-region", r))}
          onOpen={openRelease}
          reload={load}
        />
      ) : (
        <Watchlist watch={watch} onOpen={openWanted} reload={reloadWatch} goTimeline={() => switchTab("timeline")} />
      )}

      {editing && <WantEditor target={editing} people={people} lists={lists} onClose={() => setEditing(null)} onSaved={saved} />}
    </div>
  );
}

/* ─────────────────────────────────────────── timeline */

function Timeline({
  data,
  loading,
  range,
  region,
  setRange,
  setRegion,
  onOpen,
  reload,
}: {
  data: ReleaseTimeline | null;
  loading: boolean;
  range: string;
  region: string;
  setRange: (r: string) => void;
  setRegion: (r: string) => void;
  onOpen: (m: ReleaseMovie) => void;
  reload: () => void;
}) {
  const [show, setShowState] = useState<"all" | "cinema" | "digital">("cinema");
  useEffect(() => setShowState(stored("cal-show", "cinema", ["all", "cinema", "digital"])), []);
  const setShow = (v: "all" | "cinema" | "digital") => {
    setShowState(v);
    window.localStorage.setItem("cal-show", v);
  };
  const [q, setQ] = useState("");
  const [genre, setGenre] = useState<string | null>(null);
  const [onlyMine, setOnlyMine] = useState(false);
  const [everything, setEverything] = useState(false);
  const [minHype, setMinHype] = useState(0);
  // the rest of the filters come back next time too (the search box doesn't)
  const loadedFilters = useRef(false);
  useEffect(() => {
    try {
      const v = JSON.parse(window.localStorage.getItem("cal-filters") ?? "null");
      if (v && typeof v === "object") {
        if (typeof v.genre === "string") setGenre(v.genre);
        if (typeof v.onlyMine === "boolean") setOnlyMine(v.onlyMine);
        if (typeof v.everything === "boolean") setEverything(v.everything);
        if (typeof v.minHype === "number") setMinHype(v.minHype);
      }
    } catch {}
    loadedFilters.current = true;
  }, []);
  useEffect(() => {
    if (loadedFilters.current) window.localStorage.setItem("cal-filters", JSON.stringify({ genre, onlyMine, everything, minHype }));
  }, [genre, onlyMine, everything, minHype]);
  const [minImdb, setMinImdbState] = useState(0);
  const [keepUnrated, setKeepUnratedState] = useState(true);
  useEffect(() => {
    const n = Number(window.localStorage.getItem("cal-imdb"));
    if (n > 0 && n <= 10) setMinImdbState(n);
    setKeepUnratedState(window.localStorage.getItem("cal-imdb-unrated") !== "0");
  }, []);
  const setMinImdb = (n: number) => {
    setMinImdbState(n);
    window.localStorage.setItem("cal-imdb", String(n));
  };
  const setKeepUnrated = (v: boolean) => {
    setKeepUnratedState(v);
    window.localStorage.setItem("cal-imdb-unrated", v ? "1" : "0");
  };
  const [view, setViewState] = useState<"line" | "grid">("line");
  useEffect(() => setViewState(stored("cal-view", "line", ["line", "grid"])), []);
  const setView = (v: "line" | "grid") => {
    setViewState(v);
    window.localStorage.setItem("cal-view", v);
  };
  const today = localToday();

  const events = useMemo(() => {
    if (!data) return [] as Event[];
    const out: Event[] = [];
    const ql = q.trim().toLowerCase();
    for (const m of data.movies) {
      const mine = data.mine[m.tmdbId];
      if (onlyMine && !mine?.wanted) continue;
      if (!everything && !mine && (!m.posterUrl || (m.hype ?? 0) < 2.5)) continue;
      if (minHype && (m.hype ?? 0) < minHype && !mine?.wanted) continue;
      if (!passesImdb(m.imdbRating, minImdb, keepUnrated) && !mine?.wanted) continue;
      if (genre && !m.genres.includes(genre)) continue;
      if (ql && !m.title.toLowerCase().includes(ql) && !(m.originalTitle ?? "").toLowerCase().includes(ql)) continue;
      const inRange = (d: string | null): d is string => Boolean(d && d >= data.from && d <= data.to);
      if (show !== "digital" && inRange(m.theater)) out.push({ key: `${m.tmdbId}c`, date: m.theater, kind: m.limited ? "limited" : "cinema", movie: m });
      if (show !== "cinema" && inRange(m.digital)) out.push({ key: `${m.tmdbId}d`, date: m.digital, kind: "digital", movie: m });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date) || Number(Boolean(data.mine[b.movie.tmdbId]?.wanted)) - Number(Boolean(data.mine[a.movie.tmdbId]?.wanted)) || (b.movie.hype ?? 0) - (a.movie.hype ?? 0));
  }, [data, q, genre, onlyMine, show, everything, minHype, minImdb, keepUnrated]);

  // The most hyped films in this window (one card per film).
  const top = useMemo(() => {
    const seen = new Set<number>();
    return [...events]
      .sort((a, b) => (b.movie.hype ?? 0) - (a.movie.hype ?? 0))
      .filter((e) => (seen.has(e.movie.tmdbId) ? false : (seen.add(e.movie.tmdbId), true)))
      .slice(0, 10);
  }, [events]);

  const genres = useMemo(() => {
    const c = new Map<string, number>();
    for (const m of data?.movies ?? []) for (const g of m.genres) c.set(g, (c.get(g) ?? 0) + 1);
    return [...c].sort((a, b) => b[1] - a[1]).map(([g]) => g);
  }, [data]);

  const weeks = useMemo(() => {
    const w = new Map<string, Map<string, Event[]>>();
    for (const e of events) {
      const wk = weekOf(e.date);
      const days = w.get(wk) ?? new Map<string, Event[]>();
      days.set(e.date, [...(days.get(e.date) ?? []), e]);
      w.set(wk, days);
    }
    return [...w];
  }, [events]);

  const wantedIn = events.filter((e) => data?.mine[e.movie.tmdbId]?.wanted).length;

  return (
    <section className="rcal-timeline" aria-label="Upcoming releases">
      <div className="rcal-controls panel">
        <div className="rcal-range" role="group" aria-label="How far ahead">
          {RELEASE_RANGES.map((r) => (
            <button key={r.key} type="button" className="range-btn" aria-pressed={range === r.key} onClick={() => setRange(r.key)}>
              {r.label}
            </button>
          ))}
        </div>
        <div className="rcal-filters">
          <input className="input small rcal-search" type="search" placeholder="Find a movie…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search releases" />
          <div className="mini-seg" role="group" aria-label="Release type">
            {([["all", "Everything"], ["cinema", "🎬 Cinemas"], ["digital", "📺 Digital"]] as const).map(([k, l]) => (
              <button key={k} type="button" aria-pressed={show === k} onClick={() => setShow(k)}>{l}</button>
            ))}
          </div>
          <select className="select small" value={region} onChange={(e) => setRegion(e.target.value)} aria-label="Region">
            {RELEASE_REGIONS.map(([c, n]) => <option key={c} value={c}>{n}</option>)}
          </select>
          <select className="select small" value={minHype} onChange={(e) => setMinHype(Number(e.target.value))} aria-label="Minimum hype">
            <option value={0}>Any hype</option>
            <option value={5}>🔥 5+ Buzzing</option>
            <option value={7}>🔥 7+ Big</option>
            <option value={8.5}>🔥 8.5+ Events only</option>
          </select>
          <ImdbSlider value={minImdb} onChange={setMinImdb} unrated={keepUnrated} onUnrated={setKeepUnrated} unratedLabel="Keep films IMDb hasn't scored" />
          <label className="check small-check"><input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} /> Only my watchlist</label>
          <label className="check small-check"><input type="checkbox" checked={everything} onChange={(e) => setEverything(e.target.checked)} /> Include small releases</label>
        </div>
        {genres.length > 0 && (
          <div className="chips rcal-genres">
            <button type="button" className="chip" aria-pressed={genre === null} onClick={() => setGenre(null)}>All genres</button>
            {genres.slice(0, 16).map((g) => (
              <button key={g} type="button" className="chip" aria-pressed={genre === g} onClick={() => setGenre(genre === g ? null : g)}>{g}</button>
            ))}
          </div>
        )}
      </div>

      {data && !data.error && <Density data={data} events={events} />}

      {loading && !data && <div className="rcal-loading">Loading releases…</div>}
      {data?.error && (
        <div className="panel rcal-empty">
          <p>{data.error}</p>
          <button type="button" className="btn small self-start" onClick={reload}>Try again</button>
        </div>
      )}
      {data && !data.error && (
        <p className="hint rcal-summary" aria-live="polite">
          {loading ? "Refreshing… " : ""}
          <b>{events.length}</b> {events.length === 1 ? "release" : "releases"} from {formatDate(data.from)} to {formatDate(data.to)}
          {wantedIn > 0 && <> · <b className="gold">{wantedIn}</b> on your watchlist</>}
          <span className="mini-seg rcal-view" role="group" aria-label="Layout">
            <button type="button" aria-pressed={view === "line"} onClick={() => setView("line")}>⟶ Timeline</button>
            <button type="button" aria-pressed={view === "grid"} onClick={() => setView("grid")}>▦ Grid</button>
          </span>
        </p>
      )}
      {data && !data.error && top.length >= 3 && (
        <section className="hype-row panel" aria-labelledby="hype-h">
          <header>
            <h2 id="hype-h">🔥 Most anticipated</h2>
            <span className="hint">Hype 0–10 from TMDB activity (views, watchlist adds), plus IMDb votes once a film has them</span>
          </header>
          <ol className="hype-list">
            {top.map((e, k) => (
              <li key={e.key}>
                <button type="button" className={`hype-item${data.mine[e.movie.tmdbId]?.wanted ? " wanted" : ""}`} onClick={() => onOpen(e.movie)}>
                  <span className="hype-rank">{k + 1}</span>
                  <span className="hype-poster"><Img url={e.movie.posterUrl} title={e.movie.title} /></span>
                  <span className="hype-t">
                    <b>{e.movie.title}</b>
                    <small>{formatDate(e.date)} · {relativeDay(e.date, today)}</small>
                    <HypeMeter h={e.movie.hype ?? 0} />
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </section>
      )}
      {data && !data.error && !events.length && !loading && <div className="panel rcal-empty"><p>Nothing matches. Try a longer range or fewer filters.</p></div>}

      {view === "line" && data && !data.error && events.length > 0 && <LineView events={events} mine={data.mine} today={today} onOpen={onOpen} />}
      {view === "grid" && (
      <ol className="rcal-weeks">
        {weeks.map(([wk, days]) => {
          const count = [...days.values()].reduce((a, d) => a + d.length, 0);
          const p = parts(wk);
          const end = parts(addDays(wk, 6));
          return (
            <li key={wk} id={`wk-${wk}`} className="rcal-week">
              <header className="rcal-week-head">
                <h3>
                  {wk <= today && today <= addDays(wk, 6) ? "This week" : daysBetween(today, wk) <= 7 && daysBetween(today, wk) > 0 ? "Next week" : `${p.day} ${p.mon} – ${end.day} ${end.mon}`}
                </h3>
                <span className="hint">{count} {count === 1 ? "release" : "releases"}</span>
              </header>
              {[...days].map(([day, evs]) => {
                const d = parts(day);
                return (
                  <div key={day} data-day={day} className={`rcal-day${day === today ? " today" : ""}`}>
                    <div className="rcal-date" aria-label={formatDate(day)}>
                      <span className="wd">{d.wd}</span>
                      <b>{d.day}</b>
                      <span className="mon">{d.mon}</span>
                    </div>
                    <div className="rcal-cards">
                      {evs.map((e) => <ReleaseCard key={e.key} e={e} mine={data?.mine[e.movie.tmdbId]} onOpen={onOpen} />)}
                    </div>
                  </div>
                );
              })}
            </li>
          );
        })}
      </ol>
      )}
    </section>
  );
}

/**
 * The timeline as a line, left to right: one circle per release day (the day's most hyped
 * poster, sized and coloured by hype, with a count), months marked along the line. Pick a
 * day to see its films underneath.
 */
function LineView({ events, mine, today, onOpen }: { events: Event[]; mine: Record<number, ReleaseMine>; today: string; onOpen: (m: ReleaseMovie) => void }) {
  const days = useMemo(() => {
    const m = new Map<string, Event[]>();
    for (const e of events) m.set(e.date, [...(m.get(e.date) ?? []), e]);
    return [...m].map(([date, evs]) => ({ date, evs: evs.sort((a, b) => Number(Boolean(mine[b.movie.tmdbId]?.wanted)) - Number(Boolean(mine[a.movie.tmdbId]?.wanted)) || (b.movie.hype ?? 0) - (a.movie.hype ?? 0)) }));
  }, [events, mine]);
  const [picked, setPicked] = useState<string | null>(null);
  const sel = days.find((d) => d.date === picked) ?? days[0];
  const scroller = useRef<HTMLDivElement>(null);
  const nudge = (dir: number) => scroller.current?.scrollBy({ left: dir * scroller.current.clientWidth * 0.8, behavior: "smooth" });

  let lastMonth = "";
  return (
    <div className="ln panel">
      <div className="ln-wrap">
        <button type="button" className="ln-arrow left" onClick={() => nudge(-1)} aria-label="Earlier">‹</button>
        <div className="ln-scroll" ref={scroller}>
          <ol className="ln-track">
            {days.map((d, i) => {
              const p = parts(d.date);
              const top = d.evs[0].movie;
              const hype = Math.max(...d.evs.map((e) => e.movie.hype ?? 0));
              const wanted = d.evs.some((e) => mine[e.movie.tmdbId]?.wanted);
              const gap = i ? daysBetween(days[i - 1].date, d.date) : 0;
              const mon = d.date.slice(0, 7);
              const newMonth = mon !== lastMonth;
              lastMonth = mon;
              const size = Math.round(40 + hype * 3.4); // 40–74px
              return (
                <li key={d.date} className={`ln-stop${gap > 7 ? " far" : ""}`} style={{ ["--gap" as string]: `${Math.min(64, 10 + gap * 3)}px` }}>
                  {newMonth && <span className="ln-month">{p.mon}{p.year !== Number(today.slice(0, 4)) || i === 0 ? ` ${p.year}` : ""}</span>}
                  <span className="ln-date">
                    <b>{p.day}</b> {p.wd}
                    <small>{relativeDay(d.date, today)}</small>
                  </span>
                  <button
                    type="button"
                    data-day={d.date}
                    className={`ln-node${sel?.date === d.date ? " on" : ""}${wanted ? " wanted" : ""}`}
                    style={{ width: size, height: size, ["--ring" as string]: hypeColor(hype) }}
                    onClick={() => setPicked(d.date)}
                    aria-pressed={sel?.date === d.date}
                    aria-label={`${formatDate(d.date)}: ${d.evs.map((e) => e.movie.title).join(", ")}`}
                  >
                    <Img url={top.posterUrl} title={top.title} />
                    {d.evs.length > 1 && <span className="ln-count">{d.evs.length}</span>}
                    {wanted && <span className="ln-star">★</span>}
                  </button>
                  <span className="ln-title">
                    {top.title}
                    {d.evs.length > 1 && <small>+{d.evs.length - 1} more</small>}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
        <button type="button" className="ln-arrow right" onClick={() => nudge(1)} aria-label="Later">›</button>
      </div>

      {sel && (
        <div className="ln-day" aria-live="polite">
          <header>
            <h3>{formatDate(sel.date)}</h3>
            <span className="hint">{parts(sel.date).wd} · {relativeDay(sel.date, today)} · {sel.evs.length} {sel.evs.length === 1 ? "release" : "releases"}</span>
          </header>
          <div className="ln-films">
            {sel.evs.map((e) => {
              const my = mine[e.movie.tmdbId];
              return (
                <button key={e.key} type="button" className={`ln-film${my?.wanted ? " wanted" : ""}`} onClick={() => onOpen(e.movie)}>
                  <span className="ln-film-poster"><Img url={e.movie.posterUrl} title={e.movie.title} /></span>
                  <span className="ln-film-t">
                    <b>{e.movie.title}</b>
                    <small>{[KIND_LABEL[e.kind], e.movie.genres.slice(0, 2).join(" · "), e.movie.certification].filter(Boolean).join(" · ")}</small>
                    {(e.movie.hype ?? 0) > 0 && <HypeMeter h={e.movie.hype} />}
                    {my?.wanted ? (
                      <span className="rel-plan">{my.plannedIn === "theater" ? "🎬" : my.plannedIn === "streaming" ? "📺" : "★"}{my.people.length ? ` with ${my.people.map((p) => p.name).join(", ")}` : " Going"}</span>
                    ) : my?.watched ? (
                      <span className="rel-plan muted">✓ Seen</span>
                    ) : my ? (
                      <span className="rel-plan muted">In your library</span>
                    ) : (
                      <span className="rel-add">+ Want to watch</span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/** A strip across the whole range: how busy each week (or day) is, with your picks marked. Click to jump. */
function Density({ data, events }: { data: ReleaseTimeline; events: Event[] }) {
  const span = daysBetween(data.from, data.to) + 1;
  const byDay = span <= 31;
  const buckets: { key: string; label: string; n: number; wanted: number; jump: string }[] = [];
  if (byDay) {
    for (let i = 0; i < span; i++) {
      const d = addDays(data.from, i);
      const p = parts(d);
      buckets.push({ key: d, label: `${p.wd} ${p.day} ${p.mon}`, n: 0, wanted: 0, jump: weekOf(d) });
    }
  } else {
    for (let w = weekOf(data.from); w <= data.to; w = addDays(w, 7)) {
      const p = parts(w);
      buckets.push({ key: w, label: `Week of ${p.day} ${p.mon}`, n: 0, wanted: 0, jump: w });
    }
  }
  const idx = new Map(buckets.map((b, i) => [b.key, i]));
  for (const e of events) {
    const b = buckets[idx.get(byDay ? e.date : weekOf(e.date)) ?? -1];
    if (!b) continue;
    b.n++;
    if (data.mine[e.movie.tmdbId]?.wanted) b.wanted++;
  }
  const max = Math.max(1, ...buckets.map((b) => b.n));
  let lastMonth = "";
  return (
    <div className="density" role="list" aria-label="Releases over time">
      {buckets.map((b) => {
        const mon = parts(b.key).mon;
        const showMon = mon !== lastMonth;
        lastMonth = mon;
        return (
          <a
            key={b.key}
            role="listitem"
            href={`#wk-${b.jump}`}
            className={`dens${b.wanted ? " has-wanted" : ""}${b.n ? "" : " empty"}`}
            title={`${b.label}: ${b.n} releases${b.wanted ? `, ${b.wanted} on your watchlist` : ""}`}
            onClick={(e) => {
              e.preventDefault();
              // first release day at or after this bar, in whichever layout is showing
              const el = [...document.querySelectorAll<HTMLElement>("[data-day]")].find((x) => (x.dataset.day ?? "") >= b.key);
              if (el?.classList.contains("ln-node")) {
                el.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
                el.click();
              } else el?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
          >
            <span className="dens-bar" style={{ height: `${Math.max(b.n ? 8 : 3, (b.n / max) * 100)}%` }} />
            {b.wanted > 0 && <span className="dens-star" aria-hidden="true">★</span>}
            <span className="dens-x">{showMon ? mon : ""}</span>
          </a>
        );
      })}
    </div>
  );
}

function ReleaseCard({ e, mine, onOpen }: { e: Event; mine?: ReleaseMine; onOpen: (m: ReleaseMovie) => void }) {
  const m = e.movie;
  const other = e.kind === "digital" ? (m.theater ? `Cinemas ${formatDate(m.theater)}` : null) : m.digital ? `Digital ${formatDate(m.digital)}` : null;
  return (
    <button type="button" className={`rel-card k-${e.kind}${mine?.wanted ? " wanted" : ""}${mine?.watched ? " watched" : ""}`} onClick={() => onOpen(m)}>
      <span className="rel-poster">
        <Img url={m.posterUrl} title={m.title} />
        <span className={`rel-kind ${e.kind}`}>{KIND_LABEL[e.kind]}</span>
        {mine?.wanted && <span className="rel-flag" title="On your watchlist">★</span>}
        {(m.hype ?? 0) > 0 && (
          <span className="rel-hype" style={{ background: hypeColor(m.hype) }} title={`Hype ${m.hype}/10 · ${hypeLabel(m.hype)}`}>
            🔥 {m.hype.toFixed(1)}
          </span>
        )}
        {mine?.watched && <span className="rel-flag seen" title="Watched">✓</span>}
      </span>
      <span className="rel-info">
        <b className="rel-title">{m.title}</b>
        <span className="rel-meta">{[m.genres.slice(0, 2).join(" · "), m.certification].filter(Boolean).join(" · ") || "\u00a0"}</span>
        {other && <span className="rel-meta dim">{other}</span>}
        {mine?.wanted ? (
          <span className="rel-plan">
            {mine.plannedIn === "theater" ? "🎬" : mine.plannedIn === "streaming" ? "📺" : "★"}
            {mine.people.length ? ` with ${mine.people.map((p) => p.name).join(", ")}` : " Going"}
          </span>
        ) : mine ? (
          <span className="rel-plan muted">In your library</span>
        ) : (
          <span className="rel-add">+ Want to watch</span>
        )}
      </span>
    </button>
  );
}

/* ─────────────────────────────────────────── watchlist */

function Watchlist({ watch, onOpen, reload, goTimeline }: { watch: { items: Anticipated[]; stats: AnticipationStats }; onOpen: (a: Anticipated) => void; reload: () => void; goTimeline: () => void }) {
  const { items, stats: s } = watch;
  const today = localToday();
  const { busy, run } = useAction();
  const skip = async (a: Anticipated, skipped: boolean) => {
    const r = await run(() => api(`/api/calendar/want/${a.mediaId}`, { method: "PATCH", body: { skipped } }), { ok: skipped ? `Skipped ${a.title}.` : `${a.title} is back on your watchlist.` });
    if (r) reload();
  };
  const group = (st: Anticipated["state"]) => items.filter((a) => a.state === st);
  const upcoming = group("upcoming");
  const out = group("out").sort((a, b) => (b.releaseDate ?? "").localeCompare(a.releaseDate ?? ""));
  const watched = group("watched").sort((a, b) => (b.watchedOn ?? "").localeCompare(a.watchedOn ?? ""));
  const skipped = group("skipped");

  if (!items.length)
    return (
      <div className="panel rcal-empty">
        <h2>Nothing on your watchlist yet</h2>
        <p className="hint">Open the release timeline and pick the movies you want to see, where, and who with. They&apos;ll show up here with a countdown, and your Statistics will track how many you actually saw.</p>
        <button type="button" className="btn primary self-start" onClick={goTimeline}>Browse upcoming releases</button>
      </div>
    );

  return (
    <div className="watchlist">
      <section className="wl-score panel" aria-label="How your watchlist is going">
        <Ring pct={s.hitRate} label="seen" />
        <div className="wl-nums">
          <div><b>{s.watched}</b><span>watched</span></div>
          <div><b>{s.upcoming}</b><span>coming up</span></div>
          <div><b>{s.out}</b><span>out, not seen</span></div>
          <div><b>{s.theaterPlanned ? `${s.theaterKept}/${s.theaterPlanned}` : "–"}</b><span>cinema plans kept</span></div>
          <div><b>{s.averageDaysAfter != null ? `${s.averageDaysAfter}d` : "–"}</b><span>avg. after release</span></div>
          <div><b>{s.openingWeekend}</b><span>opening weekend</span></div>
        </div>
      </section>

      {out.length > 0 && (
        <section className="wl-section">
          <h2>Out now, not seen yet <span className="hint">{out.length}</span></h2>
          <div className="wl-grid">
            {out.map((a) => (
              <article key={a.mediaId} className={`wl-card out prio-${a.priority}`}>
                <WlPoster a={a} />
                <div className="wl-info">
                  <span className="out-since">Out {a.releaseDate ? relativeDay(a.releaseDate, today) : ""}</span>
                  <Link href={a.href} className="wl-title">{a.title}</Link>
                  {a.digitalDate && <span className="hint">{a.digitalDate > today ? `Digital ${relativeDay(a.digitalDate, today)}` : `On digital since ${formatDate(a.digitalDate)}`}</span>}
                  <PlanLine a={a} />
                  <div className="wl-actions">
                    <Link className="btn small primary" href={a.href}>Log it</Link>
                    <button type="button" className="btn small" onClick={() => onOpen(a)}>Edit</button>
                    <button type="button" className="btn small ghost" disabled={busy} onClick={() => skip(a, true)}>Skip it</button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {upcoming.length > 0 && (
        <section className="wl-section">
          <h2>Coming up <span className="hint">{upcoming.length}</span></h2>
          <div className="wl-grid">
            {upcoming.map((a) => {
              const d = a.releaseDate ? daysBetween(today, a.releaseDate) : null;
              return (
                <article key={a.mediaId} className={`wl-card prio-${a.priority}`}>
                  <WlPoster a={a} />
                  <div className="wl-info">
                    <div className="wl-count">
                      {d == null ? <b>TBA</b> : d === 0 ? <b>Today</b> : <><b>{d}</b><span>{d === 1 ? "day" : "days"}</span></>}
                    </div>
                    <Link href={a.href} className="wl-title">{a.title}</Link>
                    <span className="hint">{a.releaseDate ? formatDate(a.releaseDate) : "No date yet"}{a.priority === 2 ? " · ★ Must see" : ""}</span>
                    <PlanLine a={a} />
                    <div className="wl-actions">
                      <button type="button" className="btn small" onClick={() => onOpen(a)}>Edit plans</button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {watched.length > 0 && (
        <section className="wl-section">
          <h2>Seen it <span className="hint">{watched.length}</span></h2>
          <ul className="wl-seen">
            {watched.map((a) => {
              const kept = a.plannedIn ? a.watchedIn === a.plannedIn : null;
              return (
                <li key={a.mediaId}>
                  <Link href={a.href}>
                    <WlPoster a={a} />
                    <span className="wl-seen-t">
                      <b>{a.title}</b>
                      <small>
                        {a.watchedOn ? formatDate(a.watchedOn) : "Watched"}
                        {a.daysAfter != null && ` · ${a.daysAfter === 0 ? "on release day" : `${a.daysAfter} days after release`}`}
                        {a.watchedIn && ` · ${a.watchedIn === "theater" ? "🎬 cinema" : "📺 at home"}`}
                        {kept === true && " ✓ as planned"}
                        {a.rating != null && ` · ★ ${a.rating}`}
                      </small>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {skipped.length > 0 && (
        <section className="wl-section">
          <h2>Skipped <span className="hint">{skipped.length}</span></h2>
          <div className="chips">
            {skipped.map((a) => (
              <button key={a.mediaId} type="button" className="chip" disabled={busy} onClick={() => skip(a, false)} title="Put it back on your watchlist">
                ↺ {a.title}
              </button>
            ))}
          </div>
        </section>
      )}

      {s.byPerson.length > 0 && (
        <section className="wl-section">
          <h2>Who you&apos;re going with</h2>
          <ul className="wl-people">
            {s.byPerson.map((p) => (
              <li key={p.id}>
                <span className="avatar big" aria-hidden="true">{p.name.slice(0, 1).toUpperCase()}</span>
                <b>{p.name}</b>
                <small>{p.watched} of {p.wanted} seen</small>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** A 0–10 bar with the score and its label. */
export function HypeMeter({ h }: { h: number }) {
  return (
    <span className="hype-meter" title={`Hype ${h}/10`}>
      <span className="hype-track"><span style={{ width: `${h * 10}%`, background: hypeColor(h) }} /></span>
      <b style={{ color: hypeColor(h) }}>{h.toFixed(1)}</b>
      <small>{hypeLabel(h)}</small>
    </span>
  );
}

/** A poster, or the title on a dark card when there isn't one (or it fails to load). */
function Img({ url, title }: { url: string | null; title: string }) {
  const [failed, setFailed] = useState(false);
  const src = posterSrc(url);
  return src && !failed ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />
  ) : (
    <span className="rel-noposter">{title}</span>
  );
}

function WlPoster({ a }: { a: Anticipated }) {
  return (
    <span className="wl-poster">
      <Img url={a.posterUrl} title={a.title} />
    </span>
  );
}

function PlanLine({ a }: { a: Anticipated }) {
  return (
    <div className="plan-line">
      <span className={`plan-where ${a.plannedIn ?? "tbd"}`}>{a.plannedIn === "theater" ? "🎬 Cinema" : a.plannedIn === "streaming" ? "📺 At home" : "Where? TBD"}</span>
      {a.people.length > 0 && (
        <span className="faces" title={a.people.map((p) => p.name).join(", ")}>
          {a.people.slice(0, 4).map((p) => <span key={p.id} className="avatar">{p.name.slice(0, 1).toUpperCase()}</span>)}
          <span className="faces-n">{a.people.map((p) => p.name).join(", ")}</span>
        </span>
      )}
      {a.note && <span className="plan-note">“{a.note}”</span>}
    </div>
  );
}
