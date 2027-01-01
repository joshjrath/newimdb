"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useMemo, useState } from "react";
import { ONE } from "./palette";

/**
 * Small, dependency-free interactive charts. Shared rules:
 *  - every chart has a hover/focus tooltip, a keyboard path (one tab stop, arrow keys move) and a
 *    "Table" toggle with the same numbers;
 *  - one y-axis, starting at zero; recessive grid; labels in text inks, never in series colours;
 *  - a legend whenever there are two or more series (plus the tooltip names each value).
 */

export interface Series { key: string; label: string; color: string }
export interface Datum { key: string; label: string; values: Record<string, number>; href?: string; note?: string }

const niceMax = (v: number) => {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x >= v) ?? 10 * p;
};

function useRoving(n: number) {
  const [i, setI] = useState<number | null>(null);
  const onKey = (e: React.KeyboardEvent) => {
    const k = e.key;
    const cur = i ?? 0;
    const next = k === "ArrowRight" || k === "ArrowDown" ? Math.min(n - 1, cur + 1) : k === "ArrowLeft" || k === "ArrowUp" ? Math.max(0, cur - 1) : k === "Home" ? 0 : k === "End" ? n - 1 : null;
    if (next == null) return;
    e.preventDefault();
    setI(next);
  };
  return { i, setI, onKey };
}

export function TableToggle({ shown, onToggle, controls }: { shown: boolean; onToggle: () => void; controls: string }) {
  return (
    <button type="button" className="viz-tabletoggle" aria-expanded={shown} aria-controls={controls} onClick={onToggle}>
      {shown ? "Hide table" : "Table"}
    </button>
  );
}

export function Legend({ series }: { series: Series[] }) {
  if (series.length < 2) return null;
  return (
    <ul className="viz-legend">
      {series.map((s) => (
        <li key={s.key}><span className="viz-swatch" style={{ background: s.color }} aria-hidden="true" />{s.label}</li>
      ))}
    </ul>
  );
}

/**
 * Vertical bars, single or stacked. `format` renders a value for tooltips/tables; `empty` is what
 * the chart says when every value is zero.
 */
