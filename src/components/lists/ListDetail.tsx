"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { SortPicker } from "../SortPicker";
import { SharePanel } from "./SharePanel";
import { api } from "@/lib/client/api";
import { useAction } from "../useAction";
import { Poster } from "../Poster";
import { ListProgress } from "./ListProgress";
import { plural } from "@/lib/domain/text";
import { mediaHref } from "@/lib/domain/links";
import { formatDate } from "@/lib/format";
import { TYPE_LABEL, type MediaType } from "@/lib/domain/types";
import { LIST_SORTS, type ListItemView, type ListSort, type ListSummary } from "@/lib/domain/lists";
import { eco } from "@/lib/client/eco";
import { useToast } from "../Toasts";
import { SmartRulesEditor, describeRules, type Rules } from "./SmartRules";

/** Progress words per kind: episodes for shows, finished or not for everything else. */
function progressLabel(i: ListItemView) {
  if (i.type === "tv" || i.type === "anime") return i.total ? `${i.watched}/${i.total} episodes` : i.done ? "Finished" : "No episodes listed";
  if (i.type === "movie") return i.done ? "Watched" : "Not watched";
  const word = i.type === "game" ? "Played" : "Read";
  return i.done ? `${word}` : i.status === "watching" ? "In progress" : `Not ${word.toLowerCase()} yet`;
}

type List = ListSummary & { items: ListItemView[] };
type Hit = { id: number; title: string; year: number | null; type: MediaType; posterUrl: string | null };
type Ext = { provider: string; providerId: string; type: MediaType; title: string; year: number | null; posterUrl: string | null; note: string | null };

