import type { MediaDetail, MediaType } from "@/lib/domain/types";
import { mediaHref } from "@/lib/domain/links";
import { getDb } from "@/lib/db";
import { accessFor, editionsFor, getDetail } from "@/lib/repo/eco/works";
import { runsFor } from "@/lib/repo/eco/runs";
import { sessionsFor } from "@/lib/repo/eco/sessions";
import { nextUnit, unitProgress, unitsFor } from "@/lib/repo/eco/units";
import { titleCharacters, titleMilestones } from "@/lib/spoiler/titlePanels";
import { criteriaSummary, listCriteria, scoresFor } from "@/lib/repo/eco/ratings";
import { franchisesOf, listFranchises, RELATION_LABEL, relationsFor } from "@/lib/repo/eco/franchises";
import { releasesFor } from "@/lib/repo/eco/plans";
import { getSettings } from "@/lib/repo/eco/prefs";
import { listServices } from "@/lib/repo/eco/services";
import { RunsPanel } from "./hub/RunsPanel";
import { ActivityPanel } from "./hub/ActivityPanel";
import { MilestonesPanel } from "./hub/MilestonesPanel";
import { UnitsPanel } from "./hub/UnitsPanel";
import { CriteriaPanel } from "./hub/CriteriaPanel";
import { CharactersPanel } from "./hub/CharactersPanel";
import { RelationsPanel } from "./hub/RelationsPanel";
import { PlanPanel } from "./hub/PlanPanel";
import { EditionsPanel } from "./hub/EditionsPanel";

const READING: MediaType[] = ["book", "manga", "comic"];

/**
 * The ecosystem parts of a title hub, chosen by what the kind can do: playthroughs and sessions
 * for games, read-throughs and editions for books, chapter grids for manga and comics, and
 * criteria, characters, relations and dates for everything.
 */
export function EcoSections({ m }: { m: MediaDetail }) {
  const db = getDb();
  const t = m.type;
  const settings = getSettings(db);
  const units = READING.includes(t) ? unitsFor(m.id, db) : [];

  // Spoilers are decided here, on the server: withheld characters and milestone titles are not
  // sent to the browser at all (the panels get a count and fetch them only when you ask).
  const chars = titleCharacters(m.id, db);
  const milestones = t === "game" ? titleMilestones(m.id, db) : null;

  const relations = relationsFor(m.id, { includeHidden: true }, db);
  const hrefs = Object.fromEntries(relations.map((r) => [r.other.id, mediaHref({ id: r.other.id, type: r.other.type as MediaType, title: r.other.title })]));
  const mine = new Set(franchisesOf(m.id, db).map((f) => f.id));
  const all = listFranchises(db);
  const lane = (db.prepare(`SELECT lane FROM queue_item WHERE media_id = ? AND space_id IS NULL`).get(m.id) as { lane: string } | undefined)?.lane ?? null;

  const sessions = t === "game" || READING.includes(t) ? sessionsFor(m.id, db, 60) : [];
  const running = sessions.find((s) => s.running) ?? null;
  const editions = t === "game" || READING.includes(t) ? editionsFor(m.id, db) : [];

  const scores = scoresFor(m.id, db);
  const scored = new Set(scores.map((s) => s.criterion));
  const visibleCriteria = listCriteria(db, t).filter((c) => !c.hidden || scored.has(c.key));

  return (
    <div className="eco-sections">
      {(t === "game" || t === "book") && (
        <RunsPanel mediaId={m.id} type={t} runs={runsFor(m.id, db)} editions={editions} completionLevel={t === "game" ? getDetail(m.id, db).completionLevel : null} />
      )}
      {(t === "manga" || t === "comic" || (t === "book" && units.length > 0)) && (
        <UnitsPanel mediaId={m.id} type={t as "manga" | "comic" | "book"} units={units} progress={unitProgress(m.id, db)} nextId={nextUnit(m.id, db)?.id ?? null} />
      )}
      {(t === "game" || READING.includes(t)) && (
        <ActivityPanel mediaId={m.id} type={t} sessions={sessions} running={running} posUnit={t === "book" ? "page" : t === "manga" || t === "comic" ? "chapter" : null} />
      )}
      {milestones && <MilestonesPanel mediaId={m.id} items={milestones.items} hiddenCount={milestones.hidden} />}
      {(t === "game" || READING.includes(t)) && (
        <EditionsPanel mediaId={m.id} type={t} editions={editions} access={accessFor(m.id, db)} services={listServices(db).filter((s) => s.status !== "cancelled").map((s) => ({ id: s.id, name: s.name }))} />
      )}
      <CriteriaPanel mediaId={m.id} criteria={visibleCriteria} scores={scores} overall={m.review?.rating ?? null} average={criteriaSummary(m.id, db)} />
      <CharactersPanel mediaId={m.id} characters={chars.shown} hiddenCount={chars.hidden} />
      <RelationsPanel mediaId={m.id} relations={relations} labels={RELATION_LABEL} franchises={all.filter((f) => mine.has(f.id))} allFranchises={all.map((f) => ({ id: f.id, name: f.name }))} hrefs={hrefs} />
      <PlanPanel mediaId={m.id} type={t} queuedLane={lane} releases={releasesFor(m.id, db)} />
    </div>
  );
}
