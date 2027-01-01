"use client";
import { Bars } from "@/components/stats/viz/Charts";
import { ONE } from "@/components/stats/viz/palette";

/** The period's rhythm (months of a year, days of a month, years of a lifetime), interactive with a table. */
export function WrappedBars({ series, title, linkMonths }: { series: { key: string; label: string; entries: number }[]; title: string; linkMonths: boolean }) {
  return (
    <Bars
      title={title}
      height={160}
      series={[{ key: "n", label: "Records", color: ONE }]}
      data={series.map((s) => ({ key: s.key, label: s.label, note: s.key, values: { n: s.entries }, href: linkMonths && s.key.length === 7 ? `/diary?m=${s.key}` : s.key.length === 10 ? `/diary?m=${s.key.slice(0, 7)}` : s.key.length === 4 ? `/wrapped?year=${s.key}` : undefined }))}
    />
  );
}
