import { getDb, type DB } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../../repo/audit";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import { getFranchise, type Franchise } from "../../repo/eco/franchises";
import { all, mediaRef, now, one } from "../../repo/eco/util";
import { progressFor, type Progress } from "../../spoiler/shield";
import { shieldOn } from "./reveal";
import { derivedFranchiseOrder, ordersFor } from "./orders";
import { dateLabel, type DateLabel } from "./hq";

/**
 * Franchise Universe Explorer: a cross-format hub for one franchise/universe. Titles stay single
 * records — a title can belong to several universes (franchise_member) and is never duplicated.
 * The relationship graph is drawn from recorded relations only, with an equivalent accessible
 * list. Characters, factions and moments pass the Spoiler Shield per title before being sent.
 */
export const UNIVERSE_RELATIONS = ["sequel", "prequel", "spin_off", "adaptation", "source", "remake", "reboot", "shared_universe", "alternate", "side_story", "related", "companion", "alternate_timeline", "user_defined"] as const;
export type UniverseRelation = (typeof UNIVERSE_RELATIONS)[number];
export const UNIVERSE_RELATION_LABEL: Record<UniverseRelation, string> = {
  sequel: "Sequel", prequel: "Prequel", spin_off: "Spin-off", adaptation: "Adaptation", source: "Original source", remake: "Remake", reboot: "Reboot", shared_universe: "Shared universe",
  alternate: "Alternate version", side_story: "Side story", related: "Related", companion: "Companion", alternate_timeline: "Alternate timeline", user_defined: "Your link",
};

export interface GraphNode { id: number; title: string; type: MediaType; year: number | null; href: string; member: boolean; status: string | null; x: number; y: number; group: "main" | "spinoff" | "alternate" | "related" }
export interface GraphEdge { id: number; from: number; to: number; relation: UniverseRelation; label: string; source: "user" | "provider"; note: string }
export interface UniverseView {
  franchise: Franchise;
  groups: { main: number[]; spinoff: number[]; alternate: number[] };
  graph: { nodes: GraphNode[]; edges: GraphEdge[]; hiddenNodes: number; width: number; height: number };
  orders: ReturnType<typeof ordersFor>;
  release: ReturnType<typeof derivedFranchiseOrder>;
  rankings: { id: number; title: string; href: string; rating: number; type: MediaType }[];
  characters: { id: number; name: string; imageUrl: string | null; role: string; titles: string[] }[];
  hiddenCharacters: number;
  factions: { id: number; kind: string; name: string; description: string }[];
  hiddenFactions: number;
  arcs: { id: number; name: string; kind: string; mediaTitle: string | null }[];
  hiddenArcs: number;
  moments: { id: number; title: string; mediaTitle: string; href: string; rating: number | null; favorite: boolean }[];
  hiddenMoments: number;
  upcoming: { id: number; title: string; href: string; kind: string; date: string | null; dateLabel: DateLabel }[];
  otherUniverses: { mediaId: number; franchises: { id: number; name: string }[] }[];
  completion: { type: string; done: number; total: number }[];
}

const SPIN: UniverseRelation[] = ["spin_off", "side_story", "companion"];
const ALT: UniverseRelation[] = ["remake", "reboot", "alternate", "alternate_timeline"];

/** Revealed position check for a character/entity first seen at an episode (or sort position) of a title. */
function revealedAt(db: DB, prog: Map<number, Progress>, shield: boolean, mediaId: number | null, episodeId: number | null, sort: number | null, unitId: number | null = null): boolean {
  if (!shield) return true;
  if (mediaId == null) return false;
  const p = prog.get(mediaId);
  if (!p) return false;
  if (episodeId) {
    const st = one<{ state: string }>(db, `SELECT state FROM episode_assessment WHERE episode_id = ?`, episodeId)?.state;
    if (st === "watched") return true;
    const pos = one<{ p: number }>(db, `SELECT p FROM (SELECT e.id, ROW_NUMBER() OVER (ORDER BY s.position, s.id, e.number, e.id) p FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? AND s.kind IN ('season','cour')) WHERE id = ?`, mediaId, episodeId)?.p;
    return pos != null && p.frontier != null && pos <= p.frontier;
  }
  if (unitId) {
    const u = one<{ sort_key: number; state: string | null }>(db, `SELECT u.sort_key, k.state FROM reading_unit u LEFT JOIN reading_mark k ON k.unit_id = u.id WHERE u.id = ?`, unitId);
    if (!u) return false;
    return u.state === "read" || (p.frontier != null && u.sort_key <= p.frontier);
  }
  return sort != null && p.frontier != null && sort <= p.frontier;
}