/** One list: reorder (drag or arrows), sort, add from your library, and see progress. */
export function ListDetail({ initial }: { initial: List }) {
  const [list, setList] = useState(initial);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [ext, setExt] = useState<Ext[]>([]);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description);
  const [dragging, setDragging] = useState<number | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [rules, setRules] = useState<Rules>((initial.rules as Rules) ?? {});
  const smart = initial.kind === "smart";
  const toast = useToast();
  const { busy, run } = useAction();
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onList = new Set(list.items.map((i) => i.mediaId));
  // Reverse and "Unwatched" are yours to flip per list (remembered on this device).
  const prefKey = `list-view-${initial.id}`;
  const [reversed, setReversed] = useState(false);
  const [onlyLeft, setOnlyLeft] = useState(false);
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem(prefKey) ?? "null");
      if (v) {
        setReversed(Boolean(v.reversed));
        setOnlyLeft(Boolean(v.onlyLeft));
      }
    } catch {}
  }, [prefKey]);
  const savePrefs = (next: { reversed: boolean; onlyLeft: boolean }) => {
    setReversed(next.reversed);
    setOnlyLeft(next.onlyLeft);
    try {
      localStorage.setItem(prefKey, JSON.stringify(next));
    } catch {}
  };
  const ordered = reversed ? [...list.items].reverse() : list.items;
  const shown = onlyLeft ? ordered.filter((i) => i.done < 1) : ordered;
  const left = list.items.filter((i) => i.done < 1).length;
  // Drag and arrows only make sense on your own order, shown in full and not reversed.
  const canReorder = !smart && list.sort === "manual" && !reversed && !onlyLeft;

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    if (q.trim().length < 2) {
      setExt([]);
      return setHits([]);
    }
    timer.current = setTimeout(async () => {
      const term = q.trim();
      try {
        const r = await api<{ items: Hit[] }>(`/api/media?q=${encodeURIComponent(term)}&pageSize=12&sort=title`);
        setHits(r.items);
      } catch {}
      // Anything else, from TMDB / TVmaze / AniList: movies, shows and anime.
      if (term.length >= 3) {
        const found = await Promise.all(
          (["movie", "tv", "anime"] as MediaType[]).map((t) =>
            api<{ results: Ext[] }>(`/api/metadata/search?type=${t}&q=${encodeURIComponent(term)}`)
              .then((x) => x.results.slice(0, 5).map((r) => ({ ...r, type: t })))
              .catch(() => [] as Ext[]),
          ),
        );
        setExt(found.flat());
      }
    }, 300);
  }, [q]);

  const add = async (h: Hit) => {
    const r = await run(() => api<{ list: List }>(`/api/lists/${list.id}/items`, { body: { mediaIds: [h.id] } }), { ok: `Added ${h.title}.` });
    if (r) setList(r.list);
  };
  const addExternal = async (x: Ext) => {
    const r = await run(() => api<{ list: List; created: boolean }>(`/api/lists/${list.id}/add`, { body: { type: x.type, provider: x.provider, providerId: x.providerId, title: x.title, year: x.year } }), {
      ok: (res) => (res.created ? `Added ${x.title} (also in your library as Plan to watch).` : `Added ${x.title}.`),
    });
    if (r) setList(r.list);
  };
  const remove = async (i: ListItemView) => {
    const r = await run(() => api<{ list: List }>(`/api/lists/${list.id}/items`, { method: "DELETE", body: { mediaIds: [i.mediaId] } }), { ok: `Removed ${i.title}.`, onUndone: () => router.refresh() });
    if (r) setList(r.list);
  };
  const setSort = async (sort: ListSort) => {
    const r = await run(() => api<{ list: List }>(`/api/lists/${list.id}`, { method: "PATCH", body: { sort } }));
    if (r) setList(r.list);
  };
  const saveOrder = async (ids: number[]) => {
    const byId = new Map(list.items.map((i) => [i.mediaId, i]));
    setList({ ...list, sort: "manual", items: ids.map((id, n) => ({ ...byId.get(id)!, position: n + 1 })) });
    const r = await run(() => api<{ list: List }>(`/api/lists/${list.id}/order`, { method: "PUT", body: { mediaIds: ids } }));
    if (r) setList(r.list);
  };
  const move = (idx: number, by: number) => {
    const ids = list.items.map((i) => i.mediaId);
    const [x] = ids.splice(idx, 1);
    ids.splice(Math.max(0, Math.min(ids.length, idx + by)), 0, x);
    saveOrder(ids);
  };
  const saveInfo = async () => {
    const r = await run(() => api<{ list: List }>(`/api/lists/${list.id}`, { method: "PATCH", body: { name, description } }), { ok: "Saved." });
    if (r) {
      setList(r.list);
      setEditing(false);
    }
  };
  const reload = async () => {
    const r = await api<{ list: List }>(`/api/lists/${list.id}`).catch(() => null);
    if (r) setList(r.list);
    router.refresh();
  };
  const saveRules = async () => {
    const prev = (list.rules as Rules) ?? {};
    const r = await run(() => eco("collection.meta", { id: list.id, patch: { rules } }));
    if (r === undefined) return;
    setRulesOpen(false);
    await reload();
    toast.push("ok", "Rules saved. The collection has updated.", { label: "Undo", run: async () => { await eco("collection.meta", { id: list.id, patch: { rules: prev } }); setRules(prev); await reload(); } });
  };
  const toggleFavorite = async () => {
    const was = Boolean(list.favorite);
    const r = await run(() => eco("collection.meta", { id: list.id, patch: { favorite: !was } }));
    if (r === undefined) return;
    setList({ ...list, favorite: !was });
    toast.push("ok", was ? "Removed from favourite collections." : "Marked as a favourite collection.", { label: "Undo", run: async () => { await eco("collection.meta", { id: list.id, patch: { favorite: was } }); setList((l) => ({ ...l, favorite: was })); } });
  };
  const del = async () => {
    if (!window.confirm(`Delete the list "${list.name}"? The titles stay in your library. You can undo this from the message that follows.`)) return;
    const r = await run(() => api(`/api/lists/${list.id}`, { method: "DELETE" }), { ok: `Deleted ${list.name}.`, onUndone: () => router.push(`/lists/${list.id}`) });
    if (r) router.push("/lists");
  };

  return (
    <div className="stack">
      <section className="panel list-head">
        {editing ? (
          <div className="stack tight">
            <input className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} aria-label="List name" />
            <textarea className="textarea" value={description} maxLength={2000} placeholder="What's this list for?" onChange={(e) => setDescription(e.target.value)} aria-label="Description" />
            <div className="toolbar">
              <button className="btn small primary" disabled={busy || !name.trim()} onClick={saveInfo}>Save</button>
              <button className="btn small ghost" onClick={() => setEditing(false)}>Cancel</button>
            </div>
          </div>
        ) : (
          <>
            <div className="toolbar">
              <h1 className="grow">
                {list.name}
                {smart && <span className="tag smart-tag">✦ Smart</span>}
              </h1>
              <button className={`btn small ghost fav-btn${list.favorite ? " on" : ""}`} aria-pressed={Boolean(list.favorite)} onClick={toggleFavorite} disabled={busy} aria-label={list.favorite ? "Unfavourite collection" : "Favourite collection"}>
                {list.favorite ? "♥" : "♡"}
              </button>
              <SharePanel listId={list.id} />
              <button className="btn small ghost" onClick={() => setEditing(true)}>Edit</button>
              <button className="btn small ghost" onClick={del}>Delete</button>
            </div>
            {list.description && <p className="muted">{list.description}</p>}
            {smart && (
              <p className="hint smart-summary">
                Rules: {describeRules(list.rules as Rules)}{" "}
                <button className="btn small ghost" onClick={() => setRulesOpen((o) => !o)} aria-expanded={rulesOpen}>
                  {rulesOpen ? "Close" : "Edit rules"}
                </button>
              </p>
            )}
          </>
        )}
        {smart && rulesOpen && (
          <div className="stack tight">
            <SmartRulesEditor value={rules} onChange={setRules} />
            <div className="toolbar">
              <button className="btn small primary" disabled={busy} onClick={saveRules}>Save rules</button>
              <button className="btn small ghost" onClick={() => { setRules((list.rules as Rules) ?? {}); setRulesOpen(false); }}>Cancel</button>
            </div>
          </div>
        )}
        <ListProgress percent={list.percent} label={`${list.finished} of ${plural(list.count, "title", "titles")} finished · ${list.percent}%`} />
      </section>

      <div className="toolbar">
        {smart ? (
          <p className="hint grow">Titles come from the rules above, so they can&apos;t be added or removed by hand.</p>
        ) : (
        <label className="search-add grow">
          <span className="visually-hidden">Add a title from your library</span>
          <input className="input" type="search" value={q} placeholder="Add a title from your library, or a movie, show or anime…" onChange={(e) => setQ(e.target.value)} />
          {(hits.length > 0 || ext.length > 0) && (
            <ul className="search-hits">
              {hits.length > 0 && <li className="search-hits-h">In your library</li>}
              {hits.map((h) => (
                <li key={h.id}>
                  <button type="button" disabled={busy || onList.has(h.id)} onClick={() => add(h)}>
                    <Poster url={h.posterUrl} title={h.title} />
                    <span>{h.title}<small>{TYPE_LABEL[h.type]}{h.year ? ` · ${h.year}` : ""}</small></span>
                    <b>{onList.has(h.id) ? "On list" : "+ Add"}</b>
                  </button>
                </li>
              ))}
              {ext.filter((x) => !hits.some((h) => h.type === x.type && h.title.toLowerCase() === x.title.toLowerCase() && (h.year ?? 0) === (x.year ?? 0))).length > 0 && (
                <li className="search-hits-h">Not in your library yet</li>
              )}
              {ext
                .filter((x) => !hits.some((h) => h.type === x.type && h.title.toLowerCase() === x.title.toLowerCase() && (h.year ?? 0) === (x.year ?? 0)))
                .map((x) => (
                  <li key={`${x.provider}:${x.providerId}:${x.type}`}>
                    <button type="button" disabled={busy} onClick={() => addExternal(x)}>
                      <Poster url={x.posterUrl} title={x.title} />
                      <span>{x.title}<small>{TYPE_LABEL[x.type]}{x.year ? ` · ${x.year}` : ""}{x.note ? ` · ${x.note}` : ""}</small></span>
                      <b>+ Add</b>
                    </button>
                  </li>
                ))}
            </ul>
          )}
        </label>
        )}
        <label>
          <span className="visually-hidden">Sort</span>
          <SortPicker
            options={LIST_SORTS}
            value={list.sort}
            reversed={reversed}
            onChange={(key, r) => {
              savePrefs({ reversed: r, onlyLeft });
              if (key !== list.sort) setSort(key);
            }}
          />
        </label>
      </div>
      <div className="chips" role="group" aria-label="Show">
        <button type="button" className="chip" aria-pressed={!onlyLeft} onClick={() => savePrefs({ reversed, onlyLeft: false })}>All · {list.items.length}</button>
        <button type="button" className="chip" aria-pressed={onlyLeft} onClick={() => savePrefs({ reversed, onlyLeft: true })}>Not finished · {left}</button>
      </div>
      {canReorder && list.items.length > 1 && <p className="hint">Drag titles (or use the arrows) to put them in your order, e.g. story order for the MCU.</p>}
      {onlyLeft && left === 0 && list.items.length > 0 && <p className="notice">You&apos;ve finished everything on this list. 🎉</p>}

      <ol className="list-items">
        {shown.map((i, idx) => (
          <li
            key={i.mediaId}
            draggable={canReorder}
            onDragStart={() => setDragging(idx)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={() => {
              if (dragging == null || dragging === idx) return;
              const ids = list.items.map((x) => x.mediaId);
              const [x] = ids.splice(dragging, 1);
              ids.splice(idx, 0, x);
              setDragging(null);
              saveOrder(ids);
            }}
            className={`${dragging === idx ? "dragging" : ""}${i.done >= 1 ? " finished" : ""}`}
          >
            <span className="list-n">{idx + 1}</span>
            <Link href={mediaHref({ id: i.mediaId, type: i.type, title: i.title })} className="list-item-poster"><Poster url={i.posterUrl} title={i.title} /></Link>
            <div className="list-item-body">
              <Link href={mediaHref({ id: i.mediaId, type: i.type, title: i.title })} className="list-item-title">{i.title}</Link>
              <span className="hint">
                <span className={`type-dot t-${i.type}`} /> {TYPE_LABEL[i.type]}{i.releaseDate ? ` · ${formatDate(i.releaseDate)}` : i.year ? ` · ${i.year}` : ""}{i.rating != null ? ` · ★ ${i.rating}` : ""}
              </span>
              <ListProgress thin percent={i.done * 100} label={progressLabel(i)} />
            </div>
            <div className="list-item-actions">
              {canReorder && (
                <>
                  <button className="btn small ghost" disabled={busy || idx === 0} onClick={() => move(idx, -1)} aria-label={`Move ${i.title} up`}>↑</button>
                  <button className="btn small ghost" disabled={busy || idx === list.items.length - 1} onClick={() => move(idx, 1)} aria-label={`Move ${i.title} down`}>↓</button>
                </>
              )}
              {!smart && <button className="btn small ghost" disabled={busy} onClick={() => remove(i)} aria-label={`Remove ${i.title}`}>✕</button>}
            </div>
          </li>
        ))}
      </ol>
      {list.items.length === 0 && smart && <p className="hint">Nothing matches these rules yet.</p>}
      {list.items.length === 0 && !smart && <p className="hint">Empty for now. Search above, or pick titles on a library page and choose &quot;Add to list&quot;.</p>}
    </div>
  );
}
