import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { listWikiNotes, VERIFICATION_LABEL, WIKI_KINDS, type Verification, type WikiKind } from "@/lib/s4/memory/wiki";

export const metadata = { title: "Personal Wiki" };
export const dynamic = "force-dynamic";

export default async function WikiIndex({ searchParams }: { searchParams: Promise<{ kind?: string; v?: string; tag?: string; q?: string; page?: string }> }) {
  await requireOwnerPage("/wiki");
  const sp = await searchParams;
  const kind = (WIKI_KINDS as readonly string[]).includes(sp.kind ?? "") ? (sp.kind as WikiKind) : undefined;
  const verification = sp.v && sp.v in VERIFICATION_LABEL ? (sp.v as Verification) : undefined;
  const page = Math.max(Number(sp.page) || 1, 1);
  const r = listWikiNotes({ kind, verification, tag: sp.tag, q: sp.q, limit: 50, offset: (page - 1) * 50 });
  const qs = (o: Record<string, string | undefined>) => "?" + new URLSearchParams(Object.entries({ kind, v: verification, tag: sp.tag, q: sp.q, ...o }).filter(([, v]) => v) as [string, string][]).toString();
  return (
    <Shell active="diary">
      <header className="page-head">
        <div>
          <h1>Personal Wiki</h1>
          <p className="sub">Your notes on characters, lore, factions, theories and research. Theories and personal notes are kept apart from facts you verified.</p>
        </div>
        <Link className="btn primary" href="/wiki/new">+ New note</Link>
      </header>
      <form className="mo-toolbar" action="/wiki">
        <input type="search" name="q" defaultValue={sp.q} aria-label="Search notes" placeholder="Search notes" />
        {kind && <input type="hidden" name="kind" value={kind} />}
        <button className="btn small">Search</button>
      </form>
      <nav className="mo-kinds" aria-label="Filter by type">
        <Link className="chip" aria-current={!kind} href={qs({ kind: undefined, page: undefined })}>All</Link>
        {WIKI_KINDS.map((k) => <Link key={k} className="chip" aria-current={kind === k} href={qs({ kind: k, page: undefined })}>{k}</Link>)}
      </nav>
      <nav className="mo-kinds" aria-label="Filter by what it is">
        {(Object.keys(VERIFICATION_LABEL) as Verification[]).map((v) => <Link key={v} className="chip" aria-current={verification === v} href={qs({ v: verification === v ? undefined : v, page: undefined })}>{VERIFICATION_LABEL[v]}</Link>)}
        {r.tags.slice(0, 20).map((t) => <Link key={t} className="chip" aria-current={sp.tag === t} href={qs({ tag: sp.tag === t ? undefined : t, page: undefined })}>#{t}</Link>)}
      </nav>
      <p className="sub">{r.total} {r.total === 1 ? "note" : "notes"}{r.withheld ? ` · ${r.withheld} hidden by the Spoiler Shield` : ""}</p>
      {r.items.length === 0 ? (
        <div className="panel empty-state"><h2>No notes here yet</h2><p>Start a note about a character, a faction, a timeline or a theory. Link to titles and characters with the “Link to…” box.</p></div>
      ) : (
        <ul className="wk-list">
          {r.items.map((n) => (
            <li key={n.id}>
              <Link href={`/wiki/${encodeURIComponent(n.slug)}`}><strong>{n.title}</strong></Link>
              <span className={`wk-badge v-${n.verification}`}>{VERIFICATION_LABEL[n.verification]}</span>
              <small className="sub">{n.kind}{n.subject ? ` · about ${n.subject.title}` : ""} · <span className="wk-nowrap">edited {n.updatedAt.slice(0, 10)}</span></small>
            </li>
          ))}
        </ul>
      )}
      <nav className="mo-kinds" aria-label="Pages">
        {page > 1 && <Link className="btn small" href={qs({ page: String(page - 1) })}>Previous</Link>}
        {page * 50 < r.total && <Link className="btn small" href={qs({ page: String(page + 1) })}>Next</Link>}
      </nav>
    </Shell>
  );
}
