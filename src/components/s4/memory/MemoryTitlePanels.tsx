import Link from "next/link";
import type { MediaType } from "@/lib/domain/types";
import { getDb } from "@/lib/db";
import { listMoments } from "@/lib/s4/memory/moments";
import { listWikiNotes, VERIFICATION_LABEL } from "@/lib/s4/memory/wiki";
import { listMemories } from "@/lib/s4/memory/memories";
import { TitleMoments } from "./TitleMoments";

/**
 * Memory area on a title page: moments (spoiler-checked on the server — hidden ones are never sent),
 * quick moment logging, wiki notes about or mentioning the title, and memories linked to it.
 */
export async function MemoryTitlePanels({ mediaId }: { mediaId: number; type: MediaType }) {
  const db = getDb();
  const title = (db.prepare(`SELECT title FROM media WHERE id = ?`).pluck().get(mediaId) as string | undefined) ?? "";
  const moments = listMoments({ mediaId, limit: 6 }, db);
  const notes = listWikiNotes({ subject: { subject: "media", id: mediaId }, limit: 6 }, db);
  const memories = listMemories({ subject: { subject: "media", id: mediaId }, limit: 4 }, db);
  return (
    <>
      <section className="panel mo-title-panel" aria-labelledby={`mo-h-${mediaId}`}>
        <header>
          <h2 id={`mo-h-${mediaId}`}>Moments</h2>
          {moments.total > 0 && <Link className="btn small ghost" href={`/moments?title=${mediaId}`}>All {moments.total}</Link>}
        </header>
        <TitleMoments mediaId={mediaId} mediaTitle={title} initial={moments.items} withheld={moments.withheld} />
      </section>
      <section className="panel wk-title-panel" aria-labelledby={`wk-h-${mediaId}`}>
        <header>
          <h2 id={`wk-h-${mediaId}`}>Notes & memories</h2>
          <span className="mo-kinds">
            <Link className="btn small" href={`/wiki/new?about=media:${mediaId}`}>+ Wiki note</Link>
            <Link className="btn small" href="/memories">+ Memory</Link>
          </span>
        </header>
        {notes.items.length === 0 && memories.items.length === 0 ? (
          <p className="sub">No notes or memories about {title} yet.{notes.withheld ? ` ${notes.withheld} hidden by the Spoiler Shield.` : ""}</p>
        ) : (
          <ul className="wk-list">
            {notes.items.map((n) => (
              <li key={`n${n.id}`}><Link href={`/wiki/${encodeURIComponent(n.slug)}`}>{n.title}</Link> <span className={`wk-badge v-${n.verification}`}>{VERIFICATION_LABEL[n.verification]}</span></li>
            ))}
            {memories.items.map((m) => (
              <li key={`m${m.id}`}><Link href={`/memories?m=${m.id}`}>{m.title}</Link> <small className="sub">Memory · {m.when}</small></li>
            ))}
            {notes.withheld > 0 && <li className="sub">{notes.withheld} more hidden by the Spoiler Shield</li>}
          </ul>
        )}
      </section>
    </>
  );
}
