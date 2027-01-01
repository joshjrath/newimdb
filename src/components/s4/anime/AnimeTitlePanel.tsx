import type { MediaType } from "@/lib/domain/types";
import { getDb } from "@/lib/db";
import { revealCtx } from "@/lib/s4/anime/reveal";
import { listParts } from "@/lib/s4/anime/structure";
import { episodePage } from "@/lib/s4/anime/episodes";
import { ordersFor } from "@/lib/s4/anime/orders";
import { creditsFor, prefFor, sourceInfo, themesFor } from "@/lib/s4/anime/meta";
import { adaptationPairs, adaptationProgress, continueReading } from "@/lib/s4/anime/adaptation";
import { arcComparison, episodeHeatmap, seasonProgression } from "@/lib/s4/anime/analytics";
import { AnimeTitleClient } from "./AnimeTitleClient";
import { AnimeStats } from "./AnimeStats";

/**
 * Anime & franchise intelligence on a title page: story structure (sagas/arcs), a paged episode
 * browser, viewing orders, credits/themes, adaptation mapping and per-title analytics.
 * Everything is spoiler-filtered HERE, on the server: withheld names/titles are never sent.
 */
export async function AnimeTitlePanel({ mediaId, type }: { mediaId: number; type: MediaType }) {
  const screen = type === "anime" || type === "tv";
  const reading = type === "manga" || type === "book" || type === "comic";
  if (!screen && !reading) return null;
  const db = getDb();
  const pairs = adaptationPairs(mediaId, db);
  if (reading && !pairs.length) return null; // nothing anime-side to show for a book with no adaptation
  const ctx = revealCtx(mediaId, db);
  const first = pairs[0];
  const adapt = first
    ? first.role === "source"
      ? { next: continueReading(mediaId, first.id, db), progress: adaptationProgress(mediaId, first.id, db) }
      : { next: null, progress: adaptationProgress(first.id, mediaId, db) }
    : null;
  const hasEpisodes = screen && ctx.pos.size + Number((db.prepare(`SELECT COUNT(*) n FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? AND s.kind NOT IN ('season','cour')`).get(mediaId) as { n: number }).n) > 0;
  const segments = screen ? (db.prepare(`SELECT id, label, kind FROM segment WHERE media_id = ? ORDER BY position, id`).all(mediaId) as { id: number; label: string; kind: string }[]) : [];
  return (
    <AnimeTitleClient
      mediaId={mediaId}
      type={type}
      screen={screen}
      shield={ctx.shield}
      mainEpisodes={ctx.pos.size}
      segments={segments}
      initial={{
        parts: screen ? listParts(mediaId, db, ctx) : [],
        episodes: hasEpisodes ? episodePage({ mediaId, around: (ctx.progress?.frontier ?? 0) + 1 }, db) : null,
        orders: screen ? ordersFor({ mediaId }, db) : [],
        credits: creditsFor(mediaId, db, ctx),
        themes: screen ? themesFor(mediaId, db) : [],
        pref: prefFor(mediaId, db),
        source: sourceInfo(mediaId, db),
        pairs,
        adapt,
      }}
      stats={screen && hasEpisodes ? <AnimeStats heat={episodeHeatmap(mediaId, db)} seasons={seasonProgression(mediaId, db)} arcs={arcComparison(mediaId, db)} /> : null}
    />
  );
}
