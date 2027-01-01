import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { RecommendBoard } from "@/components/recommend/RecommendBoard";
import { listRecommendations, recommendState, startRecommendationsIfStale } from "@/lib/recommend/job";
import { tmdbConfigured } from "@/lib/providers/tmdb";
import { getDb } from "@/lib/db";
import Link from "next/link";
import { DiscoverHome } from "@/components/discover/DiscoverHome";
import { discoverHome } from "@/lib/repo/discover";
import { startCatalogIfStale } from "@/lib/repo/catalog";

export const metadata = { title: "Recommended" };

export default async function RecommendedPage({ searchParams }: { searchParams: Promise<{ for?: string }> }) {
  await requireOwnerPage("/recommended");
  const tab = (await searchParams).for === "screen" ? "screen" : "anime";
  startRecommendationsIfStale()?.catch(() => {});
  startCatalogIfStale()?.catch(() => {});
  const rated = (getDb().prepare(`SELECT COUNT(*) n FROM review WHERE rating IS NOT NULL`).get() as { n: number }).n;
  return (
    <Shell active="recommended">
      <header className="page-head">
        <div>
          <h1>Recommended</h1>
          <p className="sub">What you&apos;d enjoy most next, and where to watch it.</p>
        </div>
      </header>
      <nav className="view-switch" aria-label="Recommended for">
        <Link href="/recommended" aria-current={tab === "anime" ? "page" : undefined}>✿ Anime</Link>
        <Link href="/recommended?for=screen" aria-current={tab === "screen" ? "page" : undefined}>Movies &amp; TV</Link>
      </nav>
      {tab === "anime" ? <DiscoverHome home={discoverHome()} /> : <RecommendBoard initial={{ ...listRecommendations(), state: recommendState(), tmdb: tmdbConfigured() }} rated={rated} />}
    </Shell>
  );
}
