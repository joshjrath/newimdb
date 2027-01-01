import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { ReleaseCalendar } from "@/components/calendar/ReleaseCalendar";
import { listPeople } from "@/lib/repo/people";
import { listLists } from "@/lib/repo/lists";
import { anticipationStats, listAnticipated } from "@/lib/repo/calendar";
import { RELEASE_REGIONS } from "@/lib/domain/releases";
import { approvedPlanIds, plansBetween, releasesBetween, undatedReleases } from "@/lib/repo/eco/plans";
import { plan as suggestPlan } from "@/lib/intel/planner";
import type { Suggestion } from "@/components/eco/calendar/WeekSlots";
import { diary, diaryDays } from "@/lib/repo/eco/diary";
import { listQueue } from "@/lib/repo/eco/queue";
import { getSettings } from "@/lib/repo/eco/prefs";
import { Planner, type PlannerView } from "@/components/eco/calendar/Planner";
import { addDays, addMonths, lastDayOfMonth, monthGrid, weekStartOf, ymd } from "@/components/eco/calendar/calendarModel";

export const metadata = { title: "Calendar" };

const VIEWS: PlannerView[] = ["month", "week", "agenda", "timeline"];

export default async function CalendarPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwnerPage("/calendar");
  const sp = await searchParams;
  const env = (process.env.WATCH_REGION || "US").toUpperCase();
  const region = RELEASE_REGIONS.some(([c]) => c === env) ? env : "US";

  const today = ymd(new Date());
  const view: PlannerView = VIEWS.includes(sp.view as PlannerView) ? (sp.view as PlannerView) : "month";
  const anchor = /^\d{4}-\d{2}-\d{2}$/.test(sp.d ?? "") ? sp.d! : today;
  const weekStart = getSettings().weekStart === "sun" ? "sun" : "mon";

  let from: string, to: string, prev: string, next: string, days: string[] = [];
  if (view === "month") {
    days = monthGrid(anchor.slice(0, 7), weekStart);
    from = days[0];
    to = days[days.length - 1];
    prev = `${addMonths(anchor.slice(0, 7), -1)}-01`;
    next = `${addMonths(anchor.slice(0, 7), 1)}-01`;
  } else if (view === "week") {
    from = weekStartOf(anchor, weekStart);
    to = addDays(from, 6);
    for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
    prev = addDays(from, -7);
    next = addDays(from, 7);
  } else if (view === "agenda") {
    from = anchor;
    to = addDays(anchor, 59);
    prev = addDays(anchor, -60);
    next = addDays(anchor, 60);
  } else {
    from = `${anchor.slice(0, 7)}-01`;
    to = lastDayOfMonth(addMonths(anchor.slice(0, 7), 11));
    prev = `${addMonths(anchor.slice(0, 7), -12)}-01`;
    next = `${addMonths(anchor.slice(0, 7), 12)}-01`;
  }

  const entries = view === "week" || view === "agenda" ? diary({ from, to, limit: 400 }) : [];
  const approved = Object.fromEntries(approvedPlanIds());
  // Week view: the planner's suggestions for these days (real ones only; nothing is written until you click).
  let suggest: Suggestion | null = null;
  if (view === "week") {
    try {
      const s = suggestPlan("week", { from, to });
      suggest = {
        state: s.state,
        note: s.note,
        steps: s.steps.filter((st) => st.card.origin !== "sample").map((st) => ({ mediaId: st.card.mediaId ?? null, title: st.card.title, type: st.card.type, what: st.what, minutes: st.duration.basis === "unknown" ? null : st.duration.minutes, basis: st.duration.basis, why: st.why.map((w) => w.text) })),
      };
    } catch {
      suggest = { state: "unavailable", steps: [] };
    }
  }
  return (
    <Shell active="calendar">
      <header className="page-head">
        <div>
          <h1>Calendar</h1>
          <p className="sub">Official releases, your plans and what you actually did, kept apart. Fuzzy release dates stay fuzzy.</p>
        </div>
        <div className="toolbar">
          <a className="btn small" href="/api/calendar/ics" download>Export .ics</a>
          <a className="btn small ghost" href="/api/calendar/ics?notes=1" download title="Includes your private notes">Export with notes</a>
        </div>
      </header>
      <Planner
        view={view}
        anchor={anchor}
        today={today}
        from={from}
        to={to}
        days={days}
        prevHref={`/calendar?view=${view}&d=${prev}`}
        nextHref={`/calendar?view=${view}&d=${next}`}
        releases={releasesBetween(from, to)}
        plans={plansBetween(from, to)}
        did={diaryDays(from, to)}
        entries={entries.map(({ key, day, at, title, type, line, together, mediaId }) => ({ key, day, at, title, type, line, together, mediaId }))}
        undated={undatedReleases()}
        queue={listQueue().map((q) => ({ mediaId: q.mediaId, title: q.title, type: q.type }))}
        approved={approved}
        suggest={suggest}
      />
      <section className="cal-movies" aria-labelledby="movie-cal-h">
        <h2 id="movie-cal-h">Movie release calendar</h2>
        <p className="hint">Every movie coming to cinemas and digital. Pick the ones you want to see, where, and who with.</p>
        <ReleaseCalendar
          people={listPeople().map(({ id, name }) => ({ id, name }))}
          lists={listLists().map(({ id, name }) => ({ id, name }))}
          defaultRegion={region}
          initialTab={sp.tab === "watchlist" ? "watchlist" : "timeline"}
          initialWatchlist={{ items: listAnticipated(), stats: anticipationStats() }}
        />
      </section>
    </Shell>
  );
}
