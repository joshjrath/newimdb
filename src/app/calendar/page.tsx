import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { ReleaseCalendar } from "@/components/calendar/ReleaseCalendar";
import { listPeople } from "@/lib/repo/people";
import { listLists } from "@/lib/repo/lists";
import { anticipationStats, listAnticipated } from "@/lib/repo/calendar";
import { RELEASE_REGIONS } from "@/lib/domain/releases";

export const metadata = { title: "Release calendar" };

export default async function CalendarPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwnerPage("/calendar");
  const sp = await searchParams;
  const env = (process.env.WATCH_REGION || "US").toUpperCase();
  const region = RELEASE_REGIONS.some(([c]) => c === env) ? env : "US";
  return (
    <Shell active="calendar">
      <header className="page-head">
        <div>
          <h1>Release calendar</h1>
          <p className="sub">Every movie coming to cinemas and digital. Pick the ones you want to see, where, and who with.</p>
        </div>
      </header>
      <ReleaseCalendar
        people={listPeople().map(({ id, name }) => ({ id, name }))}
        lists={listLists().map(({ id, name }) => ({ id, name }))}
        defaultRegion={region}
        initialTab={sp.tab === "watchlist" ? "watchlist" : "timeline"}
        initialWatchlist={{ items: listAnticipated(), stats: anticipationStats() }}
      />
    </Shell>
  );
}
