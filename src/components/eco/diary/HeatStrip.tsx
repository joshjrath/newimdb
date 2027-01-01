import Link from "next/link";
import { addDays, monthKey, parseDay } from "@/components/eco/calendar/calendarModel";

/** A year of days as a strip of squares, shaded by how much was logged. Each month links to its page. */
export function HeatStrip({ days, from, to, selected, hrefFor }: { days: { day: string; total: number }[]; from: string; to: string; selected: string; hrefFor: (month: string) => string }) {
  const by = new Map(days.map((d) => [d.day, d.total]));
  const max = Math.max(1, ...days.map((d) => d.total));
  const months: { m: string; cells: { d: string; n: number }[] }[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const m = monthKey(d);
    if (!months.length || months[months.length - 1].m !== m) months.push({ m, cells: [] });
    months[months.length - 1].cells.push({ d, n: by.get(d) ?? 0 });
  }
  const total = days.reduce((n, d) => n + d.total, 0);
  return (
    <section className="dy-heat" aria-label={`Activity over the last 12 months: ${total} entries`}>
      {months.map(({ m, cells }) => (
        <Link key={m} href={hrefFor(m)} className={`dy-heat-m${m === selected ? " on" : ""}`} aria-label={`${parseDay(`${m}-01`).toLocaleDateString(undefined, { month: "long", year: "numeric" })}: ${cells.reduce((n, c) => n + c.n, 0)} entries`} aria-current={m === selected ? "page" : undefined}>
          <span className="dy-heat-cells" aria-hidden="true">
            {cells.map((c) => (
              <i key={c.d} style={{ ["--h" as string]: c.n ? 0.25 + 0.75 * (c.n / max) : 0 }} title={`${c.d}: ${c.n}`} />
            ))}
          </span>
          <span className="dy-heat-l">{parseDay(`${m}-01`).toLocaleDateString(undefined, { month: "short" })}</span>
        </Link>
      ))}
    </section>
  );
}
