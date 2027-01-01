"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { useAction } from "@/components/useAction";
import { useToast } from "@/components/Toasts";
import type { SubjectCard } from "@/lib/s4/contracts";
import type { CategoryView, NomineeStatus, ceremonyView } from "@/lib/s4/depth/awards";
import { SubjectChip, SubjectPicker } from "./ui";

type View = ReturnType<typeof ceremonyView>;
const STATUS_LABEL: Record<NomineeStatus, string> = { nominee: "Nominee", shortlist: "Shortlist", winner: "Winner", honorable: "Honourable mention" };

export function NewCeremony({ suggestedYear, currentYear }: { suggestedYear: number; currentYear?: number }) {
  const [mode, setMode] = useState<"year" | "custom">("year");
  const [year, setYear] = useState(String(suggestedYear));
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [name, setName] = useState("");
  const { busy, run } = useAction();
  const router = useRouter();
  return (
    <form
      className="panel dp-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const args = mode === "year" ? { year: Number(year), ...(name ? { name } : {}) } : { fromDay: from, toDay: to, ...(name ? { name } : {}) };
        const r = await run(() => eco<{ id: number }>("awards.create", args), { ok: "Ceremony created with the default categories." });
        if (r) router.push(`/awards/${r.id}`);
      }}
    >
      <h2>New ceremony</h2>
      <div className="chips" role="group" aria-label="Period">
        <button type="button" className="chip" aria-pressed={mode === "year"} onClick={() => setMode("year")}>A year</button>
        <button type="button" className="chip" aria-pressed={mode === "custom"} onClick={() => setMode("custom")}>Custom period</button>
      </div>
      {mode === "year" ? (
        <label className="field"><span>Year</span><input className="input" inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value.replace(/\D/g, "").slice(0, 4))} aria-describedby="nc-year-hint" /><small id="nc-year-hint" className="muted dp-small">{currentYear != null && suggestedYear < currentYear ? `Suggested: ${suggestedYear}, the year that just ended. Type any year.` : "Type any year."}</small></label>
      ) : (
        <div className="dp-row">
          <label className="field"><span>From</span><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} required /></label>
          <label className="field"><span>To</span><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} required /></label>
        </div>
      )}
      <label className="field"><span>Name (optional)</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Specular Awards …" /></label>
      <div><button className="btn primary small" disabled={busy}>Create</button></div>
    </form>
  );
}

