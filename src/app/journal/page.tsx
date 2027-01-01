import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { posterSrc } from "@/lib/posterSrc";
import { listJournalEntries, type JournalQuery } from "@/lib/s5/journal/entries";
import { JOURNAL_LINK_SUBJECTS, LINK_LABEL, type JournalLinkSubject } from "@/lib/s5/journal/links";
import { currentJournalPrompt } from "@/lib/s5/journal/prompts";
import { JournalPrompt } from "@/components/s5/journal/JournalPrompt";
import { JournalExport } from "@/components/s5/journal/JournalActions";

export const metadata = { title: "Journal" };
export const dynamic = "force-dynamic";

const PAGE = 24;
type SP = { q?: string; mood?: string; fav?: string; year?: string; media?: string; about?: string; page?: string };

export default async function JournalPage({ searchParams }: { searchParams: Promise<SP> }) {
  await requireOwnerPage("/journal");
  const sp = await searchParams;
  const page = Math.max(Number(sp.page) || 1, 1);
  const [as, aid] = (sp.about ?? "").split(":");
  const about = (JOURNAL_LINK_SUBJECTS as readonly string[]).includes(as) && Number(aid) > 0 ? { subject: as as JournalLinkSubject, id: Number(aid) } : undefined;
  const q: JournalQuery = {
    q: sp.q?.slice(0, 200), mood: sp.mood?.slice(0, 40), favourite: sp.fav === "1", year: /^\d{4}$/.test(sp.year ?? "") ? sp.year : undefined,
    mediaId: Number(sp.media) > 0 ? Number(sp.media) : undefined, subject: about, limit: PAGE, offset: (page - 1) * PAGE,
  };
  const r = listJournalEntries(q);
  const filtered = Boolean(q.q || q.mood || q.favourite || q.year || q.mediaId || q.subject);
  const prompt = filtered ? null : currentJournalPrompt();
  const qs = (o: Partial<SP>) => {
    const p = new URLSearchParams(Object.entries({ q: sp.q, mood: sp.mood, fav: sp.fav, year: sp.year, media: sp.media, about: sp.about, ...o }).filter(([, v]) => v) as [string, string][]);
    const s = p.toString();
    return s ? `/journal?${s}` : "/journal";
  };
  // Group the chronological list by year for a calmer read.
  const groups: { label: string; items: typeof r.items }[] = [];
  for (const e of r.items) {
    const label = e.entryDate ? e.entryDate.slice(0, 4) : "Undated";
    const g = groups[groups.length - 1];
    if (g && g.label === label) g.items.push(e);
    else groups.push({ label, items: [e] });
  }

  return (
    <Shell active="diary">
      <header className="page-head jr-head">
        <div>
          <h1>Journal</h1>
          <p className="sub">Your reflections and experiences, in order, in your own words. Moments hold single scenes, the Memory Vault your big personal memories, the Wiki what you know — the journal is how it felt, over time.</p>
        </div>
        <div className="mv-actions">
          <JournalExport />
          <Link className="btn primary" href="/journal/new">New entry</Link>
        </div>
      </header>

      {prompt && <JournalPrompt prompt={prompt} />}

      <form className="mo-toolbar jr-toolbar-search" action="/journal" role="search">
        <input type="search" name="q" defaultValue={sp.q} aria-label="Search the journal" placeholder="Search entries, moods…" />
        {sp.mood && <input type="hidden" name="mood" value={sp.mood} />}
        {sp.year && <input type="hidden" name="year" value={sp.year} />}
        {sp.fav && <input type="hidden" name="fav" value={sp.fav} />}
        <button className="btn small">Search</button>
      </form>
      {(r.moods.length > 0 || r.years.length > 1) && (
        <nav className="mo-kinds jr-filters" aria-label="Filter the journal">
          <Link className="chip" aria-current={!filtered} href="/journal">All</Link>
          <Link className="chip" aria-current={sp.fav === "1"} href={qs({ fav: sp.fav === "1" ? undefined : "1", page: undefined })}>★ Favourites</Link>
          {r.years.map((y) => <Link key={y} className="chip" aria-current={sp.year === y} href={qs({ year: sp.year === y ? undefined : y, page: undefined })}>{y}</Link>)}
          {r.moods.slice(0, 16).map((m) => <Link key={m} className="chip" aria-current={sp.mood === m} href={qs({ mood: sp.mood === m ? undefined : m, page: undefined })}>{m}</Link>)}
        </nav>
      )}
      {(q.mediaId || q.subject) && <p className="hint">Showing entries about one {q.subject ? LINK_LABEL[q.subject.subject].toLowerCase() : "title"}. <Link href="/journal">Show all</Link></p>}

      {r.total === 0 ? (
        filtered ? (
          <div className="empty-state"><h2>No entries match</h2><p>Try fewer filters, or <Link href="/journal">see everything</Link>.</p></div>
        ) : (
          <div className="empty-state jr-empty">
            <h2>Your journal is empty</h2>
            <p>Write a few lines after something stays with you — a finale, a rewatch years later, a game you finally finished. Dates can be exact, rough, or unknown.</p>
            <Link className="btn primary" href="/journal/new">Write the first entry</Link>
          </div>
        )
      ) : (
        <div className="jr-timeline">
          <p className="hint">{r.total} {r.total === 1 ? "entry" : "entries"}</p>
          {groups.map((g) => (
            <section key={g.label} className="jr-year" aria-label={g.label}>
              <h2 className="jr-year-label">{g.label}</h2>
              <ol className="jr-cards">
                {g.items.map((e) => (
                  <li key={e.id} className={`jr-card${e.cover ? " has-cover" : ""}`}>
                    <Link href={`/journal/${e.id}`} className="jr-card-link">
                      {e.cover && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img className="jr-card-cover" src={posterSrc(e.cover)!} alt="" loading="lazy" />
                      )}
                      <div className="jr-card-body">
                        <span className="jr-card-when">{e.when}{e.favourite ? " · ★" : ""}{e.shared ? " · excerpt shared" : ""}</span>
                        <h3>{e.title || "Untitled entry"}</h3>
                        {e.excerpt && <p>{e.excerpt}</p>}
                        <div className="jr-card-meta">
                          {e.moods.slice(0, 3).map((m) => <span key={m} className="jr-mood">{m}</span>)}
                          {e.links.filter((l) => !l.withheld).slice(0, 3).map((l) => <span key={`${l.subject}:${l.id}`} className="jr-linkname">{l.title}</span>)}
                          {e.attachments > 0 && <span className="hint">{e.attachments} image{e.attachments === 1 ? "" : "s"}</span>}
                        </div>
                      </div>
                    </Link>
                  </li>
                ))}
              </ol>
            </section>
          ))}
          <nav className="mo-kinds" aria-label="Pages">
            {page > 1 && <Link className="btn small" href={qs({ page: String(page - 1) })}>Newer</Link>}
            {page * PAGE < r.total && <Link className="btn small" href={qs({ page: String(page + 1) })}>Older</Link>}
          </nav>
        </div>
      )}
    </Shell>
  );
}
