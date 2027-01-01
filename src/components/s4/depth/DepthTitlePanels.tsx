import Link from "next/link";
import type { MediaType } from "@/lib/domain/types";
import { getDb } from "@/lib/db";
import { all } from "@/lib/repo/eco/util";
import { labTitle } from "@/lib/s4/depth/lab";
import { loreForMedia, LORE_LABEL } from "@/lib/s4/depth/lore";
import { characterVisibility, shieldOn } from "@/lib/s4/depth/reveal";
import { CriteriaEditor } from "./LabEditor";

/**
 * Depth panels on a title page: Rating Lab criteria, characters, factions & places, and links to
 * Compare and the Hall of Fame. Collapsed by default so the title page stays calm; hidden
 * characters and lore are counted, never named.
 */
export async function DepthTitlePanels({ mediaId }: { mediaId: number; type: MediaType }) {
  const db = getDb();
  let lab: ReturnType<typeof labTitle> | null = null;
  try {
    lab = labTitle(mediaId, db);
  } catch {
    return null;
  }
  const shield = shieldOn(db);
  const chars = all<{ id: number; name: string; role: string; rating: number | null }>(
    db,
    `SELECT c.id, c.name, r.role, c.rating FROM character_role r JOIN character c ON c.id = r.character_id WHERE r.media_id = ?
      ORDER BY CASE r.role WHEN 'protagonist' THEN 0 WHEN 'antagonist' THEN 1 WHEN 'supporting' THEN 2 ELSE 3 END, c.name COLLATE NOCASE LIMIT 200`,
    mediaId,
  );
  const vis = characterVisibility(chars.map((c) => c.id), db, shield);
  // Listed here only when revealed ON THIS TITLE (a character you know from elsewhere may still
  // arrive later here; their role on this title would be the spoiler).
  const shown = chars.filter((c) => !shield || vis.get(c.id)?.appearances.some((a) => a.mediaId === mediaId && a.revealed));
  const hiddenChars = chars.length - shown.length;
  const lore = loreForMedia(mediaId, db);
  const hall = all<{ category: string }>(db, `SELECT category FROM hall_of_fame WHERE subject = 'media' AND subject_id = ?`, mediaId);
  const scored = lab.scores.filter((s) => s.score != null).length;
  return (
    <section className="dp-title" aria-label="Depth">
      <details className="panel dp-section">
        <summary>
          <h2>Rating Lab</h2>
          <span className="muted dp-small">{scored ? `${scored} criteria scored · average ${lab.criteriaAverage ?? "—"}` : "Optional criteria"} · overall {lab.overall != null ? `${lab.overall}★` : "not rated"}</span>
        </summary>
        <p className="dp-small muted">Criteria are separate from your overall rating, which stays exactly as you set it.</p>
        <CriteriaEditor subject="media" id={mediaId} criteria={lab.criteria} initial={lab.scores} weights={lab.template ? Object.fromEntries(lab.template.criteria.map((c) => [c.key, c.weight])) : undefined} />
        <p className="dp-small"><Link href={`/lab?title=${mediaId}`}>Full lab: history, templates, derived views →</Link></p>
      </details>
      {(chars.length > 0 || lore.length > 0) && (
        <details className="panel dp-section">
          <summary>
            <h2>Characters, factions &amp; places</h2>
            <span className="muted dp-small">{shown.length} character{shown.length === 1 ? "" : "s"}{lore.length ? ` · ${lore.length} lore` : ""}{hiddenChars ? ` · ${hiddenChars} hidden` : ""}</span>
          </summary>
          {shown.length > 0 && (
            <ul className="chips">
              {shown.slice(0, 40).map((c) => <li key={c.id}><Link className="chip" href={`/characters/${c.id}`}>{c.name} <span className="muted">· {c.role}{c.rating != null ? ` · ${c.rating}★` : ""}</span></Link></li>)}
            </ul>
          )}
          {hiddenChars > 0 && <p className="dp-small muted">{hiddenChars} character{hiddenChars === 1 ? " is" : "s are"} hidden until you get further.</p>}
          {lore.length > 0 && (
            <ul className="chips">
              {lore.map((l) => <li key={l.id}><Link className="chip" href={`/lore/${l.id}`}>{l.name} <span className="muted">· {LORE_LABEL[l.kind]}</span></Link></li>)}
            </ul>
          )}
          <p className="dp-small"><Link href={`/characters?view=boards`}>Character leaderboards →</Link></p>
        </details>
      )}
      <nav className="toolbar dp-title-links" aria-label="Compare and Hall of Fame">
        <Link className="btn small ghost" href={`/compare?s=media:${mediaId}`}>Compare with…</Link>
        {hall.length ? <Link className="btn small ghost" href="/hall">In your Hall of Fame ({hall.map((h) => h.category).join(", ")})</Link> : <Link className="btn small ghost" href={`/hall?add=media:${mediaId}`}>Add to Hall of Fame</Link>}
      </nav>
    </section>
  );
}
