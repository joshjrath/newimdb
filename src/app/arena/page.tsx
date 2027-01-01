import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { Arena } from "@/components/intel/arena/Arena";
import { arenaPage } from "@/lib/intel/arena";
import { ARENA_SUBJECTS } from "@/lib/intel/arena/entities";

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
      <Arena initial={data} />
    </Shell>
  );
}
