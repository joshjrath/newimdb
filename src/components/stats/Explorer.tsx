"use client";
import Link from "next/link";
import { useState } from "react";
import type { Explore } from "@/lib/analytics/explore";
import { mediaHref } from "@/lib/domain/links";
import { TYPE_LABEL, type MediaType } from "@/lib/domain/types";
import { Bars, HBars, Heatmap, type Series } from "./viz/Charts";
import { KIND_VIZ, ONE } from "./viz/palette";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const hrs = (min: number) => (min === 0 ? "0 h" : min < 60 ? `${Math.round(min)} min` : `${(min / 60).toLocaleString(undefined, { maximumFractionDigits: min < 600 ? 1 : 0 })} h`);
const diaryHref = (day: string) => `/diary?m=${day.slice(0, 7)}`;
type Metric = "entries" | "estimatedMin" | "recordedMin";
const METRIC_LABEL: Record<Metric, string> = { entries: "Records", estimatedMin: "Screen time (estimated)", recordedMin: "Time logged (recorded)" };

/** Rhythm: a year heatmap, monthly trend by kind (one measure at a time) and weekdays. */
export function RhythmExplorer({ x }: { x: Explore }) {
  // Start on the latest year with at least a week of activity (early January shows last year).
  const [year, setYear] = useState(() => x.years.find((y) => x.days.filter((d) => d.day.startsWith(String(y))).length >= 7) ?? x.years[0] ?? Number(x.today.slice(0, 4)));
  const [metric, setMetric] = useState<Metric>("entries");
  const series: Series[] = x.kinds.map((k) => ({ key: k, label: TYPE_LABEL[k], color: KIND_VIZ[k] }));
  const fmt = metric === "entries" ? (n: number) => n.toLocaleString() : hrs;
  const shownKinds = metric === "estimatedMin" ? series.filter((s) => x.months.some((m) => m.estimatedMin[s.key as MediaType] > 0)) : metric === "recordedMin" ? series.filter((s) => x.months.some((m) => m.recordedMin[s.key as MediaType] > 0)) : series;
  const yearDays = x.days.filter((d) => d.day.startsWith(String(year)));
  const activeDays = yearDays.length;
  return (
    <div className="xp">
      <section className="panel xp-heat" aria-labelledby="xp-heat-h">
        <header className="xp-head">
          <div>
            <h2 id="xp-heat-h">Every day in {year}</h2>
            <p className="hint">
              Active on {activeDays} day{activeDays === 1 ? "" : "s"} · longest streak {x.streak.longest} day{x.streak.longest === 1 ? "" : "s"}
              {x.streak.current > 0 ? ` · current streak ${x.streak.current}` : ""}. Every format counts: films, episodes, chapters, issues, sessions, finishes.
            </p>
          </div>
          {x.years.length > 1 && (
            <nav className="seg small" aria-label="Year">
              {x.years.slice(0, 6).map((y) => (
                <button key={y} type="button" aria-pressed={y === year} onClick={() => setYear(y)}>{y}</button>
              ))}
            </nav>
          )}
        </header>
        <Heatmap
          year={year}
          today={x.today}
          days={yearDays.map((d) => ({ day: d.day, entries: d.entries, detail: (Object.entries(d.byType) as [MediaType, number][]).map(([k, n]) => `${n} ${TYPE_LABEL[k]}`).join(" · ") }))}
          hrefFor={diaryHref}
        />
      </section>

      <section className="panel" aria-labelledby="xp-trend-h">
        <header className="xp-head">
          <div>
            <h2 id="xp-trend-h">Month by month</h2>
            <p className="hint">{metric === "entries" ? "Records per month, by format." : metric === "estimatedMin" ? "Estimated from runtimes (films, episodes). Games and books never get estimates." : "Only time you timed or logged yourself."}</p>
          </div>
          <nav className="seg small" aria-label="Measure">
            {(Object.keys(METRIC_LABEL) as Metric[]).map((m) => (
              <button key={m} type="button" aria-pressed={m === metric} onClick={() => setMetric(m)}>{METRIC_LABEL[m]}</button>
            ))}
          </nav>
        </header>
        <Bars
          title={`Month (${METRIC_LABEL[metric]})`}
          series={shownKinds}
          format={fmt}
          empty={metric === "recordedMin" ? "No timed or logged sessions yet. Start a timer on a title, or log a session, and it shows here." : "Nothing recorded in these months."}
          data={x.months.map((m) => ({
            key: m.month,
            label: m.month.endsWith("-01") ? `${MONTHS[0]} ’${m.month.slice(2, 4)}` : MONTHS[Number(m.month.slice(5)) - 1],
            note: `${MONTHS[Number(m.month.slice(5)) - 1]} ${m.month.slice(0, 4)}`,
            values: m[metric] as Record<string, number>,
            href: `/diary?m=${m.month}`,
          }))}
        />
      </section>

      <section className="panel" aria-labelledby="xp-wd-h">
        <header className="xp-head">
          <div>
            <h2 id="xp-wd-h">Days of the week</h2>
            <p className="hint">All dated records, by the day you logged them (in your time zone).</p>
          </div>
        </header>
        <Bars title="Weekday" height={120} series={[{ key: "n", label: "Records", color: ONE }]} data={x.weekdays.map((w) => ({ key: String(w.weekday), label: WEEKDAYS[w.weekday], values: { n: w.entries } }))} />
      </section>
    </div>
  );
}

