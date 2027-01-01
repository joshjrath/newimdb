import { ownerApi } from "@/lib/guard";
import { plansBetween, releasesBetween } from "@/lib/repo/eco/plans";
import { addDays, buildIcs, ymd } from "@/components/eco/calendar/calendarModel";

/** Plans (a year back, two ahead) and releases (a month back, three years ahead) as iCalendar. Notes only with ?notes=1. */
export const GET = ownerApi(async (req) => {
  const url = new URL(req.url);
  const today = ymd(new Date());
  const body = buildIcs({
    plans: plansBetween(addDays(today, -365), addDays(today, 730)),
    releases: releasesBetween(addDays(today, -31), addDays(today, 365 * 3)),
    includeNotes: url.searchParams.get("notes") === "1",
  });
  return new Response(body, {
    headers: { "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": 'attachment; filename="specular-calendar.ics"' },
  });
});
