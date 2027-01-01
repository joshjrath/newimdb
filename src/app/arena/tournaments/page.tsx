import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { TournamentsHome } from "@/components/s5/play/TournamentsHome";
import { PlayNav, SpoilerBanner } from "@/components/s5/play/shared";
import { listTournaments } from "@/lib/s5/play/tournaments";
import { listDrafts } from "@/lib/s5/play/drafts";

export const metadata = { title: "Tournaments" };
export const dynamic = "force-dynamic";

export default async function TournamentsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwnerPage("/arena/tournaments");
  const reveal = (await searchParams).spoilers === "1";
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
      <TournamentsHome tournaments={listTournaments({ reveal })} deleted={listTournaments({ deleted: true, reveal })} drafts={drafts} reveal={reveal} />
    </Shell>
  );
}