export function universeView(franchiseId: number, db: DB = getDb(), opts: { maxNodes?: number } = {}): UniverseView {
  const f = getFranchise(franchiseId, db);
  const shield = shieldOn(db);
  const memberIds = f.members.map((m) => m.mediaId);
  const prog = progressFor(memberIds, db);
  const ph = memberIds.map(() => "?").join(",") || "NULL";

  // Relations touching members (members ↔ members and members → outside titles).
  const rels = memberIds.length
    ? all<{ id: number; from_media_id: number; to_media_id: number; relation: UniverseRelation; source: "user" | "provider"; note: string }>(
        db,
        `SELECT id, from_media_id, to_media_id, relation, source, note FROM media_relation WHERE hidden = 0 AND (from_media_id IN (${ph}) OR to_media_id IN (${ph})) ORDER BY source = 'user' DESC, id`,
        ...memberIds, ...memberIds,
      )
    : [];
  const spin = new Set<number>(), alt = new Set<number>();
  for (const r of rels) {
    if (SPIN.includes(r.relation)) spin.add(r.to_media_id);
    if (ALT.includes(r.relation)) alt.add(r.to_media_id);
  }
  const memberSet = new Set(memberIds);
  const groupOf = (id: number): GraphNode["group"] => (!memberSet.has(id) ? "related" : alt.has(id) ? "alternate" : spin.has(id) ? "spinoff" : "main");
  const groups = { main: memberIds.filter((id) => groupOf(id) === "main"), spinoff: memberIds.filter((id) => groupOf(id) === "spinoff"), alternate: memberIds.filter((id) => groupOf(id) === "alternate") };

  // Graph: members first, then outside titles, capped.
  const maxNodes = Math.max(8, Math.min(200, opts.maxNodes ?? 40));
  const outside = [...new Set(rels.flatMap((r) => [r.from_media_id, r.to_media_id]).filter((id) => !memberSet.has(id)))];
  const all_ = [...memberIds, ...outside];
  const shownIds = all_.slice(0, maxNodes);
  const shown = new Set(shownIds);
  const info = new Map(
    (shownIds.length ? all<{ id: number; title: string; type: MediaType; year: number | null; status: string | null }>(db, `SELECT m.id, m.title, m.type, m.year, r.status FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.id IN (${shownIds.map(() => "?").join(",")})`, ...shownIds) : []).map((r) => [r.id, r]),
  );
  // Layout: columns by year order, rows by group — deterministic, no physics (light for phones).
  const lanes: GraphNode["group"][] = ["main", "spinoff", "alternate", "related"];
  const sorted = shownIds.filter((id) => info.has(id)).sort((a, b) => (info.get(a)!.year ?? 9999) - (info.get(b)!.year ?? 9999) || info.get(a)!.title.localeCompare(info.get(b)!.title));
  const colOf = new Map<number, number>();
  const laneCount = new Map<string, number>();
  for (const id of sorted) {
    const g = groupOf(id);
    const n = laneCount.get(g) ?? 0;
    colOf.set(id, n);
    laneCount.set(g, n + 1);
  }
  const usedLanes = lanes.filter((l) => laneCount.get(l));
  const COLW = 170, ROWH = 110;
  const nodes: GraphNode[] = sorted.map((id) => {
    const m = info.get(id)!;
    const g = groupOf(id);
    return { id, title: m.title, type: m.type, year: m.year, href: mediaHref(m), member: memberSet.has(id), status: m.status, group: g, x: 20 + (colOf.get(id) ?? 0) * COLW, y: 20 + usedLanes.indexOf(g) * ROWH };
  });
  const edges: GraphEdge[] = [];
  const seenEdge = new Set<string>();
  for (const r of rels) {
    if (!shown.has(r.from_media_id) || !shown.has(r.to_media_id)) continue;
    const k = `${Math.min(r.from_media_id, r.to_media_id)}:${Math.max(r.from_media_id, r.to_media_id)}:${r.relation}`;
    if (seenEdge.has(k)) continue;
    seenEdge.add(k);
    edges.push({ id: r.id, from: r.from_media_id, to: r.to_media_id, relation: r.relation, label: UNIVERSE_RELATION_LABEL[r.relation] ?? r.relation, source: r.source, note: r.note ?? "" });
  }
  const width = 40 + Math.max(1, ...[...laneCount.values()]) * COLW;
  const height = 40 + Math.max(1, usedLanes.length) * ROWH;

  const rankings = f.members.filter((m) => m.rating != null).sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0)).slice(0, 10).map((m) => ({ id: m.mediaId, title: m.title, href: mediaHref({ id: m.mediaId, type: m.type as MediaType, title: m.title }), rating: m.rating!, type: m.type as MediaType }));

  // Characters appearing in member titles — each must be revealed in at least one of them.
  const chRows = memberIds.length
    ? all<{ id: number; name: string; image_url: string | null; role: string; media_id: number; title: string; first_episode_id: number | null; first_sort: number | null; first_unit_id: number | null }>(
        db,
        `SELECT c.id, c.name, c.image_url, cr.role, cr.media_id, m.title, cr.first_episode_id, cr.first_sort, cr.first_unit_id FROM character_role cr JOIN character c ON c.id = cr.character_id JOIN media m ON m.id = cr.media_id
          WHERE cr.media_id IN (${ph}) OR c.franchise_id = ? ORDER BY c.favorite DESC, c.rating IS NULL, c.rating DESC, c.name`,
        ...memberIds, franchiseId,
      )
    : [];
  const chars = new Map<number, UniverseView["characters"][number]>();
  const hiddenChar = new Set<number>();
  for (const r of chRows) {
    // Protagonists are not assumed safe: every character needs a revealed first appearance (or a finished title).
    const ok = revealedAt(db, prog, shield, r.media_id, r.first_episode_id, r.first_sort, r.first_unit_id) || (shield && prog.get(r.media_id)?.finished === true && r.first_episode_id == null && r.first_sort == null && r.first_unit_id == null && !isAiring(db, r.media_id));
    if (!ok) {
      if (!chars.has(r.id)) hiddenChar.add(r.id);
      continue;
    }
    hiddenChar.delete(r.id);
    const c = chars.get(r.id) ?? { id: r.id, name: r.name, imageUrl: r.image_url, role: r.role, titles: [] };
    if (!c.titles.includes(r.title)) c.titles.push(r.title);
    chars.set(r.id, c);
  }

  const lore = all<{ id: number; kind: string; name: string; description: string; reveal_media_id: number | null; reveal_episode_id: number | null; reveal_unit_id: number | null }>(db, `SELECT id, kind, name, description, reveal_media_id, reveal_episode_id, reveal_unit_id FROM lore_entity WHERE franchise_id = ? ORDER BY kind, name LIMIT 200`, franchiseId);
  let hiddenFactions = 0;
  const factions: UniverseView["factions"] = [];
  for (const l of lore) {
    // No reveal point recorded = you didn't mark it as a spoiler. With one, it waits until you get there.
    const marked = l.reveal_media_id != null || l.reveal_episode_id != null || l.reveal_unit_id != null;
    const mid = l.reveal_media_id ?? (l.reveal_episode_id ? one<{ m: number }>(db, `SELECT s.media_id m FROM episode e JOIN segment s ON s.id = e.segment_id WHERE e.id = ?`, l.reveal_episode_id)?.m ?? null : l.reveal_unit_id ? one<{ m: number }>(db, `SELECT media_id m FROM reading_unit WHERE id = ?`, l.reveal_unit_id)?.m ?? null : null);
    if (mid != null && !prog.has(mid)) prog.set(mid, progressFor([mid], db).get(mid)!);
    const ok = !marked || revealedAt(db, prog, shield, mid, l.reveal_episode_id, null, l.reveal_unit_id) || (!l.reveal_episode_id && !l.reveal_unit_id && mid != null && (prog.get(mid)?.finished ?? false) && !isAiring(db, mid));
    if (ok) factions.push({ id: l.id, kind: l.kind, name: l.name, description: l.description.slice(0, 300) });
    else hiddenFactions++;
  }

  const arcRows = all<{ id: number; name: string; kind: string; source: string; media_title: string | null }>(db, `SELECT sp.id, sp.name, sp.kind, sp.source, m.title media_title FROM story_part sp LEFT JOIN media m ON m.id = sp.media_id WHERE sp.franchise_id = ? OR (sp.media_id IN (${ph}) AND sp.kind = 'saga') ORDER BY sp.position LIMIT 60`, franchiseId, ...memberIds);
  const arcs = arcRows.filter((a) => a.source === "user" || !shield).map((a) => ({ id: a.id, name: a.name, kind: a.kind, mediaTitle: a.media_title }));

  const momRows = memberIds.length
    ? all<{ id: number; title: string; media_id: number; mtitle: string; mtype: MediaType; rating: number | null; favorite: number; spoiler: string; episode_id: number | null; unit_id: number | null }>(
        db,
        `SELECT mo.id, mo.title, mo.media_id, m.title mtitle, m.type mtype, mo.rating, mo.favorite, mo.spoiler, mo.episode_id, mo.unit_id FROM moment mo JOIN media m ON m.id = mo.media_id WHERE mo.media_id IN (${ph}) ORDER BY mo.favorite DESC, mo.rating IS NULL, mo.rating DESC, mo.created_at DESC LIMIT 60`,
        ...memberIds,
      )
    : [];
  let hiddenMoments = 0;
  const moments: UniverseView["moments"] = [];
  for (const m of momRows) {
    const ok = m.spoiler === "none" || revealedAt(db, prog, shield, m.media_id, m.episode_id, null, m.unit_id) || (!m.episode_id && !m.unit_id && (prog.get(m.media_id)?.finished ?? false));
    if (!ok) {
      hiddenMoments++;
      continue;
    }
    if (moments.length < 8) moments.push({ id: m.id, title: m.title, mediaTitle: m.mtitle, href: `${mediaHref({ id: m.media_id, type: m.mtype, title: m.mtitle })}#moments`, rating: m.rating, favorite: Boolean(m.favorite) });
  }

  const upcoming = memberIds.length
    ? all<{ id: number; media_id: number; title: string; type: MediaType; kind: string; date: string | null; precision: string; status: string }>(
        db,
        `SELECT e.id, e.media_id, m.title, m.type, e.kind, e.date, e.precision, e.status FROM release_event e JOIN media m ON m.id = e.media_id WHERE e.media_id IN (${ph}) AND e.status NOT IN ('released','cancelled') ORDER BY e.date IS NULL, e.date LIMIT 12`,
        ...memberIds,
      ).map((r) => ({ id: r.id, title: r.title, href: mediaHref({ id: r.media_id, type: r.type, title: r.title }), kind: r.kind, date: r.date, dateLabel: dateLabel(r.precision, r.status) }))
    : [];

  const otherUniverses = memberIds.length
    ? Object.entries(
        all<{ media_id: number; id: number; name: string }>(db, `SELECT fm.media_id, f.id, f.name FROM franchise_member fm JOIN franchise f ON f.id = fm.franchise_id WHERE fm.media_id IN (${ph}) AND f.id <> ? ORDER BY f.name`, ...memberIds, franchiseId)
          .reduce<Record<number, { id: number; name: string }[]>>((acc, r) => ((acc[r.media_id] ??= []).push({ id: r.id, name: r.name }), acc), {}),
      ).map(([mediaId, franchises]) => ({ mediaId: Number(mediaId), franchises }))
    : [];

  return {
    franchise: f, groups, graph: { nodes, edges, hiddenNodes: Math.max(0, all_.length - shownIds.length), width, height }, orders: ordersFor({ franchiseId }, db), release: derivedFranchiseOrder(franchiseId, db),
    rankings, characters: [...chars.values()].slice(0, 24), hiddenCharacters: hiddenChar.size, factions: factions.slice(0, 40), hiddenFactions, arcs, hiddenArcs: arcRows.length - arcs.length,
    moments, hiddenMoments, upcoming, otherUniverses, completion: f.progress,
  };
}

