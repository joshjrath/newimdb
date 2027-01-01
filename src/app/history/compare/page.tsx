import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { getDb } from "@/lib/db";
import { timeZoneOf } from "@/lib/analytics/ledger";
import { addDays, todayIn } from "@/lib/analytics/time";
import { comparePeriods, type PeriodProfile } from "@/lib/s5/history/profile";
import { S5_ROUTES } from "@/lib/s5/contracts";
import { BasisChip, Empty, fmtDay, Thumb, Bar } from "@/components/s5/history/ui";

export const metadata = { title: "Compare periods · Time Machine" };
export const dynamic = "force-dynamic";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
function parseRange(v: string | undefined, fallback: { from: string; to: string }) {
  const m = /^(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$/.exec(v ?? "");
  let from = m?.[1] ?? fallback.from, to = m?.[2] ?? fallback.to;
  if (!DAY.test(from) || !DAY.test(to) || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) ({ from, to } = fallback);
  if (from > to) [from, to] = [to, from];
  return { from, to, label: `${fmtDay(from, { day: "numeric", month: "short", year: "numeric" })} – ${fmtDay(to, { day: "numeric", month: "short", year: "numeric" })}` };
}

function Column({ p, side }: { p: PeriodProfile; side: "a" | "b" }) {
  return (
    <section className={`panel tm-card tm-col tm-col-${side}`} aria-label={p.range.label}>
      <h2>{p.range.label}</h2>
      {p.notRecordedBefore ? <p className="tm-note">Not recorded before {fmtDay(p.notRecordedBefore)} — the start of this period is unknown, not empty.</p> : null}
      {p.empty ? <Empty title="Nothing recorded in this period" /> : (
        <>
          <dl className="tm-kpis">
            <div><dt>Titles</dt><dd>{p.titles.length}</dd></div>
            <div><dt>Active days</dt><dd>{p.facts.activeDays}</dd></div>
            <div><dt>Films</dt><dd>{p.facts.films}</dd></div>
            <div><dt>Episodes</dt><dd>{p.facts.episodes.tv + p.facts.episodes.anime}</dd></div>
          </dl>
          <p className="tm-note">
            Ratings recorded then: {p.recorded.ratings.length ? <strong>{p.recorded.avg}★ ({p.recorded.ratings.length})</strong> : "none recorded"}. Today&apos;s ratings of these titles: {p.current.avg != null ? <strong>{p.current.avg}★ ({p.current.rated})</strong> : "—"} <BasisChip basis="current" />
          </p>
          <h3>Defining titles</h3>
          <ul className="tm-mini">{p.defining.map((t) => <li key={t.id}><Thumb url={t.posterUrl} title={t.title} /><Link href={t.href}>{t.title}</Link> <span className="muted">· {t.activity} records</span></li>)}</ul>
          {p.franchises.length ? <><h3>Franchises</h3><ul className="tm-list">{p.franchises.slice(0, 5).map((f) => <li key={f.id}><Link href={`/franchises/${f.id}`}>{f.name}</Link> <span className="muted">· {f.activity} records</span></li>)}</ul></> : null}
          {p.genres.length ? <><h3>Genres (share of titles)</h3><ul className="tm-list">{p.genres.slice(0, 6).map((g) => <li key={g.genre}>{g.genre} <Bar value={g.share} max={1} /> <span className="muted">{Math.round(g.share * 100)}%{g.enjoyment != null ? ` · ${g.enjoyment >= 0 ? "+" : ""}${g.enjoyment}★ vs your average (${g.rated} rated, as of now)` : ""}</span></li>)}</ul></> : null}
          {p.memories.length ? <><h3>Memories &amp; journal</h3><ul className="tm-list">{p.memories.slice(0, 4).map((e) => <li key={e.key}>{e.href ? <Link href={e.href}>{e.title}</Link> : e.title} <span className="muted">· {fmtDay(e.day)}</span></li>)}</ul></> : null}
        </>
      )}
    </section>
  );
}

export default async function ComparePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwnerPage("/history/compare");
  const sp = await searchParams;
  const db = getDb();
  const today = todayIn(timeZoneOf(db));
  const y = Number(today.slice(0, 4));
  const a = parseRange(sp.af && sp.at ? `${sp.af}_${sp.at}` : sp.a, { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` });
  const b = parseRange(sp.bf && sp.bt ? `${sp.bf}_${sp.bt}` : sp.b, { from: `${y}-01-01`, to: today });
  const cmp = comparePeriods(a, b, db);
  const presets = [
    { label: "This year vs last year", a: `${y - 1}-01-01_${y - 1}-12-31`, b: `${y}-01-01_${today}` },
    { label: "Last 90 days vs a year earlier", a: `${addDays(today, -454)}_${addDays(today, -365)}`, b: `${addDays(today, -89)}_${today}` },
    { label: `${y - 1} vs ${y - 2}`, a: `${y - 2}-01-01_${y - 2}-12-31`, b: `${y - 1}-01-01_${y - 1}-12-31` },
  ];
  const maxShift = Math.max(0.01, ...cmp.genreShifts.map((g) => Math.abs(g.delta)));
  return (
    <Shell active="stats">
      <header className="page-head">
        <div>
          <p className="eyebrow"><Link href={S5_ROUTES.timeMachine}>Time Machine</Link></p>
          <h1>Compare two periods</h1>
          <p className="sub">Same rules for both: recorded dates only; ratings recorded at the time kept apart from today&apos;s ratings.</p>
        </div>
      </header>
      <section className="tm-controls" aria-label="Choose periods">
        <div className="filter-pills">{presets.map((p) => <Link key={p.label} className="chip" href={`?a=${p.a}&b=${p.b}`}>{p.label}</Link>)}</div>
        <CompareForm a={a} b={b} />
      </section>
      <div className="tm-compare">
        <Column p={cmp.a} side="a" />
        <Column p={cmp.b} side="b" />
      </div>
      <section className="panel tm-card" aria-labelledby="cmp-shift">
        <h2 id="cmp-shift">What changed</h2>
        {cmp.genreShifts.length ? (
          <ul className="tm-list tm-shifts">
            {cmp.genreShifts.map((g) => (
              <li key={g.genre}><span>{g.genre}</span> <Bar value={g.delta} max={maxShift} tone={g.delta >= 0 ? "up" : "down"} label={`${g.delta >= 0 ? "up" : "down"} ${Math.abs(Math.round(g.delta * 100))} points`} /> <span className="muted">{Math.round(g.a * 100)}% → {Math.round(g.b * 100)}%</span></li>
            ))}
          </ul>
        ) : <p className="muted">No genre data in either period.</p>}
        {cmp.typeShifts.length ? <p className="tm-note">{cmp.typeShifts.map((t) => `${t.label}: ${t.a} → ${t.b}`).join(" · ")}</p> : null}
        {cmp.shared.length ? <p className="tm-note">In both periods: {cmp.shared.slice(0, 8).map((t) => t.title).join(", ")}.</p> : null}
        <ul className="tm-notes">{cmp.notes.map((n) => <li key={n}>{n}</li>)}</ul>
      </section>
    </Shell>
  );
}

function CompareForm({ a, b }: { a: { from: string; to: string }; b: { from: string; to: string } }) {
  return (
    <form className="tm-custom tm-compare-form" method="get" action="/history/compare" aria-label="Custom periods">
      <label>A from <input type="date" name="af" defaultValue={a.from} /></label>
      <label>to <input type="date" name="at" defaultValue={a.to} /></label>
      <label>B from <input type="date" name="bf" defaultValue={b.from} /></label>
      <label>to <input type="date" name="bt" defaultValue={b.to} /></label>
      <button className="btn small" type="submit">Compare</button>
    </form>
  );
}
