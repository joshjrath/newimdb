"use client";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { eco } from "@/lib/client/eco";
import { api } from "@/lib/client/api";
import { useToast } from "@/components/Toasts";
import { SubjectPicker } from "@/components/s4/memory/SubjectPicker";
import type { SearchHit } from "@/lib/s4/contracts";
import { parseJournal } from "@/lib/s5/journal/markup";
import type { JournalEntryView, JournalDatePrecision } from "@/lib/s5/journal/entries";
import type { JournalLinkCard, JournalLinkSubject } from "@/lib/s5/journal/links";
import { JournalBody } from "./JournalBody";

const PRECISIONS: [JournalDatePrecision, string][] = [["day", "On a day"], ["month", "In a month"], ["year", "In a year"], ["approximate", "Roughly"], ["unknown", "I don't know"]];
const MOODS = ["moved", "thrilled", "comforted", "nostalgic", "heartbroken", "inspired", "unsettled", "amused", "conflicted", "awestruck", "cosy", "disappointed"];
const KIND_TO_SUBJECT: Record<string, JournalLinkSubject> = { media: "media", character: "character", franchise: "franchise", moment: "moment", memory: "memory", wiki: "wiki", review: "review", ranking: "ranking" };
const LABEL: Record<JournalLinkSubject, string> = { media: "Title", franchise: "Franchise", character: "Character", moment: "Moment", memory: "Memory", wiki: "Wiki", review: "Review", award: "Awards", ranking: "Ranking", tournament: "Tournament", draft: "Draft" };

type Link = { subject: JournalLinkSubject; id: number; title: string };
const today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD in local time

/**
 * The journal editor: a comfortable text area with a small formatting toolbar and a live preview
 * (the same parser and renderer as the saved entry), date with honest precision, moods, links to
 * the records the entry is about, and images. Stale edits are refused by the server.
 */
