"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/client/api";
import { mediaHref } from "@/lib/domain/links";
import type { ReleaseItem, ReleaseRanking as Ranking } from "@/lib/repo/releaseRanking";
import { Poster } from "../Poster";
import { useToast } from "../Toasts";

/**
 * Release-year rankings: the movies that came out in a year, ranked by your rating, with a
 * month filter. Movies tied on a rating can be arranged by hand (▲▼), and there are two
 * looks: a numbered list and a Letterboxd-style poster grid.
 */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
type Look = "list" | "posters";

/** ★★★★½ for a 4.5 */
export function starText(r: number): string {
  return "★".repeat(Math.floor(r)) + (r % 1 ? "½" : "");
}

const dateText = (d: string | null) => (d ? new Date(d + "T12:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" }) : null);

export function ReleaseRanking({ initial, month: month0 }: { initial: Ranking; month: number | null }) {
  const toast = useToast();
  const [data, setData] = useState(initial);
  const [month, setMonthState] = useState<number | null>(month0);
  const [look, setLook] = useState<Look>("list");
  // Just one rating (e.g. only your 5-star movies), still numbered by their place overall
  const [stars, setStars] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => setData(initial), [initial]);
  useEffect(() => {
    const l = window.localStorage.getItem("release-rank-look");
    if (l === "list" || l === "posters") setLook(l);
  }, []);
  const pickLook = (l: Look) => {
    setLook(l);
    window.localStorage.setItem("release-rank-look", l);
  };
  const setMonth = (m: number | null) => {
    setMonthState(m);
    if (stars != null && !ranked.some((i) => i.rating === stars && (!m || i.month === m))) setStars(null);
    const u = new URL(window.location.href);
    if (m) u.searchParams.set("month", String(m));
    else u.searchParams.delete("month");
    window.history.replaceState(null, "", u);
  };

  const { year, ranked, unrated, years } = data;
  const counts = useMemo(() => {
    const c = Array.from({ length: 12 }, () => 0);
    for (const i of ranked) if (i.month) c[i.month - 1]++;
    return c;
  }, [ranked]);
  const inMonth = month ? ranked.filter((i) => i.month === month) : ranked;
  const starCounts = useMemo(() => {
    const c = new Map<number, number>();
    for (const i of inMonth) c.set(i.rating!, (c.get(i.rating!) ?? 0) + 1);
    return [...c].sort((a, b) => b[0] - a[0]);
  }, [inMonth]);
  const shown = stars != null ? inMonth.filter((i) => i.rating === stars) : inMonth;
  const placeOf = new Map(inMonth.map((i, n) => [i.id, n + 1]));
  const shownUnrated = month ? unrated.filter((i) => i.month === month) : unrated;
  const undated = month ? 0 : ranked.filter((i) => !i.month).length;

  // Ties: neighbours (in what's shown) with the same rating can swap places.
  const tiedWith = (idx: number, dir: -1 | 1) => {
    const other = shown[idx + dir];
    return other && other.rating === shown[idx].rating ? other : null;
  };
  const move = (idx: number, dir: -1 | 1) => {
    const a = shown[idx];
    const b = tiedWith(idx, dir);
    if (!b) return;
    const order = ranked.map((i) => i.id);
    const ia = order.indexOf(a.id);
    const ib = order.indexOf(b.id);
    [order[ia], order[ib]] = [order[ib], order[ia]];
    const byId = new Map(ranked.map((i) => [i.id, i]));
    setData({ ...data, ranked: order.map((id) => byId.get(id)!) });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      try {
        const r = await api<{ ranking: Ranking }>("/api/rankings/releases", { method: "PUT", body: { year, order } });
        setData(r.ranking);
      } catch (e) {
        toast.push("error", `Not saved: ${(e as Error).message}`);
      }
    }, 400);
  };
  const ties = new Set<number>();
  shown.forEach((it, i) => (tiedWith(i, -1) || tiedWith(i, 1)) && ties.add(it.id));

  const scope = month ? `${MONTH_FULL[month - 1]} ${year}` : String(year);
  const thisYear = new Date().getFullYear();
  const yearList = years.some((y) => y.year === year) ? years : [{ year, count: 0 }, ...years].sort((a, b) => b.year - a.year);

  return (
    <div className="rr">
      <div className="rr-years" role="tablist" aria-label="Release year">
        {yearList.map((y) => (
          <Link key={y.year} href={`/rankings?view=releases&year=${y.year}`} role="tab" aria-selected={y.year === year} className="rr-year" scroll={false}>
            {y.year}
            <small>{y.count}</small>
          </Link>
        ))}
      </div>

      <div className="rr-bar">
        <div className="rr-months" role="tablist" aria-label="Month">
          <button type="button" role="tab" aria-selected={!month} onClick={() => setMonth(null)}>
            Whole year <small>{ranked.length}</small>
          </button>
          {MONTHS.map((m, i) => (
            <button key={m} type="button" role="tab" aria-selected={month === i + 1} disabled={!counts[i] && month !== i + 1} onClick={() => setMonth(i + 1)}>
              {m} {counts[i] > 0 && <small>{counts[i]}</small>}
            </button>
          ))}
        </div>
        {starCounts.length > 1 && (
          <span className="rr-stars-filter" role="group" aria-label="Only this rating">
            <button type="button" aria-pressed={stars == null} onClick={() => setStars(null)}>All</button>
            {starCounts.map(([r, n]) => (
              <button key={r} type="button" aria-pressed={stars === r} onClick={() => setStars(stars === r ? null : r)} aria-label={`Only ${r}-star movies (${n})`}>
                <span className="rr-stars-glyph">{starText(r)}</span> <small>{n}</small>
              </button>
            ))}
          </span>
        )}
        <span className="mini-seg" role="group" aria-label="Look">
          <button type="button" aria-pressed={look === "list"} onClick={() => pickLook("list")}>☰ List</button>
          <button type="button" aria-pressed={look === "posters"} onClick={() => pickLook("posters")}>▦ Posters</button>
        </span>
      </div>

      <header className="rr-head">
        <h2>
          {stars != null ? `Your ${starText(stars)} from ${scope}` : `Best of ${scope}`}
          <span className="hint">
            {shown.length ? `${shown.length} ${shown.length === 1 ? "movie" : "movies"} released ${month ? "that month" : "that year"}, by your rating` : ""}
            {undated > 0 ? ` · ${undated} with only a year, so they're in the whole year only` : ""}
          </span>
        </h2>
        {ties.size > 0 && look === "list" && <p className="rr-tie-hint">Tied on a rating? Use ▲▼ to put them in your order.</p>}
        {ties.size > 0 && look === "posters" && <p className="rr-tie-hint">Arrange ties in the list view.</p>}
      </header>

      {shown.length === 0 ? (
        <div className="rank-empty">
          <p>
            {year > thisYear ? "Nothing out yet." : `No rated movies from ${scope} yet.`} Movies count for the year they were released, whenever you watched
            them.
          </p>
        </div>
      ) : look === "list" ? (
        <ol className="rr-list">
          {shown.map((it, i) => (
            <Row key={it.id} it={it} place={placeOf.get(it.id) ?? i + 1} tied={ties.has(it.id)} up={tiedWith(i, -1) ? () => move(i, -1) : null} down={tiedWith(i, 1) ? () => move(i, 1) : null} />
          ))}
        </ol>
      ) : (
        <ol className="rr-grid">
          {shown.map((it, i) => (
            <li key={it.id} className={(placeOf.get(it.id) ?? i + 1) <= 3 ? `top top-${placeOf.get(it.id) ?? i + 1}` : undefined}>
              <Link href={mediaHref(it)} className="rr-grid-poster" title={it.title}>
                <Poster url={it.posterUrl} title={it.title} />
                <span className="rr-grid-n">{placeOf.get(it.id) ?? i + 1}</span>
              </Link>
              <span className="rr-grid-stars" aria-label={`${it.rating} stars`}>{starText(it.rating!)}</span>
            </li>
          ))}
        </ol>
      )}

      {shownUnrated.length > 0 && stars == null && (
        <section className="rr-unrated">
          <h3>Seen, not rated yet <span className="hint">Rate them to rank them</span></h3>
          <div className="rr-unrated-list">
            {shownUnrated.map((it) => (
              <Link key={it.id} href={mediaHref(it)} className="rr-unrated-item">
                <Poster url={it.posterUrl} title={it.title} />
                <span>{it.title}</span>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function Row({ it, place, tied, up, down }: { it: ReleaseItem; place: number; tied: boolean; up: (() => void) | null; down: (() => void) | null }) {
  return (
    <li className={`rr-row${place <= 3 ? ` top top-${place}` : ""}${tied ? " tied" : ""}`}>
      <span className="rr-n">{place}</span>
      <Link href={mediaHref(it)} className="rr-poster"><Poster url={it.posterUrl} title={it.title} /></Link>
      <span className="rr-main">
        <Link href={mediaHref(it)} className="rr-title">{it.title}</Link>
        <span className="rr-meta">{dateText(it.releaseDate) ?? it.year ?? ""}{it.imdb != null && <span className="imdb-badge"><b>IMDb</b> {it.imdb.toFixed(1)}</span>}</span>
      </span>
      <span className="rr-stars" aria-label={`${it.rating} stars`}>{starText(it.rating!)}</span>
      <span className="rr-move">
        {(up || down) && (
          <>
            <button type="button" onClick={up ?? undefined} disabled={!up} aria-label={`Move ${it.title} up among the ties`}>▲</button>
            <button type="button" onClick={down ?? undefined} disabled={!down} aria-label={`Move ${it.title} down among the ties`}>▼</button>
          </>
        )}
      </span>
    </li>
  );
}