/** Still airing per the catalogue: a "completed" mark doesn't reveal what hasn't aired/been watched. */
function isAiring(db: DB, mediaId: number) {
  return Boolean(one(db, `SELECT 1 FROM media m JOIN anime_catalog c ON c.anilist_id = m.anilist_id WHERE m.id = ? AND c.status IN ('RELEASING','NOT_YET_RELEASED')`, mediaId));
}

/** Record a relationship (any of the universe types, including companion / alternate timeline / your own link). */
export function relate(fromId: number, toId: number, relation: UniverseRelation, note = "", db: DB = getDb()) {
  if (fromId === toId) throw new RepoError("invalid", "A title can't be related to itself.");
  if (!UNIVERSE_RELATIONS.includes(relation)) throw new RepoError("invalid", "Unknown relationship.");
  mediaRef(db, fromId);
  mediaRef(db, toId);
  db.prepare(`INSERT INTO media_relation (from_media_id, to_media_id, relation, source, provider, note, created_at) VALUES (?,?,?,'user',NULL,?,?) ON CONFLICT(from_media_id, to_media_id, relation, source) DO UPDATE SET hidden = 0, note = excluded.note`).run(fromId, toId, relation, note.slice(0, 500), now());
  audit(db, "add_relation", "media", fromId, { to: toId, relation, source: "user" });
}

/** Titles in your library not yet in this universe, for the "add a title" picker (search, capped). */
export function universeCandidates(franchiseId: number, q: string, db: DB = getDb()) {
  const like = `%${q.trim().replace(/[%_]/g, "")}%`;
  return all<{ id: number; title: string; type: MediaType; year: number | null }>(db, `SELECT id, title, type, year FROM media WHERE title LIKE ? AND id NOT IN (SELECT media_id FROM franchise_member WHERE franchise_id = ?) ORDER BY title LIMIT 20`, like, franchiseId);
}
