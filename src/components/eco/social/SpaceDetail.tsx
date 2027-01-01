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
import { TYPE_LABEL, type MediaType } from "@/lib/domain/types";
import { mediaHref } from "@/lib/domain/links";
import { MembersInput } from "./MembersInput";
import { TitlePicker } from "./TitlePicker";
import { SPACE_COLORS } from "./TogetherIndex";
import type { Space, SpaceItem } from "@/lib/repo/eco/spaces";

type Next = { kind: "episode" | "unit"; id: number; label: string } | null;
type List = SpaceItem["list"];
const LISTS: { key: List; label: string; empty: string }[] = [
  { key: "active", label: "In progress together", empty: "Nothing in progress. Move a planned title here when you start it." },
  { key: "watchlist", label: "Planned together", empty: "Add titles you want to get to together." },
  { key: "done", label: "Finished together", empty: "Finished titles land here." },
];
const VERB: Record<string, string> = { movie: "watch", tv: "watch", anime: "watch", game: "play", book: "read", manga: "read", comic: "read" };

/** One shared space: shared progress and personal progress side by side, never merged. */
export function SpaceDetail({ initial, next, people }: { initial: Space; next: Record<string, Next>; people: string[] }) {
  const [space, setSpace] = useState(initial);
  const [editing, setEditing] = useState(false);
  const { busy, run } = useAction();
  const toast = useToast();
  const router = useRouter();
  useEffect(() => setSpace(initial), [initial]);
  const refresh = () => router.refresh();

  const setList = async (i: SpaceItem | { mediaId: number; title: string }, list: List | null, prev?: List | null) => {
    const r = await run(() => eco<Space & { undoToken?: string | null }>("space.item", { id: space.id, mediaId: i.mediaId, list }));
    if (!r) return;
    setSpace(r);
    refresh();
    // Removal undoes exactly (same list and position); moving between lists undoes by moving back.
    const undo = r.undoToken
      ? { label: "Undo", run: async () => { try { await eco("undo", { token: r.undoToken }); refresh(); } catch (e) { toast.push("error", `Couldn't undo: ${(e as Error).message}`); } } }
      : prev === undefined ? undefined : { label: "Undo", run: async () => { setSpace(await eco<Space>("space.item", { id: space.id, mediaId: i.mediaId, list: prev })); refresh(); } };
    toast.push("ok", list == null ? `Removed ${i.title} from ${space.name}.` : `${i.title}: ${LISTS.find((l) => l.key === list)!.label.toLowerCase()}.`, undo);
  };
  const markNext = async (i: SpaceItem, n: NonNullable<Next>) => {
    if (n.kind === "episode") {
      const before = await run(() => eco("space.episodes", { id: space.id, episodeIds: [n.id], watched: true, alsoPersonal: true }));
      if (!before) return;
      refresh();
      toast.push("ok", `${i.title}: ${n.label} marked together (and on your own progress).`, { label: "Undo", run: async () => { await eco("space.episodesRestore", { id: space.id, before }); refresh(); } });
    } else {
      const r = await run(() => eco("space.units", { id: space.id, unitIds: [n.id], read: true }));
      if (r === undefined) return;
      refresh();
      toast.push("ok", `${i.title}: ${n.label} marked read together.`, { label: "Undo", run: async () => { await eco("space.units", { id: space.id, unitIds: [n.id], read: false }); refresh(); } });
    }
  };
  const rate = async (i: SpaceItem, v: number | null) => {
    const prev = i.sharedRating;
    setSpace((s) => ({ ...s, items: s.items.map((x) => (x.mediaId === i.mediaId ? { ...x, sharedRating: v } : x)) }));
    const r = await run(() => eco("space.rating", { id: space.id, mediaId: i.mediaId, rating: v }));
    if (r === undefined) return setSpace((s) => ({ ...s, items: s.items.map((x) => (x.mediaId === i.mediaId ? { ...x, sharedRating: prev } : x)) }));
    toast.push("ok", v == null ? "Shared rating cleared." : `Rated together: ${v}★ (your own rating is unchanged).`, { label: "Undo", run: async () => { await eco("space.rating", { id: space.id, mediaId: i.mediaId, rating: prev }); refresh(); } });
  };
  const importPast = async (i: SpaceItem) => {
    const p = await run(() => eco<{ episodeIds: number[]; explicitTogether: number; inherited: number }>("space.importPreview", { id: space.id, mediaId: i.mediaId }));
    if (!p) return;
    if (!p.episodeIds.length) return toast.push("info", `Nothing to import for ${i.title}: no past episodes are marked as watched together.`);
    const msg = `Import ${p.episodeIds.length} past episode${p.episodeIds.length === 1 ? "" : "s"} of ${i.title} as watched together?\n\n${p.explicitTogether} marked “together” on the episode, ${p.inherited} watched while the title was set to be watched with a member.\n\nOriginal watch dates are kept. Your personal progress does not change.`;
    if (!window.confirm(msg)) return;
    const r = await run(() => eco<{ episodeIds: number[] }>("space.import", { id: space.id, mediaId: i.mediaId }));
    if (!r) return;
    refresh();
    toast.push("ok", `Imported ${r.episodeIds.length} shared episode${r.episodeIds.length === 1 ? "" : "s"}.`, { label: "Undo", run: async () => { await eco("space.episodes", { id: space.id, episodeIds: r.episodeIds, watched: false }); refresh(); } });
  };
  const inSpace = new Set(space.items.map((i) => i.mediaId));
  return (
    <div className="stack loose space-page" style={{ "--space": space.color ?? "var(--accent)" } as React.CSSProperties}>
      <header className="page-head space-head">
        <div>
          <p className="eyebrow">
            <Link href="/together">Together</Link>
            {space.archived ? " · Archived" : ""}
          </p>
          <h1>{space.name}</h1>
          <p className="sub">{space.members.length ? `With ${space.members.map((m) => m.name).join(", ")}` : "No members yet"}{space.note ? ` · ${space.note}` : ""}</p>
        </div>
        <button className="btn" onClick={() => setEditing(true)}>Space settings</button>
      </header>

      <p className="hint space-explain">
        <b>Together</b> bars count only what you marked in this space. <b>You</b> bars are your own progress. Marking something together also marks it on your own progress; marking it on your own never marks it together.
      </p>

      <div className="panel">
        <TitlePicker label={`Add a title to ${space.name}`} exclude={inSpace} onPick={(t) => setList({ mediaId: t.id, title: t.title }, "watchlist", null)} />
      </div>

      {LISTS.map((l) => {
        const items = space.items.filter((i) => i.list === l.key);
        return (
          <section key={l.key} className="stack tight" aria-labelledby={`sl-${l.key}`}>
            <h2 id={`sl-${l.key}`} className="panel-title">
              {l.label} <span className="row-count">{items.length}</span>
            </h2>
            {items.length === 0 ? (
              <p className="hint">{l.empty}</p>
            ) : (
              <ul className="space-items">
                {items.map((i) => (
                  <SpaceItemRow key={i.mediaId} i={i} next={next[i.mediaId] ?? null} busy={busy} onList={(to) => setList(i, to, i.list)} onNext={(n) => markNext(i, n)} onRate={(v) => rate(i, v)} onImport={() => importPast(i)} />
                ))}
              </ul>
            )}
          </section>
        );
      })}

      <SpaceSettings open={editing} onClose={() => setEditing(false)} space={space} people={people} onSaved={(s) => { setSpace(s); refresh(); }} />
    </div>
  );
}

