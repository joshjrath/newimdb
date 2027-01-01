"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { eco } from "@/lib/client/eco";
import { useAction } from "@/components/useAction";
import { useToast } from "@/components/Toasts";
import { Poster } from "@/components/Poster";
import { StarInput } from "@/components/StarInput";
import { Sheet } from "@/components/ui/Sheet";
import { TYPE_LABEL, statusLabel, type MediaType, type WatchStatus } from "@/lib/domain/types";
import { mediaHref } from "@/lib/domain/links";
import type { Franchise, FranchiseMember, RelationView } from "@/lib/repo/eco/franchises";
import { RELATION_LABEL } from "./labels";
import { TitlePicker } from "./TitlePicker";
import { KIND_LABEL, kindProgress } from "./FranchisesIndex";

type Conn = RelationView & { fromTitle: string };
type Rel = RelationView["other"] & { via: string; relation: string };
const href = (m: { mediaId?: number; id?: number; type: string; title: string }) => mediaHref({ id: (m.mediaId ?? m.id)!, type: m.type as MediaType, title: m.title });

/** A franchise hub: every title across formats, in your order, with provider links kept apart from yours. */
export function FranchiseDetail({ initial, connections, related }: { initial: Franchise; connections: Conn[]; related: Rel[] }) {
  const [f, setF] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [kindFilter, setKindFilter] = useState<string>("all");
  const [drag, setDrag] = useState<number | null>(null);
  const { busy, run } = useAction();
  const toast = useToast();
  const router = useRouter();
  useEffect(() => setF(initial), [initial]);
  const refresh = () => router.refresh();

  const order = async (ids: number[], msg?: string) => {
    const prev = f.members.map((m) => m.mediaId);
    const byId = new Map(f.members.map((m) => [m.mediaId, m]));
    setF({ ...f, members: ids.map((id) => byId.get(id)!).filter(Boolean) });
    const r = await run(() => eco<Franchise>("franchise.order", { id: f.id, mediaIds: ids }));
    if (!r) return setF(f);
    setF(r);
    if (msg) toast.push("ok", msg, { label: "Undo", run: async () => setF(await eco<Franchise>("franchise.order", { id: f.id, mediaIds: prev })) });
  };
  const move = (from: number, to: number) => {
    if (to < 0 || to >= f.members.length || from === to) return;
    const ids = f.members.map((m) => m.mediaId);
    const [x] = ids.splice(from, 1);
    ids.splice(to, 0, x);
    order(ids, "Order saved.");
  };
  const add = async (mediaId: number, title: string) => {
    const r = await run(() => eco<Franchise>("franchise.member", { id: f.id, mediaId, add: true }));
    if (!r) return;
    setF(r);
    refresh();
    toast.push("ok", `Added ${title}.`, { label: "Undo", run: async () => { setF(await eco<Franchise>("franchise.member", { id: f.id, mediaId, add: false })); refresh(); } });
  };
  const remove = async (m: FranchiseMember) => {
    const r = await run(() => eco<Franchise & { undoToken?: string | null }>("franchise.member", { id: f.id, mediaId: m.mediaId, add: false }));
    if (!r) return;
    setF(r);
    refresh();
    // Undo puts it back exactly: same position, continuity, note and source.
    toast.push("ok", `Removed ${m.title} from ${f.name}. The title itself is untouched.`, r.undoToken ? { label: "Undo", run: async () => { try { await eco("undo", { token: r.undoToken }); setF(await eco<Franchise>("franchise.update", { id: f.id, patch: {} })); refresh(); } catch (e) { toast.push("error", `Couldn't undo: ${(e as Error).message}`); } } } : undefined);
  };
  const rate = async (v: number | null) => {
    const prev = f.rating;
    const r = await run(() => eco<Franchise>("franchise.update", { id: f.id, patch: { rating: v } }));
    if (!r) return;
    setF(r);
    toast.push("ok", v == null ? "Franchise rating cleared." : `Rated ${f.name} ${v}★. Titles keep their own ratings.`, { label: "Undo", run: async () => setF(await eco<Franchise>("franchise.update", { id: f.id, patch: { rating: prev } })) });
  };
  const dropConnection = async (c: Conn) => {
    const r = await run(() => eco("relation.remove", { id: c.id }));
    if (r === undefined) return;
    refresh();
    toast.push("ok", c.source === "provider" ? "Link hidden. A metadata refresh won't bring it back." : "Link removed.", {
      label: "Undo",
      run: async () => {
        if (c.source === "provider") await eco("relation.unhide", { id: c.id });
        else await eco("relation.add", { fromId: c.stored.fromId, toId: c.stored.toId, relation: c.stored.relation, note: c.note });
        refresh();
      },
    });
  };

  const kinds = [...new Set(f.members.map((m) => m.type))];
  const shown = kindFilter === "all" ? f.members : f.members.filter((m) => m.type === kindFilter);
  const canArrange = kindFilter === "all";
  const next = f.members.find((m) => m.status !== "completed" && m.status !== "dropped");
  return (
    <div className="stack loose">
      <header className="page-head">
        <div>
          <p className="eyebrow">
            <Link href="/franchises">Franchises</Link> · {KIND_LABEL[f.kind]}
          </p>
          <h1>{f.name}</h1>
          {f.description && <p className="sub">{f.description}</p>}
          {f.progress.length > 0 && <p className="sub">{kindProgress(f.progress)} finished</p>}
        </div>
        <div className="toolbar">
          <div className="fr-rate">
            <span className="label">Your rating for the whole {KIND_LABEL[f.kind].toLowerCase()}</span>
            <StarInput value={f.rating} onChange={rate} label={`Rating for ${f.name}`} />
          </div>
          <button className="btn" onClick={() => setEditing(true)}>Edit</button>
        </div>
      </header>

      {next && (
        <Link href={href(next)} className="panel fr-next">
          <span className="label">Next in your order</span>
          <b>{next.title}</b>
          <small>
            {TYPE_LABEL[next.type as MediaType]}
            {next.year ? ` · ${next.year}` : ""}
            {next.status ? ` · ${statusLabel(next.type as MediaType, next.status as WatchStatus)}` : ""}
          </small>
        </Link>
      )}

      <div className="panel">
        <TitlePicker label={`Add a title to ${f.name}`} exclude={new Set(f.members.map((m) => m.mediaId))} onPick={(t) => add(t.id, t.title)} />
      </div>

      {kinds.length > 1 && (
        <div className="chip-row" role="group" aria-label="Show">
          <button className="chip" aria-pressed={kindFilter === "all"} onClick={() => setKindFilter("all")}>All</button>
          {kinds.map((k) => (
            <button key={k} className="chip" aria-pressed={kindFilter === k} onClick={() => setKindFilter(k)}>
              {TYPE_LABEL[k as MediaType] ?? k}
            </button>
          ))}
        </div>
      )}

      {f.members.length === 0 ? (
        <p className="hint">No titles yet. Add them above, in any format.</p>
      ) : (
        <section aria-labelledby="fr-order">
          <h2 id="fr-order" className="panel-title">
            {f.members.some((m) => m.orderSource === "user") ? "Your order" : "By release year"}
            {canArrange && <span className="hint"> · drag, or use the arrows, to set your own order</span>}
          </h2>
          <ol className="fr-members">
            {shown.map((m) => {
              const idx = f.members.indexOf(m);
              return (
                <li
                  key={m.mediaId}
                  className={`fr-member${drag === idx ? " dragging" : ""}`}
                  draggable={canArrange}
                  onDragStart={(e) => {
                    setDrag(idx);
                    e.dataTransfer.effectAllowed = "move";
                  }}
                  onDragOver={(e) => canArrange && e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (drag != null) move(drag, idx);
                    setDrag(null);
                  }}
                  onDragEnd={() => setDrag(null)}
                >
                  <span className="fr-pos" aria-hidden="true">{idx + 1}</span>
                  <Link href={href(m)} className="fr-poster" draggable={false}>
                    <Poster url={m.posterUrl} title={m.title} />
                  </Link>
                  <span className="fr-text">
                    <Link href={href(m)} draggable={false}>
                      <b>{m.title}</b>
                    </Link>
                    <small>
                      {TYPE_LABEL[m.type as MediaType] ?? m.type}
                      {m.year ? ` · ${m.year}` : ""}
                      {m.continuity ? ` · ${m.continuity}` : ""}
                      {m.source === "provider" ? " · suggested by a provider" : ""}
                    </small>
                    <small className={`fr-status s-${m.status ?? "none"}`}>
                      {m.status ? statusLabel(m.type as MediaType, m.status as WatchStatus) : "Not started"}
                      {m.rating != null ? ` · ${m.rating}★` : ""}
                    </small>
                  </span>
                  <span className="fr-actions">
                    {canArrange && (
                      <>
                        <button className="btn small" onClick={() => move(idx, idx - 1)} disabled={busy || idx === 0} aria-label={`Move ${m.title} earlier`}>↑</button>
                        <button className="btn small" onClick={() => move(idx, idx + 1)} disabled={busy || idx === f.members.length - 1} aria-label={`Move ${m.title} later`}>↓</button>
                      </>
                    )}
                    <button className="btn small ghost" onClick={() => remove(m)} disabled={busy} aria-label={`Remove ${m.title} from ${f.name}`}>✕</button>
                  </span>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {connections.length > 0 && (
        <section className="panel stack tight" aria-labelledby="fr-links">
          <h2 id="fr-links" className="panel-title">How they connect</h2>
          <p className="hint">Links you added are yours; links from a metadata provider are marked and can be hidden (they stay hidden after a refresh).</p>
          <ul className="fr-links">
            {connections.map((c) => (
              <li key={c.id} className={c.hidden ? "is-hidden" : ""}>
                <span>
                  <b>{c.direction === "out" ? c.other.title : c.fromTitle}</b> is a <em>{RELATION_LABEL[c.stored.relation].toLowerCase()}</em> of <b>{c.direction === "out" ? c.fromTitle : c.other.title}</b>
                </span>
                <span className={`tag src-${c.source}`}>{c.source === "user" ? "Yours" : `From ${c.provider ?? "provider"}`}</span>
                {c.hidden ? (
                  <button className="btn small ghost" disabled={busy} onClick={async () => { await run(() => eco("relation.unhide", { id: c.id })); refresh(); }}>Show again</button>
                ) : (
                  <button className="btn small ghost" disabled={busy} onClick={() => dropConnection(c)}>{c.source === "user" ? "Remove" : "Hide"}</button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {related.length > 0 && (
        <section className="stack tight" aria-labelledby="fr-rel">
          <h2 id="fr-rel" className="panel-title">Related titles in your library, not in {f.name}</h2>
          <div className="rail-scroll">
            {related.map((r) => (
              <div key={r.id} className="tile fr-suggest">
                <Link href={href({ ...r, id: r.id })}>
                  <Poster url={r.posterUrl} title={r.title} />
                </Link>
                <span className="tile-text">
                  <b>{r.title}</b>
                  <small>
                    {TYPE_LABEL[r.type as MediaType] ?? r.type} · {RELATION_LABEL[r.relation]?.toLowerCase() ?? r.relation} of {r.via}
                  </small>
                  <button className="btn small" disabled={busy} onClick={() => add(r.id, r.title)}>Add</button>
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      <EditSheet open={editing} onClose={() => setEditing(false)} f={f} onSaved={setF} />
    </div>
  );
}

function EditSheet({ open, onClose, f, onSaved }: { open: boolean; onClose: () => void; f: Franchise; onSaved: (f: Franchise) => void }) {
  const [name, setName] = useState(f.name);
  const [kind, setKind] = useState(f.kind);
  const [description, setDescription] = useState(f.description);
  const { busy, run } = useAction();
  const toast = useToast();
  const router = useRouter();
  useEffect(() => {
    if (open) {
      setName(f.name);
      setKind(f.kind);
      setDescription(f.description);
    }
  }, [open, f]);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const before = { name: f.name, kind: f.kind, description: f.description };
    const r = await run(() => eco<Franchise>("franchise.update", { id: f.id, patch: { name, kind, description } }));
    if (!r) return;
    onSaved(r);
    onClose();
    toast.push("ok", "Saved.", { label: "Undo", run: async () => onSaved(await eco<Franchise>("franchise.update", { id: f.id, patch: before })) });
  };
  const remove = async () => {
    if (!window.confirm(`Delete “${f.name}”?\n\nOnly the grouping is deleted. Every title, its progress and its ratings stay in your library. You can undo this from the message that follows.`)) return;
    const r = await run(() => eco<{ undoToken: string | null }>("franchise.delete", { id: f.id }));
    if (r === undefined) return;
    toast.push("ok", `Deleted ${f.name}.`, r?.undoToken ? { label: "Undo", run: async () => { try { await eco("undo", { token: r.undoToken }); toast.push("info", "Undone."); router.push(`/franchises/${f.id}`); } catch (e) { toast.push("error", `Couldn't undo: ${(e as Error).message}`); } } } : undefined);
    router.push("/franchises");
  };
  return (
    <Sheet open={open} onClose={onClose} title="Edit franchise">
      <form className="stack" onSubmit={save}>
        <h2 className="panel-title">Edit</h2>
        <label className="field">
          <span>Name</span>
          <input className="input" value={name} maxLength={200} required onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span>Kind</span>
          <select className="select" value={kind} onChange={(e) => setKind(e.target.value as Franchise["kind"])}>
            {Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
        <label className="field">
          <span>Description</span>
          <textarea className="textarea" rows={3} maxLength={4000} value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <div className="toolbar">
          <button className="btn primary" disabled={busy || !name.trim()}>Save</button>
          <button type="button" className="btn danger" disabled={busy} onClick={remove}>Delete</button>
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Sheet>
  );
}
