import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { getWikiBySlug, VERIFICATION_LABEL } from "@/lib/s4/memory/wiki";
import { WikiBlocks } from "@/components/s4/memory/WikiBlocks";
import { WikiEditor, WikiNoteActions } from "@/components/s4/memory/WikiEditor";

export const dynamic = "force-dynamic";
export const metadata = { title: "Wiki note" };

export default async function WikiNotePage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ edit?: string }> }) {
  const { slug } = await params;
  await requireOwnerPage(`/wiki/${slug}`);
  const n = getWikiBySlug(decodeURIComponent(slug));
  if (!n) notFound();
  const edit = (await searchParams).edit === "1" && !n.withheld;
  return (
    <Shell active="diary">
      <nav className="crumbs" aria-label="Breadcrumb"><Link href="/wiki">Wiki</Link></nav>
      {n.withheld ? (
        <div className="panel empty-state">
          <h1>Hidden note</h1>
          <p>This note is tied to a later point of a story than you've reached, so the Spoiler Shield keeps it hidden. It will appear once you get there or finish the title.</p>
        </div>
      ) : edit ? (
        <>
          <header className="page-head"><div><h1>Edit note</h1></div></header>
          <WikiEditor note={n} />
        </>
      ) : (
        <article className="wk-note">
          <header className="page-head">
            <div>
              <p className="eyebrow">{n.kind}</p>
              <h1>{n.title}</h1>
              <p className="sub">
                <span className={`wk-badge v-${n.verification}`}>{VERIFICATION_LABEL[n.verification]}</span>
                {n.subject && <> · about {n.subject.href ? <Link href={n.subject.href}>{n.subject.title}</Link> : n.subject.title}</>}
                {n.reveal.label && <> · spoiler point: {n.reveal.label}</>}
                {" "}· <span className="wk-nowrap">edited {n.updatedAt.slice(0, 10)}</span>
              </p>
            </div>
            <Link className="btn" href={`/wiki/${encodeURIComponent(n.slug)}?edit=1`}>Edit</Link>
          </header>
          <div className="wk-layout">
            <section className="panel"><WikiBlocks blocks={n.blocks} /></section>
            <aside className="wk-side">
              {n.tags.length > 0 && <section className="panel"><h2>Tags</h2><p className="mo-kinds">{n.tags.map((t) => <Link key={t} className="chip" href={`/wiki?tag=${encodeURIComponent(t)}`}>#{t}</Link>)}</p></section>}
              <section className="panel">
                <h2>Links</h2>
                {n.links.length ? <ul>{n.links.map((l) => <li key={`${l.subject}:${l.id}`}>{l.href ? <Link href={l.href}>{l.title}</Link> : l.title} <small className="sub">{l.subject}</small></li>)}</ul> : <p className="sub">No links yet.</p>}
              </section>
              <section className="panel">
                <h2>Backlinks</h2>
                {n.backlinks.length ? <ul>{n.backlinks.map((b) => <li key={b.id}><Link href={`/wiki/${encodeURIComponent(b.slug)}`}>{b.title}</Link></li>)}</ul> : <p className="sub">No other note links here.</p>}
              </section>
              <WikiNoteActions note={n} />
            </aside>
          </div>
        </article>
      )}
    </Shell>
  );
}
