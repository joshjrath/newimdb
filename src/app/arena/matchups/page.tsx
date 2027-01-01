import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { MatchupsHome } from "@/components/s5/play/Matchups";
import { PlayNav, SpoilerBanner } from "@/components/s5/play/shared";
import { listMatchups } from "@/lib/s5/play/matchups";

export const metadata = { title: "Character matchups" };
export const dynamic = "force-dynamic";

export default async function MatchupsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwnerPage("/arena/matchups");
  const reveal = (await searchParams).spoilers === "1";
  return (
    <Shell active="arena">
      <header className="page-head">
        <div>
          <h1>Character matchups</h1>
          <p className="sub">Your own “who would win” write-ups — versions, abilities, conditions and your conclusion. Opinion, clearly labelled.</p>
        </div>
      </header>
      <PlayNav at="matchups" />
      <SpoilerBanner reveal={reveal} href="/arena/matchups" />
      <MatchupsHome matchups={listMatchups({ reveal })} deleted={listMatchups({ deleted: true, reveal })} reveal={reveal} />
    </Shell>
  );
}