function Bar({ label, done, total }: { label: string; done: number; total: number }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="pair-bar">
      <span className="pair-label">{label}</span>
      <span className="pair-track" role="progressbar" aria-label={`${label}: ${done} of ${total}`} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
        <span style={{ width: `${pct}%` }} />
      </span>
      <span className="pair-num">
        {done}/{total}
      </span>
    </div>
  );
}

function SpaceItemRow({ i, next, busy, onList, onNext, onRate, onImport }: { i: SpaceItem; next: Next; busy: boolean; onList: (l: List | null) => void; onNext: (n: NonNullable<Next>) => void; onRate: (v: number | null) => void; onImport: () => void }) {
  const screen = i.type === "tv" || i.type === "anime";
  const single = i.shared.total === 1 && i.personal.total === 1;
  return (
    <li className="space-item">
      <Link href={mediaHref({ id: i.mediaId, type: i.type as MediaType, title: i.title })} className="space-item-poster">
        <Poster url={i.posterUrl} title={i.title} />
      </Link>
      <div className="space-item-body">
        <div className="space-item-title">
          <Link href={mediaHref({ id: i.mediaId, type: i.type as MediaType, title: i.title })}>
            <b>{i.title}</b>
          </Link>
          <small>{TYPE_LABEL[i.type as MediaType] ?? i.type}</small>
        </div>
        {single ? (
          <p className="pair-single">
            <span>Together: {i.shared.done ? "finished" : "not yet"}</span>
            <span>You: {i.personal.done ? "finished" : "not yet"}</span>
          </p>
        ) : (
          <div className="pair">
            <Bar label="Together" done={i.shared.done} total={i.shared.total} />
            <Bar label="You" done={i.personal.done} total={i.personal.total} />
          </div>
        )}
        <div className="space-item-rate">
          <span className="label">Rated together</span>
          <StarInput value={i.sharedRating} onChange={onRate} label={`Shared rating for ${i.title}`} />
          {i.myRating != null && <small className="hint">You: {i.myRating}★</small>}
        </div>
        <div className="toolbar">
          {next && i.list !== "done" && (
            <button className="btn small primary" disabled={busy} onClick={() => onNext(next)}>
              ✓ {VERB[i.type] === "read" ? "Read" : VERB[i.type] === "play" ? "Played" : "Watched"} together: {next.label}
            </button>
          )}
          <label className="visually-hidden" htmlFor={`mv-${i.mediaId}`}>Move {i.title}</label>
          <select id={`mv-${i.mediaId}`} className="select small" value={i.list} disabled={busy} onChange={(e) => onList(e.target.value as List)}>
            {LISTS.map((l) => (
              <option key={l.key} value={l.key}>
                {l.label}
              </option>
            ))}
          </select>
          {screen && (
            <button className="btn small ghost" disabled={busy} onClick={onImport} title="Bring in past episodes you marked as watched together">
              Import past “together” marks
            </button>
          )}
          <button className="btn small ghost" disabled={busy} onClick={() => onList(null)}>
            Remove
          </button>
        </div>
      </div>
    </li>
  );
}

