import Link from "next/link";
import { listJournalEntries } from "@/lib/s5/journal/entries";

/**
 * Your journal entries about a title, character or franchise, on its page (server-rendered; link
 * cards inside already went through the Spoiler Shield). Entries about a title include those
 * linked through its review or moments.
 */
export function JournalFor({ subject, id, name }: { subject: "media" | "character" | "franchise"; id: number; name: string }) {
  const r = listJournalEntries(subject === "media" ? { mediaId: id, limit: 5 } : { subject: { subject, id }, limit: 5 });
  const param = subject === "media" ? "media" : subject;
  return (
    <section className="panel jr-for" aria-labelledby={`jr-for-${subject}-${id}`}>
      <header className="section-head">
        <h2 id={`jr-for-${subject}-${id}`}>Journal</h2>
        <Link className="btn small ghost" href={`/journal/new?${param}=${id}`}>Write about {subject === "media" ? "this" : name}</Link>
      </header>
      {r.items.length ? (
        <ul className="jr-for-list">
          {r.items.map((e) => (
            <li key={e.id}>
              <Link href={`/journal/${e.id}`}>
                <span className="jr-for-when">{e.when}</span>
                <strong>{e.title || e.excerpt.slice(0, 60) || "Untitled entry"}</strong>
                {e.title && e.excerpt && <span className="hint">{e.excerpt.slice(0, 140)}</span>}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint">Your reflections on {name}, over time, in your own words. Nothing written yet.</p>
      )}
      {r.total > r.items.length && <Link className="hint" href={subject === "media" ? `/journal?media=${id}` : `/journal?about=${subject}:${id}`}>All {r.total} entries →</Link>}
    </section>
  );
}
