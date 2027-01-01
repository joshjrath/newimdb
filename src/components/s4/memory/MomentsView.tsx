"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { eco } from "@/lib/client/eco";
import { posterSrc } from "@/lib/posterSrc";
import { useToast } from "@/components/Toasts";
import type { MomentView } from "@/lib/s4/memory/moments";
import { MomentComposer } from "./MomentComposer";

type Lists = { id: number; name: string; count: number }[];
export interface MomentsData { items: MomentView[]; total: number; withheld: number; tags: string[] }
const KINDS = ["moment", "fight", "emotional", "introduction", "twist", "finale", "quote", "mission", "boss", "milestone", "ending", "other"];
const fmtTs = (s: number) => `${Math.floor(s / 3600) ? Math.floor(s / 3600) + ":" : ""}${String(Math.floor((s % 3600) / 60)).padStart(Math.floor(s / 3600) ? 2 : 1, "0")}:${String(s % 60).padStart(2, "0")}`;

export function MomentCard({ m, lists, onChange, onDelete }: { m: MomentView; lists?: Lists; onChange?: (m: MomentView) => void; onDelete?: (id: number) => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const fav = async () => {
    try { onChange?.(await eco<MomentView>("moment.update", { id: m.id, favorite: !m.favorite })); } catch (e) { toast.push("error", (e as Error).message); }
  };
  const del = async () => {
    try {
      const r = await eco<{ undoToken: string | null }>("moment.delete", { id: m.id });
      onDelete?.(m.id);
      toast.push("ok", "Moment deleted", r.undoToken ? { label: "Undo", run: () => eco("undo", { token: r.undoToken }).then(() => location.reload(), (e) => toast.push("error", (e as Error).message)) } : undefined);
    } catch (e) { toast.push("error", (e as Error).message); }
  };
  const addTo = async (listId: number) => {
    try { await eco("moment.collection.add", { listId, momentId: m.id }); toast.push("ok", "Added to collection"); } catch (e) { toast.push("error", (e as Error).message); }
  };
  if (m.withheld) return <li className="mo-card withheld"><span className="mo-kind">Hidden</span><p>A moment from <Link href={m.mediaHref}>{m.mediaTitle}</Link> — after where you are. Hidden by the Spoiler Shield.</p></li>;
  const poster = posterSrc(m.poster);
  return (
    <li className={`mo-card${m.favorite ? " fav" : ""}`} id={`moment-${m.id}`}>
      {poster ? <img className="mo-art" src={poster} alt="" loading="lazy" /> : <span className="mo-art mo-art-empty" aria-hidden />}
      <div className="mo-main">
        <div className="mo-top">
          <span className="mo-kind">{m.kind}</span>
          {m.spoiler !== "auto" && m.spoiler !== "none" && <span className="mo-kind warn">{m.spoiler} spoiler</span>}
          {m.rating != null && <span className="mo-rating" aria-label={`Your rating ${m.rating} of 5`}>★ {m.rating}</span>}
        </div>
        <h3>{m.title}</h3>
        <p className="mo-where"><Link href={m.mediaHref}>{m.mediaTitle}</Link>{m.position ? ` · ${m.position}` : ""}{m.positionLabel ? ` · ${m.positionLabel}` : ""}{m.timestampSec != null ? ` · ${fmtTs(m.timestampSec)}` : ""}</p>
        {m.quote && <blockquote>“{m.quote}”</blockquote>}
        {open && (
          <div className="mo-detail">
            {m.description && <p>{m.description}</p>}
            {m.characters.length > 0 && <p className="sub">With {m.characters.map((c) => c.name).join(", ")}</p>}
            {m.tags.length > 0 && <p className="mo-tags">{m.tags.map((t) => <span key={t} className="chip">#{t}</span>)}</p>}
            {m.linkUrl && <p><a href={m.linkUrl} rel="noopener noreferrer nofollow" target="_blank">Your link ↗</a></p>}
            {m.note && <p className="sub">{m.note}</p>}
            <div className="mo-actions">
              {lists && lists.length > 0 && (
                <select aria-label="Add to collection" defaultValue="" onChange={(e) => e.target.value && (addTo(Number(e.target.value)), (e.target.value = ""))}>
                  <option value="">Add to collection…</option>
                  {lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
              )}
              <Link className="btn small" href={`/compare?s=moment:${m.id}`}>Compare</Link>
              <button className="btn small danger" onClick={del}>Delete</button>
            </div>
          </div>
        )}
      </div>
      <div className="mo-side">
        <button className="btn small ghost" aria-pressed={m.favorite} aria-label={m.favorite ? "Remove from favourites" : "Add to favourites"} onClick={fav}>{m.favorite ? "♥" : "♡"}</button>
        <button className="btn small ghost" aria-expanded={open} onClick={() => setOpen((x) => !x)}>{open ? "Less" : "More"}</button>
      </div>
    </li>
  );
}

export function MomentsView({ initial, lists: initialLists, focus }: { initial: MomentsData; lists: Lists; focus?: { listId?: number; momentId?: number; mediaId?: number } }) {
  const toast = useToast();
  const [d, setD] = useState(initial);
  const [lists, setLists] = useState(initialLists);
  const [f, setF] = useState<{ kind?: string; tag?: string; favorite?: boolean; listId?: number; mediaId?: number; q?: string; sort: string }>({ sort: "recent", listId: focus?.listId, mediaId: focus?.mediaId });
  const [logging, setLogging] = useState(false);
  const [newList, setNewList] = useState("");

  const load = useCallback(async (offset = 0) => {
    try {
      const r = await eco<MomentsData>("moment.list", { ...Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined && v !== "" && v !== false)), offset, limit: 30 });
      setD((x) => (offset ? { ...r, items: [...x.items, ...r.items] } : r));
    } catch (e) { toast.push("error", (e as Error).message); }
  }, [f, toast]);
  useEffect(() => { const t = setTimeout(() => load(0), f.q ? 200 : 0); return () => clearTimeout(t); }, [load, f.q]);
  useEffect(() => { if (focus?.momentId) document.getElementById(`moment-${focus.momentId}`)?.scrollIntoView({ block: "center" }); }, [focus?.momentId]);

  const makeList = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newList.trim()) return;
    try {
      await eco("moment.collection.create", { name: newList.trim() });
      setNewList("");
      setLists(await eco<Lists>("moment.collections", {}));
    } catch (err) { toast.push("error", (err as Error).message); }
  };

  return (
    <div className="mo-page">
      <div className="mo-toolbar">
        <button className="btn primary" aria-expanded={logging} onClick={() => setLogging((x) => !x)}>{logging ? "Close" : "+ Log a moment"}</button>
        <input type="search" aria-label="Search moments" placeholder="Search moments, quotes, titles" value={f.q ?? ""} onChange={(e) => setF((x) => ({ ...x, q: e.target.value }))} />
        <select aria-label="Sort" value={f.sort} onChange={(e) => setF((x) => ({ ...x, sort: e.target.value }))}>
          <option value="recent">Newest</option>
          <option value="rating">Your rating</option>
          <option value="position">Story order</option>
          <option value="title">A–Z</option>
        </select>
        <button className="chip" aria-pressed={!!f.favorite} onClick={() => setF((x) => ({ ...x, favorite: !x.favorite }))}>♥ Favourites</button>
      </div>
      {logging && <section className="panel"><MomentComposer onSaved={(m) => setD((x) => ({ ...x, items: [m, ...x.items], total: x.total + 1 }))} /></section>}
      {f.mediaId && <p className="mo-kinds"><button className="chip" aria-pressed onClick={() => setF((x) => ({ ...x, mediaId: undefined }))}>One title only ×</button></p>}
      <div className="mo-kinds" role="group" aria-label="Filter by kind">
        <button className="chip" aria-pressed={!f.kind} onClick={() => setF((x) => ({ ...x, kind: undefined }))}>All</button>
        {KINDS.map((k) => <button key={k} className="chip" aria-pressed={f.kind === k} onClick={() => setF((x) => ({ ...x, kind: x.kind === k ? undefined : k }))}>{k}</button>)}
      </div>
      {d.tags.length > 0 && (
        <div className="mo-kinds" role="group" aria-label="Filter by tag">
          {d.tags.slice(0, 30).map((t) => <button key={t} className="chip" aria-pressed={f.tag === t} onClick={() => setF((x) => ({ ...x, tag: x.tag === t ? undefined : t }))}>#{t}</button>)}
        </div>
      )}
      <div className="mo-layout">
        <aside className="mo-lists panel" aria-label="Moment collections">
          <h2>Collections</h2>
          <ul>
            <li><button className="chip" aria-pressed={!f.listId} onClick={() => setF((x) => ({ ...x, listId: undefined }))}>All moments</button></li>
            {lists.map((l) => <li key={l.id}><button className="chip" aria-pressed={f.listId === l.id} onClick={() => setF((x) => ({ ...x, listId: l.id }))}>{l.name} <small>{l.count}</small></button></li>)}
          </ul>
          <form onSubmit={makeList} className="mo-newlist">
            <input aria-label="New collection name" placeholder="New collection" value={newList} onChange={(e) => setNewList(e.target.value)} maxLength={120} />
            <button className="btn small">Add</button>
          </form>
        </aside>
        <section aria-live="polite">
          <p className="sub">{d.total} {d.total === 1 ? "moment" : "moments"}{d.withheld ? ` · ${d.withheld} hidden by the Spoiler Shield` : ""}</p>
          {d.items.length === 0 ? (
            <div className="panel empty-state">
              <h2>No moments yet</h2>
              <p>Log the scenes, fights, quotes, bosses and endings you want to remember. A name is enough — everything else is optional.</p>
            </div>
          ) : (
            <ul className="mo-list">
              {d.items.map((m) => (
                <MomentCard key={m.id} m={m} lists={lists} onChange={(n) => setD((x) => ({ ...x, items: x.items.map((y) => (y.id === n.id ? n : y)) }))} onDelete={(id) => setD((x) => ({ ...x, items: x.items.filter((y) => y.id !== id), total: x.total - 1 }))} />
              ))}
            </ul>
          )}
          {d.items.length < d.total && <button className="btn" onClick={() => load(d.items.length)}>Show more</button>}
        </section>
      </div>
    </div>
  );
}