export function Bars({ title, data, series, format = (n) => n.toLocaleString(), height = 180, empty = "Nothing recorded here yet.", caption }: {
  title: string;
  data: Datum[];
  series: Series[];
  format?: (n: number) => string;
  height?: number;
  empty?: string;
  caption?: string;
}) {
  const id = useId();
  const router = useRouter();
  const [table, setTable] = useState(false);
  const { i, setI, onKey: rove } = useRoving(data.length);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && i != null && data[i]?.href) return router.push(data[i].href!);
    rove(e);
  };
  const totals = data.map((d) => series.reduce((a, s) => a + (d.values[s.key] ?? 0), 0));
  const max = niceMax(Math.max(0, ...totals));
  const step = Math.max(1, Math.ceil(data.length / 12));
  const active = i != null ? data[i] : null;
  if (totals.every((t) => t === 0)) return <p className="viz-empty">{empty}</p>;
  return (
    <figure className="viz">
      <div className="viz-tools">
        <Legend series={series} />
        <TableToggle shown={table} onToggle={() => setTable(!table)} controls={`${id}-t`} />
      </div>
      <div
        className="viz-plot"
        role="group"
        aria-label={`${title}. Use the arrow keys to read each value.`}
        tabIndex={0}
        onKeyDown={onKey}
        onFocus={() => i == null && setI(data.length - 1)}
        onBlur={() => setI(null)}
        onMouseLeave={() => setI(null)}
        style={{ height }}
      >
        <div className="viz-grid" aria-hidden="true">
          {[1, 0.5, 0].map((f) => (
            <span key={f} style={{ bottom: `${f * 100}%` }}><em>{format(max * f)}</em></span>
          ))}
        </div>
        <div className="viz-bars" style={{ ["--n" as string]: data.length }}>
          {data.map((d, k) => (
            <div key={d.key} className={`viz-col${i === k ? " on" : ""}`} onMouseEnter={() => setI(k)}>
              <div className="viz-stack" style={{ height: `${(totals[k] / max) * 100}%` }}>
                {series.map((s) => {
                  const v = d.values[s.key] ?? 0;
                  return v > 0 ? <span key={s.key} style={{ flexGrow: v, background: s.color }} /> : null;
                })}
              </div>
              <span className="viz-x" aria-hidden="true">{k % step === 0 || k === data.length - 1 ? d.label : ""}</span>
            </div>
          ))}
        </div>
        {active && (
          <div className="viz-tip" role="status" style={{ left: `${((i! + 0.5) / data.length) * 100}%` }}>
            <b>{active.note ?? active.label}</b>
            {series.length > 1 ? (
              <ul>
                {series.filter((s) => (active.values[s.key] ?? 0) > 0).map((s) => (
                  <li key={s.key}><span className="viz-swatch" style={{ background: s.color }} aria-hidden="true" />{s.label}: {format(active.values[s.key])}</li>
                ))}
                {totals[i!] === 0 && <li>Nothing</li>}
              </ul>
            ) : (
              <span>{format(totals[i!])}</span>
            )}
            {active.href && <small>Enter opens it</small>}
          </div>
        )}
      </div>
      {caption && <figcaption className="hint">{caption}</figcaption>}
      {table && (
        <div className="viz-table" id={`${id}-t`}>
          <table>
            <caption className="visually-hidden">{title}</caption>
            <thead>
              <tr>
                <th scope="col">{title}</th>
                {series.map((s) => <th key={s.key} scope="col">{s.label}</th>)}
                {series.length > 1 && <th scope="col">Total</th>}
              </tr>
            </thead>
            <tbody>
              {data.map((d, k) => (
                <tr key={d.key}>
                  <th scope="row">{d.href ? <Link href={d.href}>{d.note ?? d.label}</Link> : (d.note ?? d.label)}</th>
                  {series.map((s) => <td key={s.key}>{format(d.values[s.key] ?? 0)}</td>)}
                  {series.length > 1 && <td>{format(totals[k])}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </figure>
  );
}

/** Horizontal bars with the value written beside each bar (no tooltip needed; still keyboardable via links). */
export function HBars({ rows, format = (n) => n.toLocaleString(), color = ONE, label }: {
  rows: { key: string; label: string; value: number; extra?: string; href?: string }[];
  format?: (n: number) => string;
  color?: string;
  label: string;
}) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <p className="viz-empty">Nothing to show yet.</p>;
  return (
    <ul className="viz-hbars" aria-label={label}>
      {rows.map((r) => (
        <li key={r.key} title={`${r.label}: ${format(r.value)}${r.extra ? ` · ${r.extra}` : ""}`}>
          <span className="viz-hlabel">{r.href ? <Link href={r.href}>{r.label}</Link> : r.label}</span>
          <span className="viz-htrack" aria-hidden="true"><span style={{ width: `${(r.value / max) * 100}%`, background: color }} /></span>
          <span className="viz-hval">{format(r.value)}{r.extra && <small> {r.extra}</small>}</span>
        </li>
      ))}
    </ul>
  );
}

export interface HeatDay { day: string; entries: number; detail?: string }

/**
 * A year of days, one square each (weeks as columns). One tab stop; arrows move by day/week;
 * Enter opens that month in the Diary. Table: per month.
 */
export function Heatmap({ days, year, today, hrefFor }: { days: HeatDay[]; year: number; today: string; hrefFor?: (day: string) => string }) {
  const id = useId();
  const router = useRouter();
  const [table, setTable] = useState(false);
  const by = useMemo(() => new Map(days.map((d) => [d.day, d])), [days]);
  const cells = useMemo(() => {
    const first = new Date(Date.UTC(year, 0, 1));
    const lead = (first.getUTCDay() + 6) % 7;
    const out: (string | null)[] = Array.from({ length: lead }, () => null);
    for (let t = first.getTime(); new Date(t).getUTCFullYear() === year; t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
    return out;
  }, [year]);
  const real = cells.map((c, k) => ({ c, k })).filter((x) => x.c) as { c: string; k: number }[];
  const [pos, setPos] = useState<number | null>(null);
  const counts = real.map((x) => by.get(x.c)?.entries ?? 0).filter((n) => n > 0).sort((a, b) => a - b);
  const q = (p: number) => counts[Math.min(counts.length - 1, Math.floor(p * counts.length))] ?? 1;
  const cuts = [q(0.25), q(0.5), q(0.75), q(0.92)];
  const level = (n: number) => (n === 0 ? -1 : cuts.filter((c) => n > c).length);
  const onKey = (e: React.KeyboardEvent) => {
    const cur = pos ?? real.findIndex((x) => x.c === (today.startsWith(String(year)) ? today : real[real.length - 1].c));
    const d = { ArrowDown: 1, ArrowUp: -1, ArrowRight: 7, ArrowLeft: -7, Home: -cur, End: real.length - 1 - cur }[e.key];
    if (e.key === "Enter" && pos != null && hrefFor) return router.push(hrefFor(real[pos].c));
    if (d == null) return;
    e.preventDefault();
    setPos(Math.max(0, Math.min(real.length - 1, cur + d)));
  };
  const act = pos != null ? real[pos] : null;
  const actDay = act ? by.get(act.c) : null;
  const months = Array.from({ length: 12 }, (_, m) => {
    const key = `${year}-${String(m + 1).padStart(2, "0")}`;
    const ds = days.filter((d) => d.day.startsWith(key));
    const best = [...ds].sort((a, b) => b.entries - a.entries)[0];
    return { key, active: ds.length, entries: ds.reduce((a, d) => a + d.entries, 0), best };
  });
  const fmtDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  return (
    <figure className="viz heat">
      <div className="viz-tools">
        <ul className="viz-legend heat-scale" aria-label="Scale">
          <li>Fewer</li>
          {[-1, 0, 1, 2, 3, 4].map((l) => <li key={l}><span className={`heat-cell l${l}`} aria-hidden="true" /></li>)}
          <li>More records</li>
        </ul>
        <TableToggle shown={table} onToggle={() => setTable(!table)} controls={`${id}-t`} />
      </div>
      <div
        className="heat-plot"
        role="group"
        tabIndex={0}
        aria-label={`Activity in ${year}, one square per day. Arrow keys move by day and week; Enter opens the month in your Diary.`}
        onKeyDown={onKey}
        onFocus={() => pos == null && setPos(Math.max(0, real.findIndex((x) => x.c === today)) || real.length - 1)}
        onBlur={() => setPos(null)}
        onMouseLeave={() => setPos(null)}
      >
        <div className="heat-grid" style={{ ["--weeks" as string]: Math.ceil(cells.length / 7) }}>
          {cells.map((c, k) =>
            c ? (
              <span
                key={c}
                className={`heat-cell l${level(by.get(c)?.entries ?? 0)}${act?.c === c ? " on" : ""}${c > today ? " future" : ""}`}
                onMouseEnter={() => setPos(real.findIndex((x) => x.c === c))}
              />
            ) : (
              <span key={`x${k}`} className="heat-cell blank" />
            ),
          )}
        </div>
        {act && (
          <div className="viz-tip heat-tip" role="status" style={{ left: `${(Math.floor(act.k / 7) / Math.ceil(cells.length / 7)) * 100}%` }}>
            <b>{fmtDay(act.c)}</b>
            <span>{actDay ? `${actDay.entries} record${actDay.entries === 1 ? "" : "s"}` : act.c > today ? "Still to come" : "Nothing recorded"}</span>
            {actDay?.detail && <small>{actDay.detail}</small>}
          </div>
        )}
      </div>
      {table && (
        <div className="viz-table" id={`${id}-t`}>
          <table>
            <caption className="visually-hidden">Activity in {year} by month</caption>
            <thead><tr><th scope="col">Month</th><th scope="col">Active days</th><th scope="col">Records</th><th scope="col">Busiest day</th></tr></thead>
            <tbody>
              {months.map((m) => (
                <tr key={m.key}>
                  <th scope="row">{hrefFor ? <Link href={hrefFor(`${m.key}-01`)}>{new Date(`${m.key}-15T12:00:00Z`).toLocaleDateString(undefined, { month: "long", timeZone: "UTC" })}</Link> : m.key}</th>
                  <td>{m.active}</td>
                  <td>{m.entries}</td>
                  <td>{m.best ? `${fmtDay(m.best.day)} (${m.best.entries})` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </figure>
  );
}