function SpaceSettings({ open, onClose, space, people, onSaved }: { open: boolean; onClose: () => void; space: Space; people: string[]; onSaved: (s: Space) => void }) {
  const [name, setName] = useState(space.name);
  const [members, setMembers] = useState(space.members.map((m) => m.name));
  const [color, setColor] = useState(space.color ?? SPACE_COLORS[0]);
  const [note, setNote] = useState(space.note);
  const { busy, run } = useAction();
  const toast = useToast();
  const router = useRouter();
  useEffect(() => {
    if (!open) return;
    setName(space.name);
    setMembers(space.members.map((m) => m.name));
    setColor(space.color ?? SPACE_COLORS[0]);
    setNote(space.note);
  }, [open, space]);
  const save = async (patch: Record<string, unknown>, msg: string) => {
    const before = { name: space.name, members: space.members.map((m) => m.name), color: space.color, note: space.note, archived: space.archived };
    const r = await run(() => eco<Space>("space.update", { id: space.id, patch }));
    if (!r) return;
    onSaved(r);
    onClose();
    toast.push("ok", msg, { label: "Undo", run: async () => onSaved(await eco<Space>("space.update", { id: space.id, patch: before })) });
  };
  const remove = async () => {
    if (!window.confirm(`Delete “${space.name}”?\n\nThis removes only the shared records of this space (shared marks, shared ratings, its lists). Your own progress, ratings and history are not touched. You can undo this from the message that follows.`)) return;
    const r = await run(() => eco<{ undoToken: string | null }>("space.delete", { id: space.id }));
    if (r === undefined) return;
    toast.push("ok", `Deleted ${space.name}.`, r?.undoToken ? { label: "Undo", run: async () => { try { await eco("undo", { token: r.undoToken }); toast.push("info", "Undone."); router.push(`/together/${space.id}`); } catch (e) { toast.push("error", `Couldn't undo: ${(e as Error).message}`); } } } : undefined);
    router.push("/together");
  };
  return (
    <Sheet open={open} onClose={onClose} title="Space settings">
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          save({ name, members, color, note }, "Space saved.");
        }}
      >
        <h2 className="panel-title">Space settings</h2>
        <label className="field">
          <span>Name</span>
          <input className="input" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} required />
        </label>
        <MembersInput value={members} onChange={setMembers} people={people} />
        <fieldset className="color-pick">
          <legend className="label">Colour</legend>
          {SPACE_COLORS.map((c) => (
            <button key={c} type="button" className="swatch" style={{ background: c }} aria-pressed={color === c} aria-label={`Colour ${c}`} onClick={() => setColor(c)} />
          ))}
        </fieldset>
        <label className="field">
          <span>Note</span>
          <textarea className="textarea" value={note} maxLength={2000} rows={2} onChange={(e) => setNote(e.target.value)} />
        </label>
        <div className="toolbar">
          <button className="btn primary" disabled={busy || !name.trim()}>Save</button>
          <button type="button" className="btn" disabled={busy} onClick={() => save({ archived: !space.archived }, space.archived ? "Space restored." : "Space archived.")}>
            {space.archived ? "Unarchive" : "Archive"}
          </button>
          <button type="button" className="btn danger" disabled={busy} onClick={remove}>Delete space</button>
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Sheet>
  );
}
