"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Poster } from "@/components/Poster";
import { useEco } from "@/components/eco/hub/useEco";
import { TYPE_LABEL } from "@/lib/domain/types";
import type { CollectionTotals, OwnedItem } from "@/lib/s4/track/collection";
import { CONDITION_LABEL, money } from "@/lib/s4/track/labels";

const VIEWS = [
  { key: "shelves", label: "Shelves" },
  { key: "wall", label: "Poster wall" },
  { key: "grid", label: "Grid" },
  { key: "list", label: "List" },
] as const;
type View = (typeof VIEWS)[number]["key"];

/** The Collection Room views. Filters live in the URL so they survive reloads and sharing. */
export function CollectionRoom({ items, totals, total, page, pageSize, view, scope }: { items: OwnedItem[]; totals: CollectionTotals; total: number; page: number; pageSize: number; view: View; scope: string }) {
  const router = useRouter();
  const sp = useSearchParams();
  const { busy, run } = useEco();
  const go = (patch: Record<string, string | null>) => {
    const q = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(patch)) (v == null || v === "" ? q.delete(k) : q.set(k, v));
    if (!("page" in patch)) q.delete("page");
    router.push(`/collection${q.toString() ? `?${q}` : ""}`);
  };
  const shelves = new Map<string, OwnedItem[]>();
  for (const i of items) {
    const k = i.shelf ?? "Not on a shelf";
    shelves.set(k, [...(shelves.get(k) ?? []), i]);
  }
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const line = (i: OwnedItem) => [i.editionLabel, i.platform, i.condition ? CONDITION_LABEL[i.condition] : null, money(i.priceCents, i.currency)].filter(Boolean).join(" · ");

  const card = (i: OwnedItem) => (
    <li key={i.id} className="col-card">
      <Link href={i.href} className="col-card-link">
        <Poster url={i.posterUrl} title={i.title} />
        <span className="tile-text"><b>{i.title}</b><small>{line(i) || TYPE_LABEL[i.type]}</small></span>
      </Link>
      {i.collector && <span className="pill col-badge">Collector&apos;s</span>}
      {i.wishlist && <button className="btn small col-got" disabled={busy} onClick={() => run("collection.acquire", { id: i.id }, { ok: `${i.title} moved to your collection.` })}>Got it</button>}
    </li>
  );

  return (
    <>
      <dl className="trk-facts col-totals" aria-label="Collection totals">
        <div><dt>Copies owned</dt><dd>{totals.owned.toLocaleString()}</dd><small>{totals.titles} title{totals.titles === 1 ? "" : "s"}</small></div>
        <div><dt>Wishlist</dt><dd>{totals.wishlist}</dd></div>
        <div><dt>Collector&apos;s editions</dt><dd>{totals.collector}</dd></div>
        <div>
          <dt>Recorded purchase prices</dt>
          <dd>{totals.recordedSpend.length ? totals.recordedSpend.map((s) => money(s.cents, s.currency)).join(" + ") : "—"}</dd>
          <small>{totals.priced} of {totals.owned} copies have a price you entered; no valuations, no conversion</small>
        </div>
      </dl>

      <div className="col-bar" role="toolbar" aria-label="Collection filters">
        <div className="seg" role="group" aria-label="Show">
          {[["owned", "Owned"], ["wishlist", "Wishlist"], ["access", "Subscriptions & loans"], ["all", "Everything"]].map(([k, l]) => (
            <button key={k} className={`seg-b${scope === k ? " on" : ""}`} aria-pressed={scope === k} onClick={() => go({ scope: k === "owned" ? null : k })}>{l}</button>
          ))}
        </div>
        <div className="seg" role="group" aria-label="View">
          {VIEWS.map((v) => <button key={v.key} className={`seg-b${view === v.key ? " on" : ""}`} aria-pressed={view === v.key} onClick={() => go({ view: v.key === "shelves" ? null : v.key })}>{v.label}</button>)}
        </div>
        {totals.shelves.length > 0 && (
          <select className="select" aria-label="Shelf" value={sp.get("shelf") ?? ""} onChange={(e) => go({ shelf: e.target.value || null })}>
            <option value="">All shelves</option>{totals.shelves.map((s) => <option key={s.name} value={s.name}>{s.name} ({s.count})</option>)}
          </select>
        )}
        {totals.platforms.length > 0 && (
          <select className="select" aria-label="Platform" value={sp.get("platform") ?? ""} onChange={(e) => go({ platform: e.target.value || null })}>
            <option value="">All platforms & formats</option>{totals.platforms.map((s) => <option key={s.name} value={s.name}>{s.name} ({s.count})</option>)}
          </select>
        )}
        <form onSubmit={(e) => { e.preventDefault(); go({ q: (new FormData(e.currentTarget).get("q") as string) || null }); }}>
          <input className="input" type="search" name="q" aria-label="Search the collection" placeholder="Search" defaultValue={sp.get("q") ?? ""} />
        </form>
      </div>

      {items.length === 0 ? (
        <div className="empty-state">
          <p>{scope === "wishlist" ? "Your wishlist is empty." : "Nothing here yet."}</p>
          <p className="hint">Open any title and use “In your collection” to add the copies you own, with their edition, condition, shelf and the price you paid.</p>
        </div>
      ) : view === "list" ? (
        <table className="col-table">
          <thead><tr><th scope="col">Title</th><th scope="col">Edition / platform</th><th scope="col">Condition</th><th scope="col">Shelf</th><th scope="col">Paid</th><th scope="col">Since</th></tr></thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.id}>
                <td><Link href={i.href}>{i.title}</Link>{i.collector && <span className="pill">Collector&apos;s</span>}{i.wishlist && <span className="pill">wishlist</span>}</td>
                <td>{[i.editionLabel, i.platform].filter(Boolean).join(" · ") || "—"}</td>
                <td>{i.condition ? CONDITION_LABEL[i.condition] : "—"}</td>
                <td>{i.shelf ?? "—"}</td>
                <td>{money(i.priceCents, i.currency) ?? "—"}</td>
                <td>{i.acquiredOn ?? i.since ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : view === "shelves" ? (
        [...shelves].map(([name, list]) => (
          <section key={name} className="col-shelf" aria-label={`Shelf: ${name}`}>
            <h2>{name} <span className="row-count">{list.length}</span></h2>
            <ul className="col-shelf-row">{list.map(card)}</ul>
          </section>
        ))
      ) : (
        <ul className={view === "wall" ? "col-wall" : "col-grid"}>{items.map(card)}</ul>
      )}

      {pages > 1 && (
        <nav className="pager" aria-label="Pages">
          <button className="btn small ghost" disabled={page <= 1} onClick={() => go({ page: String(page - 1) })}>← Previous</button>
          <span>Page {page} of {pages}</span>
          <button className="btn small ghost" disabled={page >= pages} onClick={() => go({ page: String(page + 1) })}>Next →</button>
        </nav>
      )}
    </>
  );
}
