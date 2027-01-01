import type { MediaType } from "@/lib/domain/types";
import { getDb } from "@/lib/db";
import { getSettings } from "@/lib/repo/eco/prefs";
import { runsFor } from "@/lib/repo/eco/runs";
import { editionsFor } from "@/lib/repo/eco/works";
import { bossRanking, gameSummary, itemsFor, runDetail, shieldBosses, shieldItems, templateKinds } from "@/lib/s4/track/games";
import { readingSummary, subtypeOf } from "@/lib/s4/track/reading";
import { ownedFor } from "@/lib/s4/track/collection";
import { SUBTYPES } from "@/lib/s4/track/templates";
import { GameTracker } from "./GameTracker";
import { ReadingDetail } from "./ReadingDetail";
import { OwnershipPanel } from "./OwnershipPanel";

const READING: MediaType[] = ["book", "manga", "comic"];

/**
 * Tracking area sections on a title page (server component): the game tracker, reading detail
 * and your copies. Spoiler items are withheld here, on the server, before anything is sent.
 */
export async function TrackTitlePanels({ mediaId, type }: { mediaId: number; type: MediaType }) {
  const db = getDb();
  const shield = getSettings(db).spoilerShield;
  const subtype = subtypeOf(mediaId, db);
  const subtypes = Object.entries(SUBTYPES[type]).map(([value, label]) => ({ value, label }));
  const runs = type === "game" ? runsFor(mediaId, db) : [];
  return (
    <div className="trk-sections">
      {type === "game" && (
        <GameTracker
          mediaId={mediaId}
          summary={gameSummary(mediaId, db)}
          items={shieldItems(itemsFor(mediaId, { limit: 600 }, db), { shield })}
          shield={shield}
          primaryKinds={[...templateKinds(gameSummary(mediaId, db).template)]}
          bosses={shieldBosses(bossRanking({ mediaId, limit: 10 }, db), shield)}
          runs={runs.map((r) => ({ id: r.id, number: r.number, label: r.label, outcome: r.outcome, percent: r.percent, minutes: r.minutes, detail: runDetail(r.id, db) }))}
          subtype={subtype}
        />
      )}
      {(READING.includes(type) || (type === "game" && subtype === "visual_novel")) && <ReadingDetail mediaId={mediaId} type={type} summary={readingSummary(mediaId, db)} subtypes={subtypes} />}
      {!READING.includes(type) && type !== "game" && subtypes.length > 1 && <ReadingDetail mediaId={mediaId} type={type} summary={null} subtypes={subtypes} currentSubtype={subtype} />}
      <OwnershipPanel mediaId={mediaId} type={type} copies={ownedFor(mediaId, db).filter((c) => c.access === "owned" || c.wishlist)} editions={editionsFor(mediaId, db).map((e) => ({ id: e.id, label: e.label, format: e.format }))} />
    </div>
  );
}