/** Taste: how you rate (by format), genres, criteria and how far you get. */
export function TasteExplorer({ x }: { x: Explore }) {
  const rated = x.ratings.reduce((a, r) => a + r.total, 0);
  const kinds = (Object.keys(KIND_VIZ) as MediaType[]).filter((k) => x.ratings.some((r) => (r.byType[k] ?? 0) > 0));
  return (
    <div className="xp xp-taste">
      <section className="panel" aria-labelledby="xp-rate-h">
        <header className="xp-head"><div><h2 id="xp-rate-h">How you rate</h2><p className="hint">{rated} rated title{rated === 1 ? "" : "s"}, half-star steps, by format.</p></div></header>
        <Bars
          title="Rating"
          height={150}
          series={kinds.map((k) => ({ key: k, label: TYPE_LABEL[k], color: KIND_VIZ[k] }))}
          data={x.ratings.map((r) => ({ key: String(r.rating), label: String(r.rating), note: `${r.rating} stars`, values: r.byType as Record<string, number> }))}
          empty="No ratings yet."
        />
      </section>
      <section className="panel" aria-labelledby="xp-genre-h">
        <header className="xp-head"><div><h2 id="xp-genre-h">Genres you spend time with</h2><p className="hint">Titles you&apos;ve started, finished or rated; your average rating beside each.</p></div></header>
        <HBars label="Genres" rows={x.genres.map((g) => ({ key: g.name, label: g.name, value: g.titles, extra: g.average != null ? `avg ${g.average.toFixed(1)}★` : undefined }))} format={(n) => `${n}`} />
      </section>
      <section className="panel" aria-labelledby="xp-comp-h">
        <header className="xp-head"><div><h2 id="xp-comp-h">How far you get</h2><p className="hint">By status, per format. Share finished is of everything you started.</p></div></header>
        {x.completion.length ? (
          <ul className="xp-comp">
            {x.completion.map((c) => {
              const started = c.completed + c.inProgress + c.onHold + c.dropped;
              const pct = started ? Math.round((c.completed / started) * 100) : 0;
              return (
                <li key={c.type}>
                  <span className="xp-comp-k"><span className="viz-swatch" style={{ background: KIND_VIZ[c.type] }} aria-hidden="true" />{TYPE_LABEL[c.type]}</span>
                  <span className="viz-htrack" role="img" aria-label={`${pct}% of started ${TYPE_LABEL[c.type]} finished`}><span style={{ width: `${pct}%`, background: KIND_VIZ[c.type] }} /></span>
                  <span className="xp-comp-n">{started ? `${pct}% finished` : "none started"}<small>{[c.completed && `${c.completed} done`, c.inProgress && `${c.inProgress} in progress`, c.onHold && `${c.onHold} on hold`, c.dropped && `${c.dropped} dropped`, c.planned && `${c.planned} planned`].filter(Boolean).join(" · ")}</small></span>
                </li>
              );
            })}
          </ul>
        ) : <p className="viz-empty">Nothing in your library yet.</p>}
      </section>
      <section className="panel" aria-labelledby="xp-crit-h">
        <header className="xp-head"><div><h2 id="xp-crit-h">Criteria</h2><p className="hint">Average of the optional criteria you scored (Rating Studio). They never change your main rating.</p></div></header>
        {x.criteria.length ? (
          <HBars label="Criteria averages" rows={x.criteria.map((c) => ({ key: c.key, label: c.label, value: c.average, extra: `${c.scored} scored` }))} format={(n) => `${n.toFixed(1)}/5`} />
        ) : (
          <p className="viz-empty">No criteria scored yet. <Link href="/studio/ratings">Set them up in Rating Studio</Link>.</p>
        )}
      </section>
    </div>
  );
}

/** Shared spaces and milestones: real marks only. */
export function TogetherExplorer({ x }: { x: Explore }) {
  return (
    <div className="xp xp-two">
      <section className="panel" aria-labelledby="xp-shared-h">
        <header className="xp-head"><div><h2 id="xp-shared-h">Shared</h2><p className="hint">Marks made in your Together spaces. They count for the space, not as your own history unless you chose that.</p></div></header>
        {x.shared.some((s) => s.marks > 0) ? (
          <HBars label="Shared marks per space" rows={x.shared.filter((s) => s.marks > 0).map((s) => ({ key: String(s.spaceId), label: s.name, value: s.marks, extra: `${s.titles} title${s.titles === 1 ? "" : "s"}${s.last ? ` · last ${s.last}` : ""}`, href: `/together/${s.spaceId}` }))} />
        ) : <p className="viz-empty">No shared marks yet.</p>}
      </section>
      <section className="panel" aria-labelledby="xp-ms-h">
        <header className="xp-head"><div><h2 id="xp-ms-h">Milestones</h2><p className="hint">Latest you reached. Milestones marked as spoilers stay hidden.</p></div></header>
        {x.milestones.length ? (
          <ol className="xp-ms">
            {x.milestones.map((m, i) => (
              <li key={i}>
                <time dateTime={m.day}>{m.day}</time>
                <span><b>{m.title}</b> · <Link href={mediaHref({ id: m.mediaId, type: m.type, title: m.mediaTitle })}>{m.mediaTitle}</Link></span>
              </li>
            ))}
          </ol>
        ) : <p className="viz-empty">No milestones reached yet.</p>}
      </section>
    </div>
  );
}