export function Ceremony({ v }: { v: View }) {
  const router = useRouter();
  const { busy, run } = useAction();
  const [confirmReopen, setConfirmReopen] = useState(false);
  const [newCat, setNewCat] = useState("");
  const [newSubject, setNewSubject] = useState<"media" | "character" | "moment" | "franchise">("media");
  const final = v.status === "final";
  const refresh = () => router.refresh();
  return (
    <div className="stack loose">
      <section className="panel dp-section dp-aw-head">
        <div>
          <p className="dp-small muted">{v.fromDay} → {v.toDay}</p>
          {final ? <p><span className="pill">Final · archived {v.finalizedAt?.slice(0, 10)}</span> Results are read-only.</p> : <p className="dp-small muted">Draft. Nominate, compare and choose winners yourself — nothing is picked for you.</p>}
        </div>
        <div className="toolbar">
          {!final && <button type="button" className="btn primary small" disabled={busy} onClick={() => void run(() => eco("awards.finalize", { id: v.id }), { ok: "Finalized and archived." }).then((r) => r && refresh())}>Finalize &amp; archive</button>}
          {final && !confirmReopen && <button type="button" className="btn small" onClick={() => setConfirmReopen(true)}>Reopen…</button>}
          {final && confirmReopen && (
            <span className="dp-row" role="alert">
              <span className="dp-small">Reopening lets you change archived results.</span>
              <button type="button" className="btn small danger" onClick={() => void run(() => eco("awards.reopen", { id: v.id, confirm: true }), { ok: "Reopened." }).then((r) => r && (setConfirmReopen(false), refresh()))}>Reopen</button>
              <button type="button" className="btn ghost small" onClick={() => setConfirmReopen(false)}>Keep archived</button>
            </span>
          )}
          {v.year && <Link className="btn ghost small" href={`/wrapped?year=${v.year}`}>Wrapped {v.year}</Link>}
        </div>
      </section>
      <nav className="chips dp-aw-index" aria-label="Categories">
        {v.categories.map((c) => <a key={c.id} className="chip" href={`#cat-${c.id}`}>{c.name}{c.winner ? " ✓" : ""}</a>)}
      </nav>
      {v.categories.map((c) => <Category key={c.id} c={c} final={final} onChange={refresh} />)}
      {!final && (
        <form className="panel dp-form" onSubmit={(e) => { e.preventDefault(); void run(() => eco("awards.category.add", { ceremonyId: v.id, name: newCat, subject: newSubject }), { ok: "Category added." }).then((r) => r && (setNewCat(""), refresh())); }}>
          <h2>Add a category</h2>
          <div className="dp-row">
            <label className="field grow"><span>Name</span><input className="input" value={newCat} onChange={(e) => setNewCat(e.target.value)} maxLength={80} required placeholder="Best Opening, Comfort Watch…" /></label>
            <label className="field"><span>For</span><select className="select" value={newSubject} onChange={(e) => setNewSubject(e.target.value as typeof newSubject)}><option value="media">Titles</option><option value="character">Characters</option><option value="moment">Moments</option><option value="franchise">Franchises</option></select></label>
          </div>
          <div><button className="btn small" disabled={busy}>Add</button></div>
        </form>
      )}
      {!final && (
        <p><button type="button" className="btn ghost small danger" onClick={() => void run(() => eco("awards.delete", { id: v.id }), { ok: "Ceremony deleted." }).then((r) => r && router.push("/awards"))}>Delete this draft ceremony</button></p>
      )}
    </div>
  );
}

