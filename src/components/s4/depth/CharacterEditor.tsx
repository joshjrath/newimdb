"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { useAction } from "@/components/useAction";
import { useToast } from "@/components/Toasts";
import { StarInput } from "@/components/StarInput";
import { TitlePicker } from "@/components/eco/social/TitlePicker";
import type { CharacterProfile } from "@/lib/s4/depth/characters";
import { CharacterPicker } from "./ui";

const ROLES = ["protagonist", "antagonist", "supporting", "minor", "other"] as const;

/** "Add a character" (optionally to a title). Uses the existing character.add action. */
export function AddCharacter({ mediaId, mediaTitle }: { mediaId?: number; mediaTitle?: string }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [role, setRole] = useState<(typeof ROLES)[number]>("supporting");
  const [title, setTitle] = useState<{ id: number; title: string } | null>(mediaId ? { id: mediaId, title: mediaTitle ?? "" } : null);
  const { busy, run } = useAction();
  const router = useRouter();
  if (!open) return <button type="button" className="btn small" onClick={() => setOpen(true)}>Add a character</button>;
  return (
    <form
      className="panel dp-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await run(() => eco<{ id: number }>("character.add", { name, ...(title ? { mediaId: title.id, role } : {}) }), { ok: `Added ${name}.` });
        if (r) router.push(`/characters/${r.id}`);
      }}
    >
      <label className="field"><span>Name</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} /></label>
      {!mediaId && (title ? <p className="muted">In <strong>{title.title}</strong> <button type="button" className="btn ghost small" onClick={() => setTitle(null)}>Change</button></p> : <TitlePicker label="Appears in (optional)" onPick={(t) => setTitle({ id: t.id, title: t.title })} />)}
      {title && (
        <label className="field"><span>Role</span>
          <select className="select" value={role} onChange={(e) => setRole(e.target.value as typeof role)}>{ROLES.map((r) => <option key={r} value={r}>{r}</option>)}</select>
        </label>
      )}
      <p className="muted dp-small">Two characters with the same name are kept apart. Mark a different version (remake, alternate timeline) on the character page.</p>
      <div className="toolbar">
        <button className="btn primary small" type="submit" disabled={busy || !name.trim()}>Add</button>
        <button className="btn ghost small" type="button" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </form>
  );
}

