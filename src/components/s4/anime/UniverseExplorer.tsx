import Link from "next/link";
import type { UniverseView } from "@/lib/s4/anime/universe";
import { UNIVERSE_RELATION_LABEL } from "@/lib/s4/anime/universe";
import { UniverseGraph } from "./UniverseGraph";
import { UniverseRelate } from "./UniverseRelate";
import { DATE_LABEL_TEXT } from "@/lib/s4/anime/hq";
import { OpenOnWide } from "@/components/s5/ux/OpenOnWide";

/**
 * The Franchise Universe Explorer (server component) shown under a franchise's titles.
 * Everything here was spoiler-filtered in universeView(); counts of withheld items are shown
 * instead of the items themselves.
 */
export function UniverseExplorer({ v }: { v: UniverseView }) {
  const titleOf = new Map(v.graph.nodes.map((n) => [n.id, n.title]));
  const members = v.franchise.members;
  const name = (id: number) => members.find((m) => m.mediaId === id)?.title ?? titleOf.get(id) ?? `#${id}`;
  return (
    <div className="an-universe stack loose">
      <section className="panel" aria-labelledby="uv-map">
        <div className="an-shelf-head">
          <h2 id="uv-map" className="panel-title">Universe map</h2>
          <span className="an-dim">{v.graph.nodes.length} titles · {v.graph.edges.length} connections{v.graph.hiddenNodes ? ` · ${v.graph.hiddenNodes} more not drawn` : ""}</span>
        </div>
        {v.graph.nodes.length > 1 ? (
          <OpenOnWide className="an-details ux-uv-mapwrap" wide narrow={false}>
            <summary>Map view<span className="an-dim"> · best on larger screens</span></summary>
            <UniverseGraph nodes={v.graph.nodes} edges={v.graph.edges} width={v.graph.width} height={v.graph.height} />
          </OpenOnWide>
        ) : (
          <p className="hint">Add titles and connect them (sequel, spin-off, adaptation, alternate timeline…) to draw the map.</p>
        )}
        <OpenOnWide className="an-details" wide={v.graph.edges.length > 0 && v.graph.edges.length <= 12} narrow>
          <summary>Connections as a list</summary>
          {v.graph.edges.length ? (
            <ul className="an-list" role="list">
              {v.graph.edges.map((e) => (
                <li key={e.id}><span>{titleOf.get(e.from)}</span><span className="an-tag">{e.label}</span><span>{titleOf.get(e.to)}</span>{e.source !== "user" && <span className="an-dim">suggested by a provider</span>}</li>
              ))}
            </ul>
          ) : <p className="hint">No connections recorded.</p>}
        </OpenOnWide>
        <UniverseRelate franchiseId={v.franchise.id} members={members.map((m) => ({ id: m.mediaId, title: m.title }))} relations={Object.entries(UNIVERSE_RELATION_LABEL).map(([k, label]) => ({ k, label }))} />
      </section>

      <div className="an-uv-grid">
        <section className="panel" aria-labelledby="uv-story">
          <h2 id="uv-story" className="panel-title">Main story &amp; branches</h2>
          {([["Main story", v.groups.main], ["Spin-offs & companions", v.groups.spinoff], ["Remakes & alternate timelines", v.groups.alternate]] as const).map(([label, ids]) => ids.length ? (
            <div key={label}>
              <h3 className="an-h3">{label}</h3>
              <ul className="an-list" role="list">{ids.map((id) => <li key={id}>{name(id)}</li>)}</ul>
            </div>
          ) : null)}
        </section>

        <section className="panel" aria-labelledby="uv-order">
          <h2 id="uv-order" className="panel-title">Release order</h2>
          <ol className="an-list" role="list">
            {v.release.entries.map((e) => <li key={e.key} className={e.done ? "done" : ""}><span>{e.done ? "✓ " : ""}{e.href ? <Link href={e.href}>{e.label}</Link> : e.label}</span><span className="an-dim">{e.sub}</span></li>)}
          </ol>
          {v.orders.filter((o) => !o.derived).length > 0 && <p className="hint">Also saved: {v.orders.filter((o) => !o.derived).map((o) => o.name).join(", ")}. Your own order is the numbered list above the map.</p>}
        </section>

        <section className="panel" aria-labelledby="uv-rank">
          <h2 id="uv-rank" className="panel-title">Your ranking</h2>
          {v.rankings.length ? (
            <ol className="an-list" role="list">{v.rankings.map((r) => <li key={r.id}><Link href={r.href}>{r.title}</Link><span>{r.rating}★</span></li>)}</ol>
          ) : <p className="hint">Rate titles in this universe to rank them.</p>}
        </section>

        <section className="panel" aria-labelledby="uv-chars">
          <h2 id="uv-chars" className="panel-title">Characters</h2>
          {v.characters.length ? (
            <ul className="an-chips" role="list">{v.characters.map((c) => <li key={c.id}><Link className="chip" href={`/characters/${c.id}`}>{c.name}</Link></li>)}</ul>
          ) : <p className="hint">No characters you've reached yet.</p>}
          {v.hiddenCharacters > 0 && <p className="hint">{v.hiddenCharacters} more hidden until they appear where you are.</p>}
        </section>

        <section className="panel" aria-labelledby="uv-lore">
          <h2 id="uv-lore" className="panel-title">Factions, places &amp; lore</h2>
          {v.factions.length ? (
            <ul className="an-list" role="list">{v.factions.map((l) => <li key={l.id}><span className="an-tag">{l.kind}</span><span>{l.name}</span></li>)}</ul>
          ) : <p className="hint">No factions or locations recorded for this universe.</p>}
          {v.hiddenFactions > 0 && <p className="hint">{v.hiddenFactions} hidden until you reach them.</p>}
        </section>

        <section className="panel" aria-labelledby="uv-arcs">
          <h2 id="uv-arcs" className="panel-title">Sagas</h2>
          {v.arcs.length ? <ul className="an-list" role="list">{v.arcs.map((a) => <li key={a.id}><span>{a.name}</span><span className="an-dim">{a.mediaTitle}</span></li>)}</ul> : <p className="hint">Sagas you add on title pages appear here.</p>}
          {v.hiddenArcs > 0 && <p className="hint">{v.hiddenArcs} imported saga name{v.hiddenArcs === 1 ? "" : "s"} hidden.</p>}
        </section>

        <section className="panel" aria-labelledby="uv-moments">
          <h2 id="uv-moments" className="panel-title">Moments</h2>
          {v.moments.length ? <ul className="an-list" role="list">{v.moments.map((m) => <li key={m.id}><Link href={m.href}>{m.title}</Link><span className="an-dim">{m.mediaTitle}</span>{m.rating != null && <span>{m.rating}★</span>}</li>)}</ul> : <p className="hint">Moments you log in these titles appear here.</p>}
          {v.hiddenMoments > 0 && <p className="hint">{v.hiddenMoments} moment{v.hiddenMoments === 1 ? "" : "s"} hidden by the Spoiler Shield.</p>}
        </section>

        <section className="panel" aria-labelledby="uv-up">
          <h2 id="uv-up" className="panel-title">Upcoming</h2>
          {v.upcoming.length ? <ul className="an-list" role="list">{v.upcoming.map((u) => <li key={u.id}><Link href={u.href}>{u.title}</Link><span className="an-dim">{u.kind}</span><span className={`an-date d-${u.dateLabel}`}>{u.date ?? "No date"} · {DATE_LABEL_TEXT[u.dateLabel]}</span></li>)}</ul> : <p className="hint">No upcoming releases recorded.</p>}
        </section>

        {v.otherUniverses.length > 0 && (
          <section className="panel" aria-labelledby="uv-other">
            <h2 id="uv-other" className="panel-title">Also part of</h2>
            <ul className="an-list" role="list">{v.otherUniverses.map((o) => <li key={o.mediaId}><span>{name(o.mediaId)}</span><span>{o.franchises.map((f, i) => <span key={f.id}>{i ? ", " : ""}<Link href={`/franchises/${f.id}`}>{f.name}</Link></span>)}</span></li>)}</ul>
            <p className="hint">One record per title — belonging to several universes never duplicates it.</p>
          </section>
        )}
      </div>
    </div>
  );
}
