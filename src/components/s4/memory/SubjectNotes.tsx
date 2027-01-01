import Link from "next/link";
import { listWikiNotes, VERIFICATION_LABEL } from "@/lib/s4/memory/wiki";
import { listMoments } from "@/lib/s4/memory/moments";

/**
 * Your wiki notes (about or mentioning this subject) and, for characters, the moments they're in.
 * Server-rendered through the memory area's own spoiler shields: withheld items are counted only.
 */
export function SubjectNotes({ subject, id, name }: { subject: "character" | "franchise" | "lore"; id: number; name: string }) {
  const notes = listWikiNotes({ subject: { subject, id }, limit: 8 });
  const moments = subject === "character" ? listMoments({ characterId: id, sort: "rating" }) : null;
  const newNote = `/wiki/new?about=${subject}:${id}`;
  return (
    <section className="panel subject-notes" aria-labelledby={`sn-${subject}-${id}`}>
      <header className="section-head">
        <h2 id={`sn-${subject}-${id}`}>Your notes{moments ? " and moments" : ""}</h2>
        <Link className="btn small ghost" href={newNote}>New note</Link>
      </header>
      {notes.items.length ? (
        <ul className="sn-list">
          {notes.items.map((n) => (
            <li key={n.id}>
              <Link href={`/wiki/${n.slug}`}>{n.title}</Link> <span className="muted">· {VERIFICATION_LABEL[n.verification]}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No wiki notes mention {name} yet.</p>
      )}
      {notes.withheld > 0 && <p className="hint">{notes.withheld} note{notes.withheld === 1 ? "" : "s"} hidden until you reach {notes.withheld === 1 ? "its" : "their"} point in the story.</p>}
      {moments && (
        <>
          <h3>Moments</h3>
          {moments.items.length ? (
            <ul className="sn-list">
              {moments.items.slice(0, 8).map((m) => (
                <li key={m.id}>
                  <Link href={`/moments?m=${m.id}#moment-${m.id}`}>{m.title}</Link> <span className="muted">· {m.mediaTitle}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No moments logged with {name} yet.</p>
          )}
          {moments.withheld > 0 && <p className="hint">{moments.withheld} moment{moments.withheld === 1 ? "" : "s"} hidden until you get there.</p>}
        </>
      )}
    </section>
  );
}
