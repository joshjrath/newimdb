import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { DepthNav } from "@/components/s4/depth/DepthNav";
import { AddLore } from "@/components/s4/depth/LoreEditor";
import { LORE_KINDS, LORE_LABEL, listLore, type LoreKind } from "@/lib/s4/depth/lore";
import { posterSrc } from "@/lib/posterSrc";
import { all } from "@/lib/repo/eco/util";
import { getDb } from "@/lib/db";

export const metadata = { title: "Factions & places" };
export const dynamic = "force-dynamic";

export default async function LorePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwnerPage("/lore");
  const sp = await searchParams;
  const kind = (LORE_KINDS as readonly string[]).includes(sp.kind ?? "") ? (sp.kind as LoreKind) : undefined;
  const franchiseId = Number(sp.franchise) || undefined;
  const reveal = sp.spoilers === "1";
  const { items, hidden } = listLore({ kind, franchiseId, q: sp.q, reveal });
  const franchises = all<{ id: number; name: string }>(getDb(), `SELECT id, name FROM franchise ORDER BY name COLLATE NOCASE LIMIT 300`);
  // Paged: a large universe can hold thousands of entries; each page renders at most PAGE of them.
  const PAGE = 120;
  const pages = Math.max(1, Math.ceil(items.length / PAGE));
  const page = Math.min(Math.max(Number(sp.page) || 1, 1), pages);
  const pageItems = items.slice((page - 1) * PAGE, page * PAGE);
  const pageHref = (n: number) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(sp)) if (v && k !== "page") q.set(k, v);
    if (n > 1) q.set("page", String(n));
    const s = q.toString();
    return `/lore${s ? `?${s}` : ""}`;
  };
  const groups = new Map<string, typeof items>();
  for (const i of pageItems) {
    const k = i.franchise?.name ?? "No franchise";
    groups.set(k, [...(groups.get(k) ?? []), i]);
  }
  return (
    <Shell active="rankings">
      <header className="page-head">
        <div>
          <h1>Factions &amp; places</h1>
          <p className="sub">Factions, organizations, teams, locations, powers and more — linked to characters and titles, and hidden until you reach them.</p>
        </div>
        <AddLore franchises={franchises} />
      </header>
      <DepthNav at="lore" />
      <form className="toolbar panel dp-toolbar" action="/lore" role="search">
        <label className="grow"><span className="visually-hidden">Search</span><input className="input" type="search" name="q" defaultValue={sp.q ?? ""} placeholder="Name or alias" /></label>
        <label className="visually-hidden" htmlFor="lo-k">Kind</label>
        <select id="lo-k" className="select small" name="kind" defaultValue={kind ?? ""}>
          <option value="">Every kind</option>
          {LORE_KINDS.map((k) => <option key={k} value={k}>{LORE_LABEL[k]}</option>)}
        </select>
        {franchises.length > 0 && (
          <>
            <label className="visually-hidden" htmlFor="lo-f">Franchise</label>
            <select id="lo-f" className="select small" name="franchise" defaultValue={franchiseId ?? ""}>
              <option value="">All franchises</option>
              {franchises.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </>
        )}
        <button className="btn small" type="submit">Filter</button>
      </form>
      {hidden > 0 && (
        <p className="notice">{reveal ? <>Showing {hidden} hidden entr{hidden === 1 ? "y" : "ies"}. <Link href="/lore">Hide spoilers again</Link></> : <>{hidden} entr{hidden === 1 ? "y is" : "ies are"} hidden until you get further. <Link href="/lore?spoilers=1">Show (spoilers)</Link></>}</p>
      )}
      {items.length === 0 ? (
        <div className="panel empty-panel">
          <h2>{sp.q || kind ? "Nothing matches" : "No factions or places yet"}</h2>
          <p className="muted">Add the factions, teams, locations and powers you want to keep track of, then link characters and titles to them.</p>
        </div>
      ) : (
        [...groups].map(([g, list]) => (
          <section key={g} className="dp-group" aria-label={g}>
            <h2 className="dp-group-h">{g}</h2>
            <ul className="dp-grid">
              {list.map((i) => (
                <li key={i.id} className="dp-card card">
                  <Link className="dp-card-link" href={`/lore/${i.id}${reveal ? "?spoilers=1" : ""}`}>
                    <span className="dp-card-img" aria-hidden="true">{i.imageUrl ? <img src={posterSrc(i.imageUrl) ?? ""} alt="" loading="lazy" /> : <span className="dp-thumb-ph">{i.name.slice(0, 1)}</span>}</span>
                    <span className="dp-card-body">
                      <strong>{i.name}</strong>
                      <span className="pill">{LORE_LABEL[i.kind]}</span>
                      <span className="muted dp-small">{i.links} link{i.links === 1 ? "" : "s"}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
      {pages > 1 && (
        <nav className="pager" aria-label="Pages">
          {page > 1 && <Link className="btn small ghost" href={pageHref(page - 1)}>‹ Previous</Link>}
          <span className="muted">Page {page} of {pages} · {items.length} entries</span>
          {page < pages && <Link className="btn small ghost" href={pageHref(page + 1)}>Next ›</Link>}
        </nav>
      )}
    </Shell>
  );
}