export function JournalEditor({ entry, initialLinks = [], promptKey, promptText }: { entry?: JournalEntryView; initialLinks?: JournalLinkCard[]; promptKey?: string | null; promptText?: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const ta = useRef<HTMLTextAreaElement>(null);
  const [title, setTitle] = useState(entry?.title ?? "");
  const [body, setBody] = useState(entry?.body ?? "");
  const [precision, setPrecision] = useState<JournalDatePrecision>(entry?.datePrecision ?? "day");
  const [date, setDate] = useState<string>(entry ? (entry.entryDate ?? "") : today());
  const [moods, setMoods] = useState<string[]>(entry?.moods ?? []);
  const [moodInput, setMoodInput] = useState("");
  const [favourite, setFavourite] = useState(entry?.favourite ?? false);
  const [links, setLinks] = useState<Link[]>((entry?.links ?? initialLinks).filter((l) => !l.withheld || entry).map((l) => ({ subject: l.subject, id: l.id, title: l.title })));
  const [pending, setPending] = useState<{ url: string; caption: string }[]>([]);
  const [extra, setExtra] = useState<{ subject: JournalLinkSubject; id: number; title: string }[]>([]);
  const [showPreview, setShowPreview] = useState(true);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<string | null>(null);
  const stamp = useRef(entry?.updatedAt);
  const blocks = useMemo(() => parseJournal(body), [body]);

  useEffect(() => { eco<typeof extra>("journal.linkTargets", {}).then(setExtra, () => setExtra([])); }, []);

  const insert = (before: string, after = "") => {
    const el = ta.current;
    if (!el) return setBody((b) => b + before + after);
    const s = el.selectionStart, e = el.selectionEnd;
    setBody(body.slice(0, s) + before + body.slice(s, e) + after + body.slice(e));
    requestAnimationFrame(() => { el.focus(); el.selectionStart = s + before.length; el.selectionEnd = e + before.length; });
  };
  const addLink = (l: Link) => setLinks((x) => (x.some((y) => y.subject === l.subject && y.id === l.id) ? x : [...x, l]));
  const pick = (h: SearchHit) => {
    const subject = KIND_TO_SUBJECT[h.kind];
    if (subject) addLink({ subject, id: h.id, title: h.title });
  };
  const toggleMood = (m: string) => setMoods((x) => (x.includes(m) ? x.filter((y) => y !== m) : [...x, m].slice(0, 12)));

  const upload = async (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    try {
      const { url } = await api<{ url: string }>("/api/uploads", { body: fd });
      setPending((p) => [...p, { url, caption: "" }]);
    } catch (e) {
      toast.push("error", (e as Error).message);
    }
  };

  const dateField = () => {
    switch (precision) {
      case "unknown": return <p className="hint jr-date-none">No date will be stored — nothing is guessed.</p>;
      case "day": return <input type="date" aria-label="Date" value={date} onChange={(e) => setDate(e.target.value)} />;
      case "month": return <input type="month" aria-label="Month" value={date.slice(0, 7)} onChange={(e) => setDate(e.target.value)} />;
      case "year": return <input inputMode="numeric" aria-label="Year" placeholder="YYYY" maxLength={4} value={date.slice(0, 4)} onChange={(e) => setDate(e.target.value.replace(/\D/g, ""))} />;
      case "approximate": return <input aria-label="Approximate date" placeholder="YYYY, YYYY-MM or YYYY-MM-DD" maxLength={10} value={date} onChange={(e) => setDate(e.target.value)} />;
    }
  };

  async function save() {
    if (busy) return;
    setBusy(true);
    setConflict(null);
    const d = precision === "unknown" ? null : precision === "month" ? date.slice(0, 7) : precision === "year" ? date.slice(0, 4) : date;
    const args = { title, body, datePrecision: precision, entryDate: d, moods, favourite, links: links.map((l) => ({ subject: l.subject, id: l.id })) };
    try {
      const saved = entry
        ? await eco<JournalEntryView>("journal.update", { id: entry.id, expectUpdatedAt: stamp.current, ...args })
        : await eco<JournalEntryView>("journal.create", { ...args, ...(promptKey ? { promptKey } : {}) });
      for (const p of pending) await eco("journal.attach", { entryId: saved.id, url: p.url, caption: p.caption });
      stamp.current = saved.updatedAt;
      toast.push("ok", entry ? "Entry saved" : "Added to your journal");
      router.push(`/journal/${saved.id}`);
      router.refresh();
    } catch (e) {
      const msg = (e as Error).message;
      if (/changed elsewhere/.test(msg)) setConflict(msg);
      else toast.push("error", msg);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="jr-editor">
      {promptText && <p className="jr-prompt-echo">“{promptText}”</p>}
      <label className="mv-field"><span className="mv-label">Title (optional)</span><input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="A few words for this entry" /></label>
      <div className="jr-when">
        <label className="mv-field"><span className="mv-label">When</span>
          <select value={precision} onChange={(e) => setPrecision(e.target.value as JournalDatePrecision)}>{PRECISIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        </label>
        <div className="mv-field"><span className="mv-label" aria-hidden="true">&nbsp;</span>{dateField()}</div>
      </div>

      <div className="jr-write">
        <div className="jr-pane">
          <div className="jr-toolbar" role="toolbar" aria-label="Formatting">
            <button type="button" className="btn small ghost" onClick={() => insert("## ")} title="Heading">H</button>
            <button type="button" className="btn small ghost" onClick={() => insert("**", "**")} title="Bold"><strong>B</strong></button>
            <button type="button" className="btn small ghost" onClick={() => insert("_", "_")} title="Italic"><em>I</em></button>
            <button type="button" className="btn small ghost" onClick={() => insert("- ")} title="List">• List</button>
            <button type="button" className="btn small ghost" onClick={() => insert("1. ")} title="Numbered list">1. List</button>
            <button type="button" className="btn small ghost" onClick={() => insert("> ")} title="Quote">❝</button>
            <button type="button" className="btn small ghost" onClick={() => insert("[", "](https://)")} title="Link (http/https only)">Link</button>
            <button type="button" className="btn small ghost jr-preview-toggle" aria-pressed={showPreview} onClick={() => setShowPreview((x) => !x)}>Preview</button>
          </div>
          <label className="mv-field">
            <span className="visually-hidden">Entry</span>
            <textarea ref={ta} rows={14} value={body} onChange={(e) => setBody(e.target.value)} maxLength={100000} spellCheck placeholder="What did you watch, play or read — and how did it feel?" className="jr-textarea" />
          </label>
        </div>
        {showPreview && (
          <section className="jr-pane jr-preview" aria-label="Preview">
            <span className="mv-label">Preview</span>
            <JournalBody blocks={blocks} empty="Your words will appear here." />
          </section>
        )}
      </div>

      <fieldset className="mv-field jr-moods">
        <legend className="mv-label">Mood</legend>
        <div className="chips">
          {[...new Set([...MOODS, ...moods])].map((m) => <button type="button" key={m} className="chip" aria-pressed={moods.includes(m)} onClick={() => toggleMood(m)}>{m}</button>)}
        </div>
        <form className="jr-inline-add" onSubmit={(e) => { e.preventDefault(); const m = moodInput.trim().toLowerCase(); if (m) toggleMood(m); setMoodInput(""); }}>
          <input value={moodInput} onChange={(e) => setMoodInput(e.target.value)} maxLength={40} placeholder="Another word…" aria-label="Add a mood" />
          <button className="btn small">Add</button>
        </form>
      </fieldset>

      <fieldset className="mv-field jr-links">
        <legend className="mv-label">About</legend>
        <p className="hint">Link the titles, characters, moments, memories or wiki notes this is about. They stay where they are — the entry points to them.</p>
        {links.length > 0 && (
          <ul className="jr-link-chips">
            {links.map((l) => (
              <li key={`${l.subject}:${l.id}`} className="chip"><small>{LABEL[l.subject]}</small> {l.title}
                <button type="button" className="jr-x" aria-label={`Remove ${l.title}`} onClick={() => setLinks((x) => x.filter((y) => !(y.subject === l.subject && y.id === l.id)))}>×</button>
              </li>
            ))}
          </ul>
        )}
        <SubjectPicker kinds={["media", "character", "franchise", "moment", "memory", "wiki", "review", "ranking"]} label="Link to…" placeholder="Title, character, moment, note…" onPick={pick} />
        {extra.length > 0 && (
          <select aria-label="Link an award, tournament or draft" value="" onChange={(e) => { const x = extra.find((y) => `${y.subject}:${y.id}` === e.target.value); if (x) addLink(x); }}>
            <option value="">Awards, tournaments, drafts…</option>
            {extra.map((x) => <option key={`${x.subject}:${x.id}`} value={`${x.subject}:${x.id}`}>{LABEL[x.subject]} · {x.title}</option>)}
          </select>
        )}
      </fieldset>

      <fieldset className="mv-field jr-images">
        <legend className="mv-label">Images</legend>
        {entry && entry.attachmentsList.length > 0 && <p className="hint">{entry.attachmentsList.length} attached already — manage them on the entry.</p>}
        {pending.map((p, k) => (
          <div key={p.url} className="jr-pending">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p.url} alt="" />
            <input value={p.caption} maxLength={300} placeholder="Caption (optional)" aria-label="Caption" onChange={(e) => setPending((x) => x.map((y, i) => (i === k ? { ...y, caption: e.target.value } : y)))} />
            <button type="button" className="btn small ghost" onClick={() => setPending((x) => x.filter((_, i) => i !== k))}>Remove</button>
          </div>
        ))}
        <label className="btn small jr-upload">Add an image<input type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ""; }} /></label>
        <span className="hint">JPEG, PNG, WebP, GIF or AVIF, up to 10 MB. Private to you.</span>
      </fieldset>

      <label className="mv-check"><input type="checkbox" checked={favourite} onChange={(e) => setFavourite(e.target.checked)} /> Favourite entry</label>
      {conflict && <div className="mv-confirm" role="alert"><p>{conflict}</p><button type="button" className="btn small" onClick={() => router.refresh()}>Reload</button></div>}
      <div className="mv-actions jr-save">
        <button className="btn primary" onClick={save} disabled={busy || (!title.trim() && !body.trim())}>{busy ? "Saving…" : entry ? "Save entry" : "Add to journal"}</button>
        <button type="button" className="btn ghost" onClick={() => router.back()}>Cancel</button>
        <span className="hint">Private. Nothing leaves this app unless you approve an excerpt.</span>
      </div>
    </div>
  );
}