function Category({ c, final, onChange }: { c: CategoryView; final: boolean; onChange: () => void }) {
  const { busy, run } = useAction();
  const toast = useToast();
  const [sugs, setSugs] = useState<{ reason: string; rating: number | null; card: SubjectCard }[] | null>(null);
  const [adding, setAdding] = useState(false);
  const loadSugs = async () => setSugs((await run(() => eco<typeof sugs>("awards.suggestions", { categoryId: c.id }))) ?? []);
  const status = async (id: number, s: NomineeStatus) => {
    const r = await run(() => eco<{ before: { id: number; status: NomineeStatus }[] }>("awards.status", { id, status: s }));
    if (!r) return;
    onChange();
    toast.push("ok", s === "winner" ? "Winner chosen." : `Marked as ${STATUS_LABEL[s].toLowerCase()}.`, { label: "Undo", run: () => void eco("awards.statusRestore", { before: r.before }).then(onChange) });
  };
  const vote = (left: number, right: number, result: "left" | "right" | "tie" | "skip") => void run(() => eco("awards.vote", { categoryId: c.id, left, right, result })).then((r) => r && onChange());
  const pickable = c.subject === "media" || c.subject === "character";
  return (
    <section id={`cat-${c.id}`} className="panel dp-section dp-aw-cat" aria-labelledby={`ch-${c.id}`}>
      <header className="dp-row">
        <h2 id={`ch-${c.id}`}>{c.name}</h2>
        {c.winner ? <span className="pill dp-win">Winner: {c.winner.card.title}</span> : <span className="muted dp-small">{final ? "No winner chosen" : "No winner yet"}</span>}
      </header>
      {c.nominees.length === 0 ? <p className="muted">No nominees yet.</p> : (
        <ul className="dp-list">
          {c.nominees.map((n) => (
            <li key={n.id} className={`dp-nom ${n.status}`}>
              <SubjectChip card={n.card} size="s">
                <span className="pill">{STATUS_LABEL[n.status]}</span>
                {n.voteRating != null && <span className="muted dp-small">votes {n.votes} · {n.voteRating}</span>}
                {!final && (
                  <>
                    <label className="visually-hidden" htmlFor={`st-${n.id}`}>Status for {n.card.title}</label>
                    <select id={`st-${n.id}`} className="select small" value={n.status} disabled={busy} onChange={(e) => status(n.id, e.target.value as NomineeStatus)}>
                      {(Object.keys(STATUS_LABEL) as NomineeStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
                    </select>
                    <button type="button" className="btn ghost small" aria-label={`Remove ${n.card.title}`} onClick={() => void run(() => eco("awards.unnominate", { id: n.id }), { ok: "Removed.", onUndone: onChange }).then((x) => x && onChange())}>✕</button>
                  </>
                )}
              </SubjectChip>
            </li>
          ))}
        </ul>
      )}

      {!final && c.pair && (
        <div className="dp-vote" role="group" aria-label={`Which is better for ${c.name}?`}>
          <p className="dp-small muted">Which deserves it more? Votes help you decide — they never choose the winner.</p>
          <div className="dp-vote-pair">
            <button type="button" className="dp-vote-side" disabled={busy} onClick={() => vote(c.pair![0].id, c.pair![1].id, "left")}>{c.pair[0].title}</button>
            <span className="muted" aria-hidden="true">vs</span>
            <button type="button" className="dp-vote-side" disabled={busy} onClick={() => vote(c.pair![0].id, c.pair![1].id, "right")}>{c.pair[1].title}</button>
          </div>
          <div className="toolbar">
            <button type="button" className="btn ghost small" disabled={busy} onClick={() => vote(c.pair![0].id, c.pair![1].id, "tie")}>Tie</button>
            {c.voteCount > 0 && <button type="button" className="btn ghost small" disabled={busy} onClick={() => void run(() => eco("awards.undoVote", { categoryId: c.id }), { ok: "Last vote undone." }).then((r) => r && onChange())}>Undo last vote</button>}
          </div>
        </div>
      )}

      {c.bracket.length > 0 && c.voteCount > 0 && (
        <details className="dp-bracket-wrap">
          <summary>Bracket (from your votes)</summary>
          <div className="dp-bracket" role="list">
            {c.bracket.map((round, i) => (
              <ol key={i} className="dp-round" aria-label={`Round ${i + 1}`}>
                {round.map((m, j) => (
                  <li key={j} className="dp-match">
                    {[m.a, m.b].map((s, k) => <span key={k} className={s && m.winner === s.id ? "won" : ""}>{s ? s.title : "bye"}</span>)}
                  </li>
                ))}
              </ol>
            ))}
          </div>
        </details>
      )}

      {!final && (
        <div className="toolbar">
          <button type="button" className="btn small" disabled={busy} onClick={loadSugs}>Suggestions from this period</button>
          {pickable && <button type="button" className="btn ghost small" onClick={() => setAdding((a) => !a)}>Nominate something else</button>}
        </div>
      )}
      {sugs && (
        sugs.length === 0 ? <p className="muted dp-small">Nothing in your records for this period fits this category.</p> : (
          <ul className="dp-list">
            {sugs.map((s) => (
              <li key={`${s.card.subject}:${s.card.id}`}>
                <SubjectChip card={s.card} size="s">
                  <span className="muted dp-small">{s.reason}{s.rating != null ? ` · ${s.rating}★` : ""}</span>
                  <button type="button" className="btn small" disabled={busy} onClick={() => void run(() => eco("awards.nominate", { categoryId: c.id, subject: s.card.subject, subjectId: s.card.id }), { ok: `Nominated ${s.card.title}.` }).then((r) => r && (setSugs((x) => x?.filter((y) => y !== s) ?? null), onChange()))}>Nominate</button>
                </SubjectChip>
              </li>
            ))}
          </ul>
        )
      )}
      {adding && pickable && (
        <SubjectPicker subjects={[c.subject as "media" | "character"]} onPick={(s) => void run(() => eco("awards.nominate", { categoryId: c.id, subject: s.subject, subjectId: s.id }), { ok: `Nominated ${s.title}.` }).then((r) => r && (setAdding(false), onChange()))} />
      )}
    </section>
  );
}
