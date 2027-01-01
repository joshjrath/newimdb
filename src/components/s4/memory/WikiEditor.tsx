"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { eco } from "@/lib/client/eco";
import { useToast } from "@/components/Toasts";
import type { Block, WikiNoteView } from "@/lib/s4/memory/wiki";
import type { SearchHit } from "@/lib/s4/contracts";
import { SubjectPicker } from "./SubjectPicker";
import { WikiBlocks } from "./WikiBlocks";

const KINDS: [string, string][] = [["note", "Note"], ["lore", "Lore"], ["theory", "Theory"], ["interpretation", "Interpretation"], ["review", "Review"], ["research", "Research"], ["timeline", "Timeline"]];
const VERIF: [string, string][] = [["personal", "Personal note"], ["theory", "Theory"], ["external", "Verified externally"]];

/** Structured editor: the text area plus a toolbar that inserts markup and entity links, and a live preview. */
export function WikiEditor({ note, subject }: { note?: WikiNoteView; subject?: { subject: string; id: number; title: string } }) {
  const router = useRouter();
  const toast = useToast();
  const ta = useRef<HTMLTextAreaElement>(null);
  const [title, setTitle] = useState(note?.title ?? "");
  const [body, setBody] = useState(note?.body ?? "");
  const [kind, setKind] = useState<string>(note?.kind ?? "note");
  const [verification, setVerification] = useState<string>(note?.verification ?? "personal");
  const [tags, setTags] = useState((note?.tags ?? []).join(", "));
  const [business, setBusiness] = useState(note?.businessRelevant ?? false);
  const [reveal, setReveal] = useState<{ mediaId: number; title: string } | null>(note?.reveal.mediaId ? { mediaId: note.reveal.mediaId, title: note.reveal.label ?? "" } : null);
  const [revealWhere, setRevealWhere] = useState(note?.reveal.episodeId ? `e:${note.reveal.episodeId}` : note?.reveal.unitId ? `u:${note.reveal.unitId}` : "");
  const [targets, setTargets] = useState<{ episodes: { id: number; seg: string | null; number: number }[]; units: { id: number; kind: string; number: number }[] } | null>(null);
  const [preview, setPreview] = useState<Block[] | null>(null);
  const [busy, setBusy] = useState(false);
  const stamp = useRef(note?.updatedAt);

  useEffect(() => { if (reveal) eco<typeof targets>("moment.targets", { mediaId: reveal.mediaId }).then(setTargets, () => setTargets(null)); else setTargets(null); }, [reveal]);

  const insert = (before: string, after = "") => {
    const el = ta.current;
    if (!el) return setBody((b) => b + before + after);
    const s = el.selectionStart, e = el.selectionEnd;
    const next = body.slice(0, s) + before + body.slice(s, e) + after + body.slice(e);
    setBody(next);
    requestAnimationFrame(() => { el.focus(); el.selectionStart = s + before.length; el.selectionEnd = e + before.length; });
  };
  const linkHit = (h: SearchHit) => {
    const subj = ({ media: "media", character: "character", franchise: "franchise", lore: "lore", moment: "moment", memory: "memory", wiki: "wiki" } as Record<string, string>)[h.subject];
    if (subj) insert(`[[${subj}:${h.id}|${h.title.replace(/[\]|]/g, "")}]]`);
  };

  async function save() {
    if (!title.trim() || busy) return;
    setBusy(true);
    const [wk, wid] = revealWhere.split(":");
    const args = {
      title, body, kind, verification, businessRelevant: business,
      tags: tags.split(",").map((t) => t.trim()).filter(Boolean),
      revealMediaId: reveal?.mediaId ?? null,
      revealEpisodeId: reveal && wk === "e" ? Number(wid) : null,
      revealUnitId: reveal && wk === "u" ? Number(wid) : null,
    };
    try {
      const n = note
        ? await eco<WikiNoteView>("wiki.update", { id: note.id, expectUpdatedAt: stamp.current, ...args })
        : await eco<WikiNoteView>("wiki.create", { ...args, ...(subject ? { subject: { subject: subject.subject, id: subject.id } } : {}) });
      stamp.current = n.updatedAt;
      toast.push("ok", "Note saved");
      router.push(`/wiki/${encodeURIComponent(n.slug)}`);
      router.refresh();
    } catch (e) {
      toast.push("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="wk-editor">
      <label className="mv-field wide"><span className="mv-label">Title</span><input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required /></label>
      <div className="wk-meta">
        <label className="mv-field"><span className="mv-label">Type</span><select value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="mv-field"><span className="mv-label">What this is</span><select value={verification} onChange={(e) => setVerification(e.target.value)}>{VERIF.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="mv-field"><span className="mv-label">Tags</span><input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="comma, separated" /></label>
      </div>
      <div className="wk-toolbar" role="toolbar" aria-label="Formatting">
        <button type="button" className="btn small" onClick={() => insert("## ")}>Heading</button>
        <button type="button" className="btn small" onClick={() => insert("**", "**")}><strong>B</strong></button>
        <button type="button" className="btn small" onClick={() => insert("_", "_")}><em>I</em></button>
        <button type="button" className="btn small" onClick={() => insert("- ")}>List</button>
        <button type="button" className="btn small" onClick={() => insert("> ")}>Quote</button>
        <button type="button" className="btn small" onClick={() => insert("||", "||")}>Spoiler</button>
        <div className="wk-linker"><SubjectPicker kinds={["media", "character", "franchise", "lore", "moment", "wiki", "memory"]} label="Link to…" placeholder="Title, character, note…" onPick={linkHit} /></div>
      </div>
      <label className="mv-field wide">
        <span className="mv-label">Text</span>
        <textarea ref={ta} rows={16} value={body} onChange={(e) => setBody(e.target.value)} maxLength={100000} spellCheck />
      </label>
      <fieldset className="mv-field wide wk-reveal">
        <legend className="mv-label">Spoiler point (optional)</legend>
        <p className="sub">Tie the note to a point in a story and it stays hidden until you get there (or finish the title).</p>
        {reveal ? (
          <div className="wk-reveal-row">
            <span className="chip">{reveal.title || "Title"}</span>
            {targets && (targets.episodes.length > 0 || targets.units.length > 0) && (
              <select aria-label="From which episode or chapter" value={revealWhere} onChange={(e) => setRevealWhere(e.target.value)}>
                <option value="">Until I finish it</option>
                {targets.episodes.map((e) => <option key={`e${e.id}`} value={`e:${e.id}`}>{e.seg ? `${e.seg} · ` : ""}E{e.number}</option>)}
                {targets.units.map((u) => <option key={`u${u.id}`} value={`u:${u.id}`}>{u.kind} {u.number}</option>)}
              </select>
            )}
            <button type="button" className="btn small ghost" onClick={() => (setReveal(null), setRevealWhere(""))}>Remove</button>
          </div>
        ) : (
          <SubjectPicker kinds={["media"]} label="Title" onPick={(h) => setReveal({ mediaId: h.id, title: h.title })} />
        )}
      </fieldset>
      <label className="mv-check"><input type="checkbox" checked={business} onChange={(e) => setBusiness(e.target.checked)} /> Business-relevant research (may be shared with Specular HQ once connected and you allow it)</label>
      <div className="mv-actions">
        <button className="btn primary" onClick={save} disabled={busy || !title.trim()}>{busy ? "Saving…" : "Save note"}</button>
        <button type="button" className="btn" onClick={async () => setPreview(preview ? null : await eco<Block[]>("wiki.preview", { body }))}>{preview ? "Hide preview" : "Preview"}</button>
      </div>
      {preview && <section className="panel wk-preview" aria-label="Preview"><WikiBlocks blocks={preview} /></section>}
      <details className="wk-help"><summary>Formatting help</summary>
        <p><code># Heading</code>, <code>- list</code>, <code>**bold**</code>, <code>_italic_</code>, <code>&gt; quote</code>, <code>||your spoiler||</code>, <code>[label](https://…)</code>, and links like <code>[[character:12|Name]]</code> or <code>[[wiki:note-slug]]</code>. No HTML is ever rendered.</p>
      </details>
    </div>
  );
}

export function WikiNoteActions({ note }: { note: WikiNoteView }) {
  const router = useRouter();
  const toast = useToast();
  const [revs, setRevs] = useState<{ id: number; title: string; chars: number; savedAt: string }[] | null>(null);
  const [view, setView] = useState<{ id: number; body: string; savedAt: string } | null>(null);
  const del = async () => {
    try {
      const r = await eco<{ undoToken: string | null }>("wiki.delete", { id: note.id });
      toast.push("ok", "Note deleted", r.undoToken ? { label: "Undo", run: () => eco("undo", { token: r.undoToken }).then(() => router.push(`/wiki/${encodeURIComponent(note.slug)}`), (e) => toast.push("error", (e as Error).message)) } : undefined);
      router.push("/wiki");
    } catch (e) { toast.push("error", (e as Error).message); }
  };
  return (
    <div className="wk-note-actions">
      <button className="btn small" onClick={async () => setRevs(revs ? null : await eco("wiki.revisions", { id: note.id }))}>History ({note.revisions})</button>
      <button className="btn small ghost danger" onClick={del}>Delete</button>
      {revs && (
        <section className="panel wk-history" aria-label="Earlier versions">
          {revs.length === 0 ? <p className="sub">No earlier versions.</p> : (
            <ul>{revs.map((r) => (
              <li key={r.id}>
                <span>{new Date(r.savedAt).toLocaleString()}</span> <small>{r.chars} characters</small>
                <button className="btn small ghost" onClick={async () => { const x = await eco<{ id: number; body: string; savedAt: string }>("wiki.revision", { id: r.id }); setView(x); }}>View</button>
                <button className="btn small" onClick={async () => { try { await eco("wiki.restoreRevision", { id: r.id, expectUpdatedAt: note.updatedAt }); toast.push("ok", "Earlier version restored (the current one was kept in history)"); router.refresh(); setRevs(null); } catch (e) { toast.push("error", (e as Error).message); } }}>Restore</button>
              </li>
            ))}</ul>
          )}
          {view && <pre className="wk-rev-body" aria-label="Version text">{view.body}</pre>}
        </section>
      )}
    </div>
  );
}
