import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { getDb } from "@/lib/db";
import { listCriteria } from "@/lib/repo/eco/ratings";
import { mediaHref } from "@/lib/domain/links";
import type { MediaType } from "@/lib/domain/types";
import { RatingStudio, type Unscored } from "@/components/eco/hub/RatingStudio";

export const metadata = { title: "Rating Studio" };
export const dynamic = "force-dynamic";

export default async function RatingStudioPage() {
  await requireOwnerPage("/studio/ratings");
  const db = getDb();
  const criteria = listCriteria(db);
  // Titles you've rated that have no criteria scores yet, newest first. Read-only.
  const rows = db
    .prepare(
      `SELECT m.id, m.title, m.type, m.year, m.poster_url AS posterUrl, r.rating FROM media m JOIN review r ON r.media_id = m.id
       WHERE r.rating IS NOT NULL AND NOT EXISTS (SELECT 1 FROM criterion_score s WHERE s.media_id = m.id)
       ORDER BY r.updated_at DESC LIMIT 24`,
    )
    .all() as Omit<Unscored, "href">[];
  const unscored = rows.map((r) => ({ ...r, href: mediaHref({ id: r.id, type: r.type as MediaType, title: r.title }) }));
  return (
    <Shell active="ratings">
      <div className="page-head">
        <h1>Rating Studio</h1>
        <p className="hint">Your own criteria for judging what you watch, play and read.</p>
      </div>
      <RatingStudio criteria={criteria} unscored={unscored} />
    </Shell>
  );
}
