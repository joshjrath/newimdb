import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { Arena } from "@/components/intel/arena/Arena";
import { arenaPage } from "@/lib/intel/arena";
import { ARENA_SUBJECTS } from "@/lib/intel/arena/entities";
import { PlayNav } from "@/components/s5/play/shared";

export const metadata = { title: "Ranking Arena" };
export const dynamic = "force-dynamic";

export default async function ArenaPage({ searchParams }: { searchParams: Promise<{ subject?: string; scope?: string }> }) {
  await requireOwnerPage("/arena");
  const sp = await searchParams;
  const subject = (ARENA_SUBJECTS as readonly string[]).includes(sp.subject ?? "") ? sp.subject! : "media";
  const data = arenaPage(subject, sp.scope ?? "all");
  return (
    <Shell active="arena">
      <header className="page-head">
        <div>
          <h1>Ranking Arena</h1>
          <p className="sub">Pick between two at a time; a ranking builds from your choices. Kept separate from your star ratings and manual rankings.</p>
        </div>
        <Link className="btn small" href="/rankings">Your rankings</Link>
      </header>
      <PlayNav at="arena" />
      <ul className="pl-arena-tiles" role="list" aria-label="More ways to play">
        <li><Link href="/arena/drafts" className="pl-arena-tile"><span aria-hidden="true">🃏</span><strong>Fantasy drafts</strong><small>Draft dream teams from your characters and titles</small></Link></li>
        <li><Link href="/arena/tournaments" className="pl-arena-tile"><span aria-hidden="true">🏆</span><strong>Tournaments</strong><small>Brackets and group stages for anything</small></Link></li>
        <li><Link href="/arena/matchups" className="pl-arena-tile"><span aria-hidden="true">⚔️</span><strong>Matchups</strong><small>Who would win? Your reasoning, clearly labelled</small></Link></li>
      </ul>
      <Arena initial={data} />
    </Shell>
  );
}
