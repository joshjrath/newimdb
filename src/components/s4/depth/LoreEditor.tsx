"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { useAction } from "@/components/useAction";
import { useToast } from "@/components/Toasts";
import { TitlePicker } from "@/components/eco/social/TitlePicker";
import type { LoreKind, LoreView } from "@/lib/s4/depth/lore";
import { CharacterPicker, SubjectChip } from "./ui";

const KINDS: [LoreKind, string][] = [["faction", "Faction"], ["organization", "Organization"], ["team", "Team"], ["location", "Location"], ["power", "Power"], ["item", "Item"], ["event", "Event"], ["other", "Other"]];

/** New faction / place / power… with an optional reveal point so it stays spoiler-safe. */
export function AddLore({ franchises }: { franchises: { id: number; name: string }[] }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<LoreKind>("faction");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [franchiseId, setFranchiseId] = useState<number | null>(null);
  const [reveal, setReveal] = useState<{ id: number; title: string } | null>(null);
  const { busy, run } = useAction();
  const router = useRouter();
  if (!open) return <button className="btn small" type="button" onClick={() => setOpen(true)}>Add faction, place…</button>;
  return (
    <form
      className="panel dp-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await run(() => eco<{ id: number }>("lore.add", { kind, name, description, franchiseId, revealMediaId: reveal?.id ?? null }), { ok: `Added ${name}.` });
        if (r) router.push(`/lore/${r.id}`);
      }}
    >
      <div className="dp-row">
        <label className="field"><span>Kind</span><select className="select" value={kind} onChange={(e) => setKind(e.target.value as LoreKind)}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="field grow"><span>Name</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} /></label>
      </div>
      <label className="field"><span>Description</span><textarea className="textarea" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={10000} /></label>
      <label className="field"><span>Franchise</span>
        <select className="select" value={franchiseId ?? ""} onChange={(e) => setFranchiseId(e.target.value ? Number(e.target.value) : null)}>
          <option value="">None</option>
          {franchises.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
      </label>
      {reveal ? <p className="muted">Revealed in <strong>{reveal.title}</strong> (hidden until you finish it, or set an exact episode later) <button type="button" className="btn ghost small" onClick={() => setReveal(null)}>Clear</button></p> : <TitlePicker label="Is it a spoiler? Revealed in… (optional)" onPick={(t) => setReveal({ id: t.id, title: t.title })} />}
      <div className="toolbar"><button className="btn primary small" disabled={busy || !name.trim()}>Add</button><button type="button" className="btn ghost small" onClick={() => setOpen(false)}>Cancel</button></div>
    </form>
  );
}

export function LoreDetailEditor({ e, franchises }: { e: LoreView; franchises: { id: number; name: string }[] }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useAction();
  const [name, setName] = useState(e.name);
  const [aliases, setAliases] = useState(e.aliases.join(", "));
  const [description, setDescription] = useState(e.description);
  const [note, setNote] = useState(e.note);
  const [franchiseId, setFranchiseId] = useState<number | null>(e.franchise?.id ?? null);
  const [relation, setRelation] = useState("member");
  const [linkTo, setLinkTo] = useState<"character" | "media">("character");
  const refresh = () => router.refresh();
  const save = async () => {
    const r = await run(() => eco<{ before: Record<string, unknown> }>("lore.update", { id: e.id, patch: { name, aliases: aliases.split(",").map((a) => a.trim()).filter(Boolean), description, note, franchiseId } }));
    if (!r) return;
    toast.push("ok", "Saved.", {
      label: "Undo",
      run: () => void eco("lore.update", { id: e.id, patch: { name: String(r.before.name), aliases: JSON.parse(String(r.before.aliases || "[]")), description: String(r.before.description ?? ""), note: String(r.before.note ?? ""), franchiseId: (r.before.franchise_id as number) ?? null } }).then(refresh),
    });
    refresh();
  };
  const link = (subject: "character" | "media", subjectId: number, label: string) =>
    void run(() => eco("lore.link", { entityId: e.id, subject, subjectId, relation }), { ok: `Linked ${label}.` }).then((x) => x && refresh());
  return (
    <div className="stack loose">
      <section className="panel dp-section" aria-labelledby="ln-h">
        <h2 id="ln-h">Linked</h2>
        {e.withheld > 0 && <p className="notice">{e.withheld} link{e.withheld === 1 ? "" : "s"} hidden until you get further.</p>}
        {e.links.length === 0 ? <p className="muted">Nothing linked yet.</p> : (
          <ul className="dp-list">
            {e.links.map((l) => (
              <li key={l.id}>
                <SubjectChip card={l.card} size="s">
                  <span className="pill">{l.relation}</span>
                  <button type="button" className="btn ghost small" onClick={() => void run(() => eco("lore.unlink", { id: l.id }), { ok: "Unlinked.", onUndone: refresh }).then((x) => x && refresh())}>Remove</button>
                </SubjectChip>
              </li>
            ))}
          </ul>
        )}
        {e.backlinks.length > 0 && (
          <>
            <h3>Part of / linked from</h3>
            <ul className="dp-list">{e.backlinks.map((b) => <li key={b.id}><SubjectChip card={b.card} size="s"><span className="pill">{b.relation}</span></SubjectChip></li>)}</ul>
          </>
        )}
        <div className="dp-form dp-inset">
          <div className="dp-row">
            <div className="chips" role="group" aria-label="Link a">
              <button type="button" className="chip" aria-pressed={linkTo === "character"} onClick={() => setLinkTo("character")}>Character</button>
              <button type="button" className="chip" aria-pressed={linkTo === "media"} onClick={() => setLinkTo("media")}>Title</button>
            </div>
            <label className="field"><span>Relation</span><input className="input" value={relation} onChange={(ev) => setRelation(ev.target.value)} maxLength={60} placeholder="member, leader, based in…" /></label>
          </div>
          {linkTo === "character" ? <CharacterPicker label="Character" onPick={(c) => link("character", c.id, c.name)} /> : <TitlePicker label="Title" onPick={(t) => link("media", t.id, t.title)} />}
        </div>
      </section>
      <details className="panel dp-section">
        <summary><h2>Edit</h2></summary>
        <label className="field"><span>Name</span><input className="input" value={name} onChange={(ev) => setName(ev.target.value)} maxLength={200} /></label>
        <label className="field"><span>Aliases (comma separated)</span><input className="input" value={aliases} onChange={(ev) => setAliases(ev.target.value)} /></label>
        <label className="field"><span>Description</span><textarea className="textarea" rows={4} value={description} onChange={(ev) => setDescription(ev.target.value)} maxLength={10000} /></label>
        <label className="field"><span>Your notes</span><textarea className="textarea" rows={3} value={note} onChange={(ev) => setNote(ev.target.value)} maxLength={10000} /></label>
        <label className="field"><span>Franchise</span>
          <select className="select" value={franchiseId ?? ""} onChange={(ev) => setFranchiseId(ev.target.value ? Number(ev.target.value) : null)}>
            <option value="">None</option>
            {franchises.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </label>
        <div className="toolbar">
          <button type="button" className="btn small primary" disabled={busy || !name.trim()} onClick={save}>Save</button>
          <button type="button" className="btn small danger" disabled={busy} onClick={() => void run(() => eco("lore.delete", { id: e.id }), { ok: `Deleted ${e.name}.` }).then((x) => x && router.push("/lore"))}>Delete</button>
        </div>
      </details>
    </div>
  );
}
