"use client";
import { useState } from "react";
import type { Franchise, RelationView } from "@/lib/repo/eco/franchises";
import { api } from "@/lib/client/api";
import { TYPE_LABEL, type MediaType } from "@/lib/domain/types";
import { useEco } from "./useEco";

type Hit = { id: number; title: string; type: MediaType; year: number | null; uid: string };

/** Related works across kinds (a book and its film are related, never merged) and franchises. */
export function RelationsPanel({ mediaId, relations, labels, franchises, allFranchises, hrefs }: { mediaId: number; relations: RelationView[]; labels: Record<string, string>; franchises: Franchise[]; allFranchises: { id: number; name: string }[]; hrefs: Record<number, string> }) {
  const { busy, run } = useEco();
  const [showHidden, setShowHidden] = useState(false);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [rel, setRel] = useState("related");
  const [fr, setFr] = useState("");
  const visible = relations.filter((r) => showHidden || !r.hidden);
  const hiddenCount = relations.filter((r) => r.hidden).length;

  const search = async (v: string) => {
    setQ(v);
    if (v.trim().length < 2) return setHits([]);
    try {
      const r = await api<{ items: Hit[] }>(`/api/media?q=${encodeURIComponent(v)}&pageSize=8`);
      setHits(r.items.filter((i) => i.id !== mediaId));
    } catch {
      setHits([]);
    }
  };
  const remove = (r: RelationView) =>
    run("relation.remove", { id: r.id }, {
      ok: r.source === "provider" ? "Hidden. Provider links are kept so updates don't bring them back." : "Relation removed.",
      undo: () => (r.source === "provider" ? { action: "relation.unhide", args: { id: r.id } } : { action: "relation.add", args: { fromId: r.stored.fromId, toId: r.stored.toId, relation: r.stored.relation, note: r.note || undefined } }),
    });

  return (
    <section className="panel eco-panel" aria-labelledby={`rel-h-${mediaId}`}>
      <header className="eco-head">
        <h2 id={`rel-h-${mediaId}`}>Related &amp; franchise</h2>
        {hiddenCount > 0 && <button className="btn small ghost push-left" aria-pressed={showHidden} onClick={() => setShowHidden(!showHidden)}>{showHidden ? "Hide hidden" : `Show ${hiddenCount} hidden`}</button>}
      </header>
      {franchises.length > 0 && (
        <div className="chips fr-chips">
          {franchises.map((f) => (
            <span key={f.id} className="chip fr-chip">
              <a href={`/franchises/${f.id}`}>{f.name}</a>
              <span className="hint">{f.progress.map((p) => `${p.done}/${p.total} ${TYPE_LABEL[p.type as MediaType]?.toLowerCase() ?? p.type}`).join(" · ")}</span>
              <button className="btn small ghost" aria-label={`Remove from ${f.name}`} onClick={() => run("franchise.member", { id: f.id, mediaId, add: false }, { ok: `Removed from ${f.name}.`, undo: () => ({ action: "franchise.member", args: { id: f.id, mediaId, add: true } }) })}>✕</button>
            </span>
          ))}
        </div>
      )}
      {visible.length ? (
        <ul className="rel-list">
          {visible.map((r) => (
            <li key={r.id} className={r.hidden ? "is-hidden" : ""}>
              <span className="rel-kind">{labels[r.relation] ?? r.relation}</span>
              <a href={hrefs[r.other.id] ?? "#"}>{r.other.title}</a>
              <span className="hint">{[TYPE_LABEL[r.other.type as MediaType], r.other.year, r.source === "provider" && `from ${r.provider ?? "provider"}`].filter(Boolean).join(" · ")}</span>
              {r.hidden ? (
                <button className="btn small ghost push-left" onClick={() => run("relation.unhide", { id: r.id }, { ok: "Shown again." })}>Unhide</button>
              ) : (
                <button className="btn small ghost push-left" disabled={busy} aria-label={`${r.source === "provider" ? "Hide" : "Remove"} ${r.other.title}`} onClick={() => remove(r)}>{r.source === "provider" ? "Hide" : "Remove"}</button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint">No related titles yet.</p>
      )}
      <div className="rel-add">
        <select className="select" aria-label="Relation" value={rel} onChange={(e) => setRel(e.target.value)}>
          {Object.entries(labels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <label className="grow combo">
          <span className="visually-hidden">Find a title in your library</span>
          <input className="input" role="combobox" aria-expanded={hits.length > 0} aria-controls={`rel-hits-${mediaId}`} placeholder="Find a title in your library…" value={q} onChange={(e) => search(e.target.value)} />
          {hits.length > 0 && (
            <ul id={`rel-hits-${mediaId}`} role="listbox" className="combo-list">
              {hits.map((h) => (
                <li key={h.id} role="option" aria-selected={false}>
                  <button type="button" onClick={() => run("relation.add", { fromId: mediaId, toId: h.id, relation: rel }, { ok: `Linked ${h.title}.` }).then(() => { setQ(""); setHits([]); })}>
                    {h.title} <span className="hint">{TYPE_LABEL[h.type]}{h.year ? ` · ${h.year}` : ""}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </label>
      </div>
      {allFranchises.length > 0 && (
        <div className="toolbar">
          <select className="select" aria-label="Add to franchise" value={fr} onChange={(e) => setFr(e.target.value)}>
            <option value="">Add to a franchise…</option>
            {allFranchises.filter((f) => !franchises.some((x) => x.id === f.id)).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
          <button className="btn small" disabled={!fr || busy} onClick={() => run("franchise.member", { id: Number(fr), mediaId, add: true }, { ok: "Added to franchise." }).then(() => setFr(""))}>Add</button>
        </div>
      )}
    </section>
  );
}
