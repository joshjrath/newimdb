import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { RecommendBoard } from "@/components/recommend/RecommendBoard";
import { ForYou } from "@/components/recommend/ForYou";
import { listRecommendations, recommendState, startRecommendationsIfStale } from "@/lib/recommend/job";
import { tmdbConfigured } from "@/lib/providers/tmdb";
import { getDb } from "@/lib/db";
import Link from "next/link";
import { DiscoverHome } from "@/components/discover/DiscoverHome";
import { discoverHome } from "@/lib/repo/discover";
import { startCatalogIfStale } from "@/lib/repo/catalog";
import { REC_MODES, type RecMode } from "@/lib/intel/contracts";
import { MODE_BLURB, MODE_LABEL, recommend, savedForLater } from "@/lib/intel/recs";
import { PickShelf } from "@/components/s4/home/PickShelf";

export const metadata = { title: "Recommended" };

type Tab = "for-you" | "anime" | "screen";

export default async function RecommendedPage({ searchParams }: { searchParams: Promise<{ for?: string; mode?: string }> }) {
  await requireOwnerPage("/recommended");
  const sp = await searchParams;
  const tab: Tab = sp.for === "screen" ? "screen" : sp.for === "anime" ? "anime" : "for-you";
  const mode: RecMode = (REC_MODES as readonly string[]).includes(sp.mode ?? "") ? (sp.mode as RecMode) : "for-you";
  startRecommendationsIfStale()?.catch(() => {});
  startCatalogIfStale()?.catch(() => {});
  const initial = tab === "for-you" ? recommend(mode, { limit: 30 }) : null;
  const rated = tab === "screen" ? (getDb().prepare(`SELECT COUNT(*) n FROM review WHERE rating IS NOT NULL`).get() as { n: number }).n : 0;
  return (
    <Shell active="recommended">
      <header className="page-head">
        <div>
          <h1>Recommended</h1>
          <p className="sub">Picked from your own ratings and history, with the reasons for each. Nothing here changes your records.</p>
        </div>
        <Link className="btn small" href="/dna">Your Entertainment DNA</Link>
      </header>
      <nav className="view-switch" aria-label="Recommended for">
        <Link href="/recommended" aria-current={tab === "for-you" ? "page" : undefined}>For you</Link>
        <Link href="/recommended?for=anime" aria-current={tab === "anime" ? "page" : undefined}>✿ Anime catalogue</Link>
        <Link href="/recommended?for=screen" aria-current={tab === "screen" ? "page" : undefined}>Movies &amp; TV</Link>
      </nav>
      {tab === "for-you" ? (
        <>
          <PickShelf items={initial?.items ?? []} title={mode === "for-you" ? "Spotlight for you" : MODE_LABEL[mode]} />
          <ForYou modes={REC_MODES.map((m) => ({ mode: m, label: MODE_LABEL[m], blurb: MODE_BLURB[m] }))} initial={initial!} saved={savedForLater()} />
        </>
      ) : tab === "anime" ? (
        <DiscoverHome home={discoverHome()} />
      ) : (
        <RecommendBoard initial={{ ...listRecommendations(), state: recommendState(), tmdb: tmdbConfigured() }} rated={rated} />
      )}
    </Shell>
  );
}
