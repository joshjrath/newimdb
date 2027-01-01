import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { posterSrc } from "@/lib/posterSrc";
import { getJournalEntry } from "@/lib/s5/journal/entries";
import { LINK_LABEL, resolveJournalLinks, type JournalLinkSubject } from "@/lib/s5/journal/links";
import { plainText } from "@/lib/s5/journal/markup";
import { journalPrompts } from "@/lib/s5/journal/prompts";
import { JournalBody } from "@/components/s5/journal/JournalBody";
import { JournalEditor } from "@/components/s5/journal/JournalEditor";
import { JournalDetach, JournalEntryActions, JournalShare } from "@/components/s5/journal/JournalActions";

export const dynamic = "force-dynamic";

type P = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> };

export async function generateMetadata({ params }: P) {
  const { id } = await params;
  if (id === "new") return { title: "New journal entry" };
  return { title: "Journal entry" };
}

const PREFILL: [string, JournalLinkSubject][] = [["media", "media"], ["character", "character"], ["franchise", "franchise"], ["moment", "moment"], ["memory", "memory"], ["wiki", "wiki"]];

export default async function JournalEntryPage({ params, searchParams }: P) {
  const { id } = await params;
  const sp = await searchParams;
  await requireOwnerPage(`/journal/${id}`);

  if (id === "new") {
    const refs = PREFILL.flatMap(([k, subject]) => (sp[k] ?? "").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 10).map((n) => ({ subject, id: n })));
    const cards = resolveJournalLinks(refs);
    const initial = refs.map((r) => cards.get(`${r.subject}:${r.id}`)).filter((c) => !!c && !c.withheld) as NonNullable<ReturnType<typeof cards.get>>[];
    const prompt = sp.prompt ? journalPrompts().find((p) => p.key === sp.prompt) ?? null : null;
    return (
      <Shell active="diary">
        <Link className="crumb" href="/journal">← Journal</Link>
        <header className="page-head"><div><h1>New entry</h1><p className="sub">Private to you. Write as much or as little as you like.</p></div></header>
        <JournalEditor initialLinks={initial} promptKey={prompt?.key ?? null} promptText={prompt?.text ?? null} />
      </Shell>
    );
  }

  const n = Number(id);
  const entry = Number.isInteger(n) && n > 0 ? getJournalEntry(n) : null;
  if (!entry) notFound();

  if (sp.edit === "1") {
    return (
      <Shell active="diary">
        <Link className="crumb" href={`/journal/${entry.id}`}>← Back to the entry</Link>
        <header className="page-head"><div><h1>Edit entry</h1><p className="sub">The previous version is kept in the entry's history each time the words change.</p></div></header>
        <JournalEditor entry={entry} />
      </Shell>
    );
  }

  const hero = entry.attachmentsList[0]?.url ?? entry.links.find((l) => l.imageUrl && !l.withheld)?.imageUrl ?? null;
  const firstSentence = (plainText(entry.body).replace(/\s+/g, " ").trim().match(/^.{1,300}?[.!?](\s|$)/)?.[0] ?? plainText(entry.body).replace(/\s+/g, " ").trim().slice(0, 300)).trim();
  return (
    <Shell active="diary">
      <Link className="crumb" href="/journal">← Journal</Link>
      <article className="jr-entry">
        <header className={`jr-entry-hero${hero ? " has-art" : ""}`}>
          {hero && (
            // eslint-disable-next-line @next/next/no-img-element
            <img className="jr-entry-art" src={posterSrc(hero)!} alt="" aria-hidden="true" />
          )}
          <div className="jr-entry-head">
            <span className="jr-entry-when">{entry.when}{entry.favourite ? " · ★ Favourite" : ""}</span>
            <h1>{entry.title || "Untitled entry"}</h1>
            {entry.moods.length > 0 && <div className="jr-card-meta">{entry.moods.map((m) => <Link key={m} className="jr-mood" href={`/journal?mood=${encodeURIComponent(m)}`}>{m}</Link>)}</div>}
          </div>
        </header>
        <JournalEntryActions entry={entry} />
        <div className="jr-entry-grid">
          <div className="jr-entry-main">
            <JournalBody blocks={entry.blocks} />
            {entry.attachmentsList.length > 0 && (
              <ul className="jr-gallery" aria-label="Images">
                {entry.attachmentsList.map((a) => (
                  <li key={a.id}>
                    <figure>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={a.url} alt={a.caption || "Journal image"} loading="lazy" />
                      {a.caption && <figcaption>{a.caption}</figcaption>}
                    </figure>
                    <JournalDetach id={a.id} />
                  </li>
                ))}
              </ul>
            )}
          </div>
          <aside className="jr-entry-side">
            {entry.links.length > 0 && (
              <section className="panel jr-about" aria-label="About">
                <span className="mv-label">About</span>
                <ul>
                  {entry.links.map((l) => (
                    <li key={`${l.subject}:${l.id}`}>
                      <small>{LINK_LABEL[l.subject]}</small>
                      {l.href ? <Link href={l.href}>{l.title}</Link> : <span className="hint" title="Hidden by the Spoiler Shield">{l.title}</span>}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <JournalShare entry={entry} suggestion={firstSentence} />
            <p className="hint">Written {entry.createdAt.slice(0, 10)}{entry.updatedAt !== entry.createdAt ? ` · edited ${entry.updatedAt.slice(0, 10)}` : ""}</p>
          </aside>
        </div>
      </article>
    </Shell>
  );
}
