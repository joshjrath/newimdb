import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { TournamentsHome } from "@/components/s5/play/TournamentsHome";
import { PlayNav, SpoilerBanner } from "@/components/s5/play/shared";
import { listTournaments } from "@/lib/s5/play/tournaments";
import { listDrafts } from "@/lib/s5/play/drafts";
import { cardsFor, type EntityRef } from "@/lib/s5/play/entities";

export const metadata = { title: "Tournaments" };
export const dynamic = "force-dynamic";

export default async function TournamentsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwnerPage("/arena/tournaments");
  const sp = await searchParams;
  const reveal = sp.spoilers === "1";
  // ?new=1&entrants=media:1,character:2 (the Assistant's tournament proposal): prefill only,
  // spoiler-checked; hidden or missing entries are left out. Nothing is created until you confirm.
  const refs: EntityRef[] = sp.new === "1" && sp.entrants
    ? sp.entrants.split(",").slice(0, 64).flatMap((t) => {
        const [e, n] = t.split(":");
        const id = Number(n);
        return ["media", "character", "franchise", "faction"].includes(e) && Number.isInteger(id) && id > 0 ? [{ entity: e as EntityRef["entity"], entityId: id }] : [];
      })
    : [];
  const prefill = cardsFor(refs, { reveal }).filter((c) => !c.withheld && !c.missing);
  const drafts = listDrafts().filter((d) => d.picks >= 2).map((d) => ({ id: d.id, name: d.name, picks: d.picks, seats: d.seats }));
  return (
    <Shell active="arena">
      <header className="page-head">
        <div>
          <h1>Tournaments</h1>
          <p className="sub">Brackets for anything you love. Results are kept (with every undo) and never change your ratings, rankings or Awards.</p>
        </div>
      </header>
      <PlayNav at="tournaments" />
      <SpoilerBanner reveal={reveal} href="/arena/tournaments" />
      <TournamentsHome tournaments={listTournaments({ reveal })} deleted={listTournaments({ deleted: true, reveal })} drafts={drafts} reveal={reveal} prefill={prefill} />
    </Shell>
  );
}
