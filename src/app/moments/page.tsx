import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { listMomentLists, listMoments } from "@/lib/s4/memory/moments";
import { MomentsView } from "@/components/s4/memory/MomentsView";

export const metadata = { title: "Moments" };
export const dynamic = "force-dynamic";

export default async function MomentsPage({ searchParams }: { searchParams: Promise<{ list?: string; m?: string; title?: string }> }) {
  await requireOwnerPage("/moments");
  const sp = await searchParams;
  const listId = Number(sp.list) || undefined;
  const momentId = Number(sp.m) || undefined;
  const mediaId = Number(sp.title) || undefined;
  // Spoiler checks run here, on the server: withheld moments are never sent to the browser.
  const data = listMoments({ listId, mediaId, limit: momentId ? 100 : 30 });
  return (
    <Shell active="rankings">
      <header className="page-head">
        <div>
          <h1>Moment Library</h1>
          <p className="sub">The scenes, fights, quotes, bosses and endings you want to keep — in your words. Moments after where you are stay hidden.</p>
        </div>
        <nav className="mo-head-links" aria-label="Related">
          <Link className="btn small" href="/rankings">Rankings</Link>
          <Link className="btn small" href="/memories">Memories</Link>
        </nav>
      </header>
      <MomentsView initial={data} lists={listMomentLists()} focus={{ listId, momentId, mediaId }} />
    </Shell>
  );
}