/** Everything you can edit on a character page. Only receives data the server decided you may see. */
export function CharacterEditor({ c, franchises }: { c: CharacterProfile; franchises: { id: number; name: string }[] }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useAction();
  const [rating, setRating] = useState(c.rating);
  const [fav, setFav] = useState(c.favorite);
  const [note, setNote] = useState(c.note);
  const [aliases, setAliases] = useState(c.aliases.join(", "));
  const [versionLabel, setVersionLabel] = useState(c.versionLabel ?? "");
  const [franchiseId, setFranchiseId] = useState<number | null>(c.franchise?.id ?? null);
  const [scores, setScores] = useState<Record<string, number | null>>(Object.fromEntries(c.scores.map((s) => [s.criterion, s.score])));
  const refresh = () => router.refresh();

  const rate = async (v: number | null) => {
    const prev = rating;
    setRating(v);
    const r = await run(() => eco<{ before: number | null }>("character.rate", { id: c.id, rating: v }));
    if (!r) return setRating(prev);
    toast.push("ok", v == null ? "Rating cleared." : `Rated ${v}★ (your opinion).`, { label: "Undo", run: () => void eco("character.rate", { id: c.id, rating: r.before }).then(() => (setRating(r.before), refresh())) });
  };
  const toggleFav = async () => {
    const r = await run(() => eco("character.update", { id: c.id, patch: { favorite: !fav } }));
    if (r) setFav(!fav);
  };
  const saveNote = async () => {
    const r = await run(() => eco<{ before: { note: string } }>("character.update", { id: c.id, patch: { note } }), { ok: "Note saved." });
    if (r) refresh();
  };
  const saveExtras = async () => {
    const patch = { aliases: aliases.split(",").map((a) => a.trim()).filter(Boolean), versionLabel: versionLabel.trim() || null, franchiseId };
    const r = await run(() => eco<{ before: typeof patch }>("character.extras", { id: c.id, patch }));
    if (!r) return;
    toast.push("ok", "Saved.", { label: "Undo", run: () => void eco("character.extras", { id: c.id, patch: r.before }).then(refresh) });
    refresh();
  };
  const score = async (key: string, v: number | null) => {
    const prev = scores[key] ?? null;
    setScores((s) => ({ ...s, [key]: v }));
    const r = await run(() => eco<{ before: { criterion: string; score: number; note: string }[] }>("character.scores", { id: c.id, scores: [{ criterion: key, score: v }] }));
    if (!r) return setScores((s) => ({ ...s, [key]: prev }));
    toast.push("ok", "Score saved (opinion).", { label: "Undo", run: () => void eco("lab.scoresRestore", { subject: "character", id: c.id, before: r.before }).then(() => (setScores((s) => ({ ...s, [key]: prev })), refresh())) });
  };

  return (
    <div className="stack loose">
      <section className="panel dp-section" aria-labelledby="op-h">
        <h2 id="op-h">Your opinion</h2>
        <p className="muted dp-small">Ratings, scores and notes are your personal assessment — not facts about the character.</p>
        <div className="dp-row">
          <StarInput value={rating} onChange={rate} label={`Your rating for ${c.name}`} />
          <button type="button" className="chip" aria-pressed={fav} onClick={toggleFav} disabled={busy}>♥ Favourite</button>
        </div>
        <div className="dp-criteria">
          {c.scores.map((s) => (
            <div key={s.criterion} className="dp-crit">
              <span className="dp-crit-label">{s.label}{s.description && <span className="muted dp-small"> — {s.description}</span>}</span>
              <StarInput value={scores[s.criterion] ?? null} onChange={(v) => score(s.criterion, v)} label={s.label} />
            </div>
          ))}
        </div>
        <p className="dp-small"><Link href="/lab?tab=criteria">Customize character criteria in Rating Lab →</Link></p>
        <label className="field"><span>Notes</span><textarea className="textarea" rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={4000} /></label>
        <div><button type="button" className="btn small" onClick={saveNote} disabled={busy || note === c.note}>Save note</button></div>
      </section>

      <details className="panel dp-section">
        <summary><h2>Identity: aliases, version, franchise</h2></summary>
        <label className="field"><span>Aliases (comma separated)</span><input className="input" value={aliases} onChange={(e) => setAliases(e.target.value)} maxLength={2000} /></label>
        <label className="field"><span>Version label (e.g. “2019 remake”, “Alternate timeline”)</span><input className="input" value={versionLabel} onChange={(e) => setVersionLabel(e.target.value)} maxLength={80} /></label>
        <label className="field"><span>Franchise</span>
          <select className="select" value={franchiseId ?? ""} onChange={(e) => setFranchiseId(e.target.value ? Number(e.target.value) : null)}>
            <option value="">None</option>
            {franchises.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </label>
        <div><button type="button" className="btn small" onClick={saveExtras} disabled={busy}>Save identity</button></div>
        <VersionLink c={c} onDone={refresh} />
      </details>

      <FirstAppearances c={c} onDone={refresh} />
      <Relations c={c} onDone={refresh} />
    </div>
  );
}

function VersionLink({ c, onDone }: { c: CharacterProfile; onDone: () => void }) {
  const { run } = useAction();
  return (
    <div className="stack tight">
      <p className="dp-small muted">{c.versionOf ? <>A version of <Link href={`/characters/${c.versionOf.id}`}>{c.versionOf.name}</Link>.</> : "Is this a different version of another character? Link them (they stay separate characters)."}</p>
      {c.versionOf ? (
        <div><button type="button" className="btn ghost small" onClick={() => run(() => eco("character.extras", { id: c.id, patch: { versionOf: null } }), { ok: "Unlinked." }).then((r) => r && onDone())}>Unlink version</button></div>
      ) : (
        <CharacterPicker label="Version of…" exclude={new Set([c.id])} onPick={(o) => void run(() => eco("character.extras", { id: c.id, patch: { versionOf: o.id } }), { ok: `Linked as a version of ${o.name}.` }).then((r) => r && onDone())} />
      )}
    </div>
  );
}

function FirstAppearances({ c, onDone }: { c: CharacterProfile; onDone: () => void }) {
  const [edit, setEdit] = useState<number | null>(null);
  const [opts, setOpts] = useState<{ segments: { id: number; label: string; episodes: number }[]; units: { kind: string; n: number }[] } | null>(null);
  const [seg, setSeg] = useState<number | "">("");
  const [ep, setEp] = useState("");
  const [unitKind, setUnitKind] = useState("chapter");
  const [unit, setUnit] = useState("");
  const [label, setLabel] = useState("");
  const [certainty, setCertainty] = useState<"exact" | "approximate" | "unknown">("exact");
  const [continuity, setContinuity] = useState("main");
  const [role, setRole] = useState<string>("supporting");
  const { busy, run } = useAction();
  const toast = useToast();
  const open = async (mediaId: number) => {
    setEdit(mediaId);
    const a = c.appearances.find((x) => x.mediaId === mediaId)!;
    setLabel(a.first?.label ?? "");
    setCertainty((a.first?.certainty as typeof certainty) ?? "exact");
    setContinuity(a.first?.continuity ?? "main");
    setRole(a.role ?? "supporting");
    setSeg(a.first?.segmentId ?? "");
    setOpts(await eco("character.firstOptions", { mediaId }));
  };
  const save = async (mediaId: number) => {
    const first = { segmentId: seg === "" ? null : seg, episodeNumber: ep ? Number(ep) : null, unitKind: unit ? unitKind : null, unitNumber: unit || null, label: label || null, certainty, continuity: continuity || "main" };
    const a = c.appearances.find((x) => x.mediaId === mediaId)!;
    if (role !== a.role && !(await run(() => eco("character.setRole", { id: c.id, mediaId, role })))) return;
    const r = await run(() => eco<{ before: Record<string, unknown> }>("character.firstBy", { id: c.id, mediaId, first }));
    if (!r) return;
    toast.push("ok", "First appearance saved.", { label: "Undo", run: () => void eco("character.firstRestore", { id: c.id, mediaId, before: r.before }).then(onDone) });
    setEdit(null);
    onDone();
  };
  return (
    <section className="panel dp-section" aria-labelledby="app-h">
      <h2 id="app-h">Appearances</h2>
      {c.appearances.length === 0 && <p className="muted">Not linked to a title yet.</p>}
      <ul className="dp-list">
        {c.appearances.map((a) => (
          <li key={a.mediaId}>
            <div className="dp-row">
              <Link href={a.href}><strong>{a.title}</strong></Link>
              {a.role && <span className="pill">{a.role}</span>}
              <span className="muted dp-small">
                {a.first ? (
                  <>First: {[a.first.episodeCode, a.first.unitLabel, a.first.segmentLabel && !a.first.episodeCode ? a.first.segmentLabel : null, a.first.label].filter(Boolean).join(" · ") || "—"} ({a.first.certainty}{a.first.continuity !== "main" ? `, ${a.first.continuity}` : ""})</>
                ) : a.revealed ? "First appearance not set" : "First appearance hidden (beyond your progress)"}
              </span>
              {a.revealed && <button type="button" className="btn ghost small" onClick={() => open(a.mediaId)}>Edit</button>}
            </div>
            {edit === a.mediaId && (
              <div className="dp-form dp-inset">
                <label className="field"><span>Role</span><select className="select" value={role} onChange={(e) => setRole(e.target.value)}>{ROLES.map((r) => <option key={r} value={r}>{r}</option>)}</select></label>
                {opts && opts.segments.length > 0 && (
                  <div className="dp-row">
                    <label className="field"><span>Season / part</span>
                      <select className="select" value={seg} onChange={(e) => setSeg(e.target.value ? Number(e.target.value) : "")}>
                        <option value="">—</option>
                        {opts.segments.map((s) => <option key={s.id} value={s.id}>{s.label} ({s.episodes} eps)</option>)}
                      </select>
                    </label>
                    <label className="field"><span>Episode number</span><input className="input" inputMode="numeric" value={ep} onChange={(e) => setEp(e.target.value.replace(/\D/g, ""))} placeholder="e.g. 7" /></label>
                  </div>
                )}
                {opts && opts.units.length > 0 && (
                  <div className="dp-row">
                    <label className="field"><span>Unit</span><select className="select" value={unitKind} onChange={(e) => setUnitKind(e.target.value)}>{opts.units.map((u) => <option key={u.kind} value={u.kind}>{u.kind} ({u.n})</option>)}</select></label>
                    <label className="field"><span>Number</span><input className="input" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="e.g. 12" maxLength={20} /></label>
                  </div>
                )}
                <label className="field"><span>Label (arc, saga, issue, “Prologue”… free text)</span><input className="input" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={100} /></label>
                <div className="dp-row">
                  <label className="field"><span>Certainty</span><select className="select" value={certainty} onChange={(e) => setCertainty(e.target.value as typeof certainty)}><option value="exact">Exact: I know the episode/chapter</option><option value="approximate">Approximate: around here</option><option value="unknown">Unknown: not sure</option></select></label>
                  <label className="field"><span>Continuity</span><input className="input" value={continuity} onChange={(e) => setContinuity(e.target.value)} maxLength={60} list="dp-continuity" placeholder="main" /><datalist id="dp-continuity"><option value="main" /><option value="anime original" /><option value="alternate" /><option value="remake" /></datalist></label>
                </div>
                <p className="muted dp-small" id={`dp-first-help-${a.mediaId}`}>
                  How the Spoiler Shield uses this: with an <b>exact</b> episode or chapter, the character appears once you&apos;ve reached it. <b>Approximate</b> keeps one extra step of margin (you need to be one past it). <b>Unknown</b> is treated as the worst case: hidden until you finish the title. Without any episode or chapter, the character stays hidden on titles you haven&apos;t finished, even a protagonist. {""}
                  Characters you&apos;ve rated or favourited are shown anyway unless you change that in Settings → Spoiler rules.
                </p>
                <div className="toolbar"><button type="button" className="btn primary small" disabled={busy} onClick={() => save(a.mediaId)}>Save</button><button type="button" className="btn ghost small" onClick={() => setEdit(null)}>Cancel</button></div>
              </div>
            )}
          </li>
        ))}
      </ul>
      <AddAppearance c={c} onDone={onDone} />
    </section>
  );
}

function AddAppearance({ c, onDone }: { c: CharacterProfile; onDone: () => void }) {
  const { run } = useAction();
  return (
    <details>
      <summary className="btn ghost small">Add to another title (adaptation, sequel…)</summary>
      <TitlePicker exclude={new Set(c.appearances.map((a) => a.mediaId))} label="Title" onPick={(t) => void run(() => eco("character.role", { id: c.id, mediaId: t.id, role: { role: "supporting" } }), { ok: `Added to ${t.title}.` }).then((r) => r && onDone())} />
    </details>
  );
}

function Relations({ c, onDone }: { c: CharacterProfile; onDone: () => void }) {
  const [rel, setRel] = useState("");
  const [other, setOther] = useState<{ id: number; name: string } | null>(null);
  const { busy, run } = useAction();
  return (
    <section className="panel dp-section" aria-labelledby="rel-h">
      <h2 id="rel-h">Relationships</h2>
      {c.withheld > 0 && <p className="notice">{c.withheld} relationship{c.withheld === 1 ? "" : "s"} or affiliation{c.withheld === 1 ? "" : "s"} hidden until you get further.</p>}
      {c.relations.length === 0 ? <p className="muted">None recorded.</p> : (
        <ul className="dp-list">
          {c.relations.map((r) => (
            <li key={r.id} className="dp-row">
              <span className="pill">{r.relation}</span>
              <Link href={`/characters/${r.otherId}`}>{r.otherName}</Link>
              {r.mediaTitle && <span className="muted dp-small">in {r.mediaTitle}</span>}
              <button type="button" className="btn ghost small" aria-label={`Remove ${r.relation} ${r.otherName}`} onClick={() => void run(() => eco("character.unrelate", { id: r.id }), { ok: "Removed.", onUndone: onDone }).then((x) => x && onDone())}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      <div className="dp-form dp-inset">
        {other ? <p>With <strong>{other.name}</strong> <button type="button" className="btn ghost small" onClick={() => setOther(null)}>Change</button></p> : <CharacterPicker label="Related character" exclude={new Set([c.id])} onPick={setOther} />}
        <label className="field"><span>Relationship</span><input className="input" value={rel} onChange={(e) => setRel(e.target.value)} placeholder="rival, mentor, sibling…" maxLength={60} /></label>
        <div><button type="button" className="btn small" disabled={busy || !other || !rel.trim()} onClick={() => void run(() => eco("character.relate", { characterId: c.id, otherId: other!.id, relation: rel }), { ok: "Relationship added." }).then((x) => x && (setRel(""), setOther(null), onDone()))}>Add relationship</button></div>
      </div>
    </section>
  );
}
