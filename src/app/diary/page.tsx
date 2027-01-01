import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { diary, diaryDays, correctionsFor } from "@/lib/repo/eco/diary";
import { MEDIA_TYPES, TYPE_LABEL, type MediaType } from "@/lib/domain/types";
import { DiaryList } from "@/components/eco/diary/DiaryList";
import { HeatStrip } from "@/components/eco/diary/HeatStrip";
import { addMonths, lastDayOfMonth, monthName, ymd } from "@/components/eco/calendar/calendarModel";

export const metadata = { title: "Diary" };

export default async function DiaryPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwnerPage("/diary");
  const sp = await searchParams;
  const thisMonth = ymd(new Date()).slice(0, 7);
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.m ?? "") ? sp.m! : thisMonth;
  const kinds = (sp.kind ?? "").split(",").filter((k): k is MediaType => (MEDIA_TYPES as readonly string[]).includes(k));
  const q = (sp.q ?? "").trim().slice(0, 100);
  const from = `${month}-01`;
  const to = lastDayOfMonth(month);
  const entries = diary({ from, to, types: kinds, q: q || undefined, limit: 5000 });
  const corrections = Object.fromEntries(entries.filter((e) => e.corrected).map((e) => [e.key, correctionsFor(e.source, e.sourceId)]));
  const stripFrom = `${addMonths(month, -11)}-01`;
  const strip = diaryDays(stripFrom, to);

  const qs = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    const v = { m: month === thisMonth ? undefined : month, kind: kinds.join(",") || undefined, q: q || undefined, ...patch };
    for (const [k, x] of Object.entries(v)) if (x) p.set(k, x);
    const s = p.toString();
    return `/diary${s ? `?${s}` : ""}`;
  };
  const toggleKind = (k: MediaType) => {
    const next = kinds.includes(k) ? kinds.filter((x) => x !== k) : [...kinds, k];
    return qs({ kind: next.join(",") || undefined });
  };

  return (
    <Shell active="diary">
      <header className="page-head">
        <div>
          <h1>Diary</h1>
          <p className="sub">Everything you logged, day by day, across every kind. Dates you correct keep their original, and can be put back.</p>
        </div>
      </header>
      <HeatStrip days={strip} from={stripFrom} to={to} selected={month} hrefFor={(m) => qs({ m: m === thisMonth ? undefined : m })} />
      <div className="dy-filters">
        <nav className="dy-months" aria-label="Month">
          <Link className="btn small ghost" href={qs({ m: addMonths(month, -1) })} aria-label="Previous month">‹</Link>
          <h2>{monthName(month)}</h2>
          {month < thisMonth ? <Link className="btn small ghost" href={qs({ m: addMonths(month, 1) === thisMonth ? undefined : addMonths(month, 1) })} aria-label="Next month">›</Link> : <span className="btn small ghost" aria-disabled="true">›</span>}
        </nav>
        <div className="chips" role="group" aria-label="Filter by kind">
          {MEDIA_TYPES.map((k) => (
            <Link key={k} className={`chip${kinds.includes(k) ? " on" : ""}`} href={toggleKind(k)} aria-pressed={kinds.includes(k)}>{TYPE_LABEL[k]}</Link>
          ))}
        </div>
        <form className="dy-search" action="/diary">
          {month !== thisMonth && <input type="hidden" name="m" value={month} />}
          {kinds.length > 0 && <input type="hidden" name="kind" value={kinds.join(",")} />}
          <label className="visually-hidden" htmlFor="dy-q">Search titles</label>
          <input id="dy-q" className="input" name="q" defaultValue={q} placeholder="Search titles" />
        </form>
      </div>
      <DiaryList entries={entries} corrections={corrections} emptyText={q || kinds.length ? "Nothing matches these filters this month." : "Nothing logged this month."} />
    </Shell>
  );
}
