import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { Poster } from "@/components/Poster";
import { Stars } from "@/components/Stars";
import { listReading, readingOverview, READING_KINDS } from "@/lib/s4/track/reading";
import { TYPE_LABEL, type MediaType } from "@/lib/domain/types";
import { fmtMinutes } from "@/lib/s4/track/labels";

export const metadata = { title: "Reading" };
type SP = Record<string, string | undefined>;
const STATUS: [string, string][] = [["", "All"], ["watching", "Reading"], ["plan", "Want to read"], ["completed", "Finished"], ["on_hold", "Paused"], ["dropped", "Abandoned"]];
const href = (sp: SP, patch: SP) => {
  const q = new URLSearchParams(Object.entries({ ...sp, ...patch }).filter(([, v]) => v) as [string, string][]);
  if (!("page" in patch)) q.delete("page");
  return `/reading${q.toString() ? `?${q}` : ""}`;
};

export default async function ReadingPage({ searchParams }: { searchParams: Promise<SP> }) {
  await requireOwnerPage("/reading");
  const sp = await searchParams;
  const kind = READING_KINDS.includes(sp.kind as MediaType) ? (sp.kind as MediaType) : undefined;
  const sort = (["recent", "title", "rating"].includes(sp.sort ?? "") ? sp.sort : "recent") as "recent" | "title" | "rating";
  const page = Math.max(1, Number(sp.page) || 1);
  const o = readingOverview();
  const r = listReading({ kind, subtype: sp.subtype?.slice(0, 40) || undefined, status: sp.status || undefined, q: sp.q?.slice(0, 100) || undefined, sort, page });
  const pages = Math.max(1, Math.ceil(r.total / r.pageSize));
  return (
    <Shell active="books">
      <header className="page-head">
        <div>
          <p className="eyebrow">Library</p>
          <h1>Reading</h1>
          <p className="sub">Books, audiobooks, light novels, manga, webtoons, comics and visual novels. Chapters, pages and listening time are kept as separate facts.</p>
        </div>
      </header>
      <dl className="trk-facts">
        {o.byKind.map((k) => <div key={k.type}><dt>{TYPE_LABEL[k.type]}</dt><dd>{k.total}</dd><small>{k.active} in progress · {k.finished} finished</small></div>)}
        <div><dt>Units read</dt><dd>{o.unitsRead.toLocaleString()}</dd><small>chapters, issues, volumes</small></div>
        <div><dt>Recorded time</dt><dd>{o.readMin ? fmtMinutes(o.readMin) : "—"}</dd>{o.listenMin > 0 && <small>+ {fmtMinutes(o.listenMin)} listened</small>}</div>
      </dl>
      <nav className="trk-filters" aria-label="Filter reading">
        <div className="seg">
          <Link href={href(sp, { kind: undefined, subtype: undefined })} aria-current={!kind && !sp.subtype ? "page" : undefined}>All</Link>
          {READING_KINDS.map((k) => <Link key={k} href={href(sp, { kind: k, subtype: undefined })} aria-current={kind === k && !sp.subtype ? "page" : undefined}>{TYPE_LABEL[k]}</Link>)}
          {o.subtypes.map((s) => <Link key={`${s.type}${s.subtype}`} href={href(sp, { kind: s.subtype === "visual_novel" ? undefined : s.type, subtype: s.subtype })} aria-current={sp.subtype === s.subtype ? "page" : undefined}>{s.label} <span className="n">{s.count}</span></Link>)}
        </div>
        <div className="seg">{STATUS.map(([k, l]) => <Link key={k} href={href(sp, { status: k || undefined })} aria-current={(sp.status ?? "") === k ? "page" : undefined}>{l}</Link>)}</div>
        <form action="/reading" className="trk-search">
          {kind && <input type="hidden" name="kind" value={kind} />}
          {sp.subtype && <input type="hidden" name="subtype" value={sp.subtype} />}
          {sp.status && <input type="hidden" name="status" value={sp.status} />}
          <select className="select" name="sort" aria-label="Sort" defaultValue={sort}><option value="recent">Recently read</option><option value="rating">Your rating</option><option value="title">Title</option></select>
          <input className="input" type="search" name="q" aria-label="Search reading" placeholder="Search" defaultValue={sp.q ?? ""} />
          <button className="btn small">Apply</button>
        </form>
      </nav>
      {r.items.length === 0 ? (
        <div className="empty-state"><p>Nothing here yet.</p><p className="hint"><Link href="/studio/new">Add a book, manga or comic</Link>, then set its format (audiobook, webtoon, light novel…) on its page.</p></div>
      ) : (
        <ul className="trk-grid">
          {r.items.map((b) => (
            <li key={b.id}>
              <Link href={b.href} className="trk-card">
                <Poster url={b.posterUrl} title={b.title} />
                <span className="tile-text">
                  <b>{b.title}</b>
                  <small>{[b.subtypeLabel ?? TYPE_LABEL[b.type], b.creators.join(", ")].filter(Boolean).join(" · ")}</small>
                  <small>{[b.units ? `${b.units.read}/${b.units.total} ${b.units.kind}s` : null, b.listenMin ? `${fmtMinutes(b.listenMin)} listened` : null, b.readMin ? `${fmtMinutes(b.readMin)} read` : null, b.rereads ? `${b.rereads} reread${b.rereads === 1 ? "" : "s"}` : null].filter(Boolean).join(" · ") || "No progress recorded"}</small>
                  {b.units && b.units.total > 0 && <span className="trk-bar" aria-hidden="true"><span style={{ width: `${Math.round((b.units.read / b.units.total) * 100)}%` }} /></span>}
                  {b.rating != null && <Stars value={b.rating} size={12} />}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        <nav className="pager" aria-label="Pages">
          {page > 1 && <Link className="btn small ghost" href={href(sp, { page: String(page - 1) })}>← Previous</Link>}
          <span>Page {page} of {pages}</span>
          {page < pages && <Link className="btn small ghost" href={href(sp, { page: String(page + 1) })}>Next →</Link>}
        </nav>
      )}
    </Shell>
  );
}
