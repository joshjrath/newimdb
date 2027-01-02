"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useToast } from "@/components/Toasts";
import { mediaHref } from "@/lib/domain/links";
import type { VoiceNote, Decision } from "@/lib/voice/notes";
import type { Suggestion, ReviewSections } from "@/lib/voice/analyze";

const KIND_LABEL: Record<Suggestion["kind"], string> = {
  "progress.episodes": "Progress", "progress.units": "Progress", "session.log": "Session", "status.set": "Status", "watchlist.add": "Your list", "queue.add": "Queue",
  "rating.overall": "Rating", "criteria.scores": "Criteria", "review.text": "Review", "character.note": "Character", "lore.note": "Lore", "memory.add": "Memory", "journal.recap": "Journal", "recommend.ask": "Discover",
};
const ASPECT_LABEL: Record<string, string> = { story: "Story", characters: "Characters", development: "Character development", world: "World-building", pacing: "Pacing", dialogue: "Dialogue", themes: "Themes", animation: "Animation", cinematography: "Cinematography", art: "Art", gameplay: "Gameplay", sound: "Sound design", emotion: "Emotional impact", originality: "Originality", ending: "Ending", replay: "Replayability", overall: "Overall" };

async function call(url: string, init: RequestInit) {
  const r = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...(init.headers ?? {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? "That didn't work. Nothing was changed.");
  return j;
}

export function VoiceReview({ initial }: { initial: VoiceNote }) {
  const [note, setNote] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(initial.transcript);
  const toast = useToast();
  const router = useRouter();
  const a = note.analysis;
  const pending = a.suggestions.filter((s) => !note.decisions[s.id]);
  const eligible = pending.filter((s) => s.eligible);
  const stated = a.suggestions.filter((s) => s.certainty === "stated");
  const suggested = a.suggestions.filter((s) => s.certainty === "suggested");

  const act = async (s: Suggestion, action: "apply" | "dismiss", edits: Record<string, unknown> = {}) => {
    setBusy(s.id);
    try {
      const r = await call(`/api/voice/${note.id}/decide`, { method: "POST", body: JSON.stringify({ suggestion: s.id, action, edits }) });
      setNote(r.note);
      toast.push(action === "apply" ? "ok" : "info", r.decision.message);
      if (action === "apply" && s.kind === "recommend.ask" && r.decision.href) router.push(r.decision.href);
    } catch (e) {
      toast.push("error", (e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const approveAll = async () => {
    setBusy("all");
    try {
      const r = await call(`/api/voice/${note.id}/decide`, { method: "POST", body: JSON.stringify({ all: true }) });
      setNote(r.note);
      toast.push(r.failed.length ? "error" : "ok", `Approved ${r.applied}.${r.failed.length ? ` ${r.failed.length} couldn't be applied: ${r.failed[0].message}` : ""}`);
    } catch (e) {
      toast.push("error", (e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const saveTranscript = async () => {
    setBusy("t");
    try {
      const r = await call(`/api/voice/${note.id}`, { method: "PATCH", body: JSON.stringify({ transcript: draft }) });
      setNote(r.note);
      setEditing(false);
      toast.push("ok", "Transcript saved; suggestions updated.");
    } catch (e) {
      toast.push("error", (e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const remove = async (only?: "audio") => {
    const msg = only ? "Delete the kept audio? The transcript stays." : "Delete this recording, its transcript, audio and suggestions? Updates you already approved stay in your library.";
    if (!confirm(msg)) return;
    try {
      const r = await call(`/api/voice/${note.id}${only ? "?only=audio" : ""}`, { method: "DELETE" });
      if (only) setNote(r.note);
      else {
        toast.push("ok", "Recording deleted.");
        router.push("/voice");
      }
    } catch (e) {
      toast.push("error", (e as Error).message);
    }
  };

  return (
    <div className="vc-review">
      <section className="vc-hero">
        <div className="vc-hero-art" aria-hidden="true">
          {a.media.slice(0, 4).map((m) => (m.posterUrl ? <img key={m.mediaId} src={m.posterUrl} alt="" /> : <span key={m.mediaId}>{m.title.slice(0, 1)}</span>))}
        </div>
        <div className="vc-hero-text">
          <p className="vc-meta">
            {new Date(note.recordedAt).toLocaleString()} · {note.mode === "recap" ? "Daily recap" : note.mode === "review" ? "Review" : "Note"}
            {note.durationMs ? ` · ${Math.round(note.durationMs / 1000)} s` : ""}
            {note.transcriptSource === "typed" ? " · typed" : note.transcriptSource === "edited" ? " · transcript edited" : ""}
            {note.spoiler && <span className="vc-spoiler">Spoilers</span>}
          </p>
          <h2>{a.summary.length ? "In your words" : "Nothing to summarise yet"}</h2>
          <ul className="vc-summary">{a.summary.map((s, i) => <li key={i}>“{s}”</li>)}</ul>
          {a.media.length > 0 && (
            <p className="vc-titles">
              {a.media.map((m) => (
                <Link key={m.mediaId} className="vc-chip" href={mediaHref({ id: m.mediaId, type: m.type, title: m.title })}>
                  {m.title}{m.fuzzy ? " (close match)" : m.context ? " (this page)" : ""}
                </Link>
              ))}
            </p>
          )}
        </div>
      </section>

      <div className="vc-bar">
        <span>{pending.length ? `${pending.length} waiting for you` : "All reviewed"} · {Object.values(note.decisions).filter((d) => d.status === "applied").length} applied</span>
        <button className="btn primary" disabled={!eligible.length || busy != null} onClick={approveAll} title="Approves only what you clearly stated and isn't ambiguous. Ratings, scores and review text always need your own approval.">
          Approve all eligible ({eligible.length})
        </button>
      </div>

      {a.unresolved.length > 0 && (
        <section className="vc-unresolved">
          <h3>Needs you</h3>
          <ul>{a.unresolved.map((u, i) => <li key={i}><q>{u.heard}</q> {u.why}{u.choices && <small> Options: {u.choices.map((c) => c.label).join(" · ")}</small>}</li>)}</ul>
        </section>
      )}

      {stated.length > 0 && (
        <section>
          <h3 className="vc-group">What you said <small>updates you stated</small></h3>
          <div className="vc-cards">{stated.map((s) => <Card key={s.id} s={s} d={note.decisions[s.id]} busy={busy === s.id} act={act} unresolved={a.unresolved} />)}</div>
        </section>
      )}
      {suggested.length > 0 && (
        <section>
          <h3 className="vc-group">Suggestions <small>inferred from your wording: check before approving</small></h3>
          <div className="vc-cards">{suggested.map((s) => <Card key={s.id} s={s} d={note.decisions[s.id]} busy={busy === s.id} act={act} unresolved={a.unresolved} />)}</div>
        </section>
      )}
      {!a.suggestions.length && <p className="vc-muted">No updates found in this note. It&apos;s kept in your voice history and is searchable.</p>}

      <section className="vc-transcript">
        <header>
          <h3>Transcript</h3>
          {!editing && <button className="btn small" onClick={() => setEditing(true)}>Edit</button>}
        </header>
        {editing ? (
          <>
            <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={8} />
            <div className="vc-actions">
              <button className="btn ghost" onClick={() => { setEditing(false); setDraft(note.transcript); }}>Cancel</button>
              <button className="btn primary" disabled={busy === "t"} onClick={saveTranscript}>Save transcript</button>
            </div>
            <p className="vc-fine">Saving works the suggestions out again. What you already approved or dismissed stays as it is.</p>
          </>
        ) : (
          <p className="vc-transcript-text">{note.transcript || <span className="vc-muted">(no transcript)</span>}</p>
        )}
        {note.audio && (
          <div className="vc-audio">
            <audio controls preload="none" src={note.audio.url} />
            <button className="btn small ghost" onClick={() => remove("audio")}>Delete audio</button>
          </div>
        )}
      </section>
      <p className="vc-foot">
        <Link className="btn small ghost" href="/voice">All voice notes</Link>
        <button className="btn small danger" onClick={() => remove()}>Delete recording</button>
      </p>
    </div>
  );
}

function Card({ s, d, busy, act, unresolved }: { s: Suggestion; d?: Decision; busy: boolean; act: (s: Suggestion, a: "apply" | "dismiss", e?: Record<string, unknown>) => void; unresolved: VoiceNote["analysis"]["unresolved"] }) {
  const data = s.data as Record<string, unknown>;
  const choices = (data.choices as number[] | undefined) ?? [];
  const [stars, setStars] = useState<number | null>((data.stars as number | null) ?? null);
  const items = (data.items as { criterion: string; label: string; quotes: string[]; sentiment: string; suggested: number | null; explicit: boolean; spoken: string | null; previous: number | null }[] | undefined) ?? [];
  const [scores, setScores] = useState<Record<string, number | null>>(Object.fromEntries(items.map((i) => [i.criterion, i.suggested])));
  const [comments, setComments] = useState<Record<string, string>>({});
  const [text, setText] = useState(s.quote);
  const [sections, setSections] = useState<ReviewSections | null>((data.sections as ReviewSections) ?? null);
  const ambiguous = unresolved.find((u) => u.choices?.some((c) => c.mediaId === s.mediaId) && u.choices.length > 1);
  const [pick, setPick] = useState<number | undefined>(undefined);
  const needsPick = Boolean(ambiguous) && pick == null;
  const textKinds = ["memory.add", "lore.note", "character.note", "journal.recap"];

  const edits = (): Record<string, unknown> => {
    const e: Record<string, unknown> = {};
    if (s.kind === "rating.overall" && stars != null) e.stars = stars;
    if (s.kind === "criteria.scores") (e.scores = scores), (e.comments = comments);
    if (s.kind === "review.text" && sections) e.sections = sections;
    if (textKinds.includes(s.kind) && text !== s.quote) e.text = text;
    if (pick != null) e.mediaId = pick;
    return e;
  };

  return (
    <article className={`vc-card k-${s.kind.split(".")[0]}${d ? ` done ${d.status}` : ""}`}>
      <header>
        <span className={`vc-tag ${s.certainty}`}>{s.certainty === "stated" ? "You said" : "Suggested"}</span>
        <span className="vc-kind">{KIND_LABEL[s.kind]}</span>
        {s.title && <b className="vc-card-title">{s.title}</b>}
      </header>
      <p className="vc-label">{s.label}</p>
      {s.quote && s.kind !== "review.text" && !textKinds.includes(s.kind) && <blockquote>“{s.quote}”</blockquote>}

      {!d && ambiguous && (
        <label className="vc-field">Which one did you mean?
          <select value={pick ?? ""} onChange={(e) => setPick(Number(e.target.value) || undefined)}>
            <option value="">Choose…</option>
            {ambiguous.choices!.filter((c) => c.mediaId).map((c) => <option key={c.mediaId} value={c.mediaId}>{c.label}</option>)}
          </select>
        </label>
      )}

      {!d && s.kind === "rating.overall" && (
        <div className="vc-rating">
          {data.stars == null ? (
            <div className="vc-choices" role="radiogroup" aria-label="Rating to save">
              {(choices.length ? choices : [1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5]).map((c) => (
                <button key={c} role="radio" aria-checked={stars === c} className={`vc-mode${stars === c ? " on" : ""}`} onClick={() => setStars(c)}>{c}★</button>
              ))}
            </div>
          ) : (
            <span className="vc-stars" style={{ ["--v" as string]: String(data.stars) }}>{String(data.stars)}★</span>
          )}
        </div>
      )}

      {!d && s.kind === "criteria.scores" && (
        <div className="vc-crit">
          {items.map((i) => {
            const v = scores[i.criterion];
            const off = v == null;
            return (
              <div key={i.criterion} className={`vc-crit-row${off ? " off" : ""}`}>
                <div className="vc-crit-head">
                  <b>{i.label}</b>
                  <span className={`vc-sent ${i.sentiment}`}>{i.explicit ? `you said ${i.spoken}` : i.sentiment}</span>
                  {i.previous != null && <small>before: {i.previous}★</small>}
                  <label className="vc-check small"><input type="checkbox" checked={!off} onChange={(e) => setScores((x) => ({ ...x, [i.criterion]: e.target.checked ? (i.suggested ?? 3) : null }))} /> include</label>
                </div>
                {!off && (
                  <div className="vc-slider">
                    <input type="range" min={0.5} max={5} step={0.5} value={v ?? 3} onChange={(e) => setScores((x) => ({ ...x, [i.criterion]: Number(e.target.value) }))} aria-label={`${i.label} score`} />
                    <output>{v}★</output>
                  </div>
                )}
                <blockquote>{i.quotes.map((q) => `“${q}”`).join(" ")}</blockquote>
                {!off && <input className="vc-comment" placeholder="Comment (optional)" value={comments[i.criterion] ?? ""} onChange={(e) => setComments((x) => ({ ...x, [i.criterion]: e.target.value }))} maxLength={500} />}
              </div>
            );
          })}
          {!items.some((i) => i.explicit) && <p className="vc-fine">These scores are guesses from your wording, not numbers you said. Adjust or exclude any of them.</p>}
        </div>
      )}

      {!d && s.kind === "review.text" && sections && (
        <div className="vc-sections">
          {(["summary", "strengths", "weaknesses"] as const).map((k) => sections[k].length > 0 && (
            <SectionEdit key={k} label={k === "summary" ? "Summary" : k === "strengths" ? "Strengths" : "Weaknesses"} items={sections[k]} onChange={(v) => setSections({ ...sections, [k]: v })} />
          ))}
          {Object.entries(sections.aspects).map(([k, v]) => (
            <SectionEdit key={k} label={ASPECT_LABEL[k] ?? k} items={v} onChange={(nv) => setSections({ ...sections, aspects: { ...sections.aspects, [k]: nv } })} />
          ))}
          <p className="vc-fine">Your own sentences, grouped. Nothing was reworded. Remove lines you don&apos;t want; it&apos;s added below your existing review.</p>
        </div>
      )}

      {!d && textKinds.includes(s.kind) && (
        <textarea className="vc-text" value={s.kind === "journal.recap" && text === s.quote ? "" : text} placeholder={s.kind === "journal.recap" ? "Leave empty to use the whole transcript" : ""} onChange={(e) => setText(e.target.value)} rows={s.kind === "journal.recap" ? 4 : 2} />
      )}

      <footer>
        {d ? (
          <span className={`vc-done ${d.status}`}>{d.status === "applied" ? "✓ " : ""}{d.message} {d.href && d.status === "applied" && <Link href={d.href}>Open</Link>}</span>
        ) : (
          <>
            <button className="btn small ghost" disabled={busy} onClick={() => act(s, "dismiss")}>Dismiss</button>
            <button className="btn small primary" disabled={busy || needsPick || (s.kind === "rating.overall" && stars == null)} onClick={() => act(s, "apply", edits())}>
              {s.kind === "recommend.ask" ? "Ask" : "Approve"}
            </button>
          </>
        )}
      </footer>
    </article>
  );
}

function SectionEdit({ label, items, onChange }: { label: string; items: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="vc-sec">
      <b>{label}</b>
      <ul>
        {items.map((q, i) => (
          <li key={i}>
            <span>{q}</span>
            <button className="btn tiny ghost" aria-label={`Remove from ${label}`} onClick={() => onChange(items.filter((_, j) => j !== i))}>✕</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
