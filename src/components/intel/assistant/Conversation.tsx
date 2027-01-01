"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, posterSrc } from "@/lib/client/api";
import { eco } from "@/lib/client/eco";
import type { Answer, AnswerCard, AskContext, ProposalOffer } from "@/lib/intel/assistant/types";
import type { Proposal } from "@/lib/intel/assistant/proposals";

type Turn = { id: number; question: string; answer: Answer | null; error?: string };
const STORE = "assistant.conversation";

/**
 * The Assistant conversation: answers as cards, retrieved facts marked apart from interpretation,
 * follow-up chips, and a confirmation sheet for any proposed change.
 */
export function Conversation({
  context,
  contextTitle,
  suggestions,
  initialQuestion,
  llm,
  keepConversation,
}: {
  context: AskContext;
  contextTitle: string | null;
  suggestions: string[];
  initialQuestion: string;
  llm: { on: boolean; label: string };
  keepConversation: boolean;
}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const turnsRef = useRef<Turn[]>([]);
  turnsRef.current = turns;
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<Proposal | null>(null);
  const [toast, setToast] = useState<{ text: string; href?: string; token?: string } | null>(null);
  const next = useRef(1);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const started = useRef(false);

  const send = useCallback(
    async (question: string) => {
      const text = question.trim();
      if (!text || busy) return;
      const id = next.current++;
      setTurns((t) => [...t, { id, question: text, answer: null }]);
      setQ("");
      setBusy(true);
      try {
        // The previous answered turn lets follow-ups ("what about anime?", "the second one") continue it.
        const last = [...turnsRef.current].reverse().find((t) => t.answer && t.answer.resolved && t.answer.intent !== "unknown" && t.answer.intent !== "help");
        const previous = last?.answer?.resolved;
        const { answer } = await api<{ answer: Answer }>("/api/assistant/ask", { method: "POST", body: { question: text, context: previous ? { ...context, previous } : context } });
        setTurns((t) => t.map((x) => (x.id === id ? { ...x, answer } : x)));
      } catch (e) {
        setTurns((t) => t.map((x) => (x.id === id ? { ...x, error: (e as Error).message || "Something went wrong." } : x)));
      } finally {
        setBusy(false);
        requestAnimationFrame(() => endRef.current?.scrollIntoView({ block: "end", behavior: "smooth" }));
      }
    },
    [busy, context],
  );

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (keepConversation) {
      try {
        const saved = JSON.parse(sessionStorage.getItem(STORE) ?? "[]") as Turn[];
        if (Array.isArray(saved) && saved.length) {
          setTurns(saved);
          next.current = Math.max(...saved.map((t) => t.id)) + 1;
        }
      } catch {}
    } else sessionStorage.removeItem(STORE);
    if (initialQuestion) void send(initialQuestion);
    else inputRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (keepConversation) sessionStorage.setItem(STORE, JSON.stringify(turns.filter((t) => t.answer).slice(-20)));
  }, [turns, keepConversation]);

  const offer = async (o: ProposalOffer) => {
    try {
      setSheet(await eco<Proposal>("assistant.propose", { action: o.action, args: o.args }));
    } catch (e) {
      setToast({ text: (e as Error).message });
    }
  };
  const confirm = async () => {
    if (!sheet) return;
    try {
      const p = await eco<Proposal>("assistant.apply", { token: sheet.token, confirm: true });
      setSheet(null);
      setToast({ text: p.result?.message ?? "Done.", href: p.result?.href, token: p.result?.undo ? p.token : undefined });
    } catch (e) {
      setToast({ text: (e as Error).message });
      setSheet(null);
    }
  };
  const cancelSheet = async () => {
    if (sheet) await eco("assistant.decline", { token: sheet.token }).catch(() => {});
    setSheet(null);
  };
  const undo = async (token: string) => {
    try {
      await eco("assistant.undo", { token });
      setToast({ text: "Undone." });
    } catch (e) {
      setToast({ text: (e as Error).message });
    }
  };

  return (
    <div className="as-layout">
      <section className="as-convo" aria-label="Conversation">
        {contextTitle && (
          <p className="as-context">
            Asking about <b>{contextTitle}</b>: “this” means this title.
          </p>
        )}
        {!turns.length && (
          <div className="as-empty">
            <h2>What would you like to know?</h2>
            <p className="muted">For example:</p>
            <div className="chips">
              {suggestions.map((s) => (
                <button key={s} type="button" className="chip" onClick={() => send(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        <ol className="as-turns">
          {turns.map((t) => (
            <li key={t.id} className="as-turn">
              <p className="as-q">{t.question}</p>
              {t.error ? <p className="as-error" role="alert">{t.error}</p> : t.answer ? <AnswerView a={t.answer} onFollow={send} onOffer={offer} /> : <p className="as-thinking" aria-live="polite">Looking through your records…</p>}
            </li>
          ))}
        </ol>
        <div ref={endRef} />
        <form
          className="as-composer"
          onSubmit={(e) => {
            e.preventDefault();
            void send(q);
          }}
        >
          <label className="visually-hidden" htmlFor="as-input">
            Ask the Assistant
          </label>
          <input id="as-input" ref={inputRef} className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask about your library…" maxLength={500} autoComplete="off" enterKeyHint="send" />
          <button className="btn primary" type="submit" disabled={busy || !q.trim()}>
            Ask
          </button>
        </form>
      </section>
      <aside className="as-side stack">
        <section className="panel as-privacy">
          <header>
            <h2>How this works</h2>
          </header>
          <p className={`as-llm ${llm.on ? "on" : "off"}`}>{llm.label}</p>
          <ul className="as-rules">
            <li>Answers are built from your own records on this server, the same way every time.</li>
            <li>
              <b>From your records</b> marks facts; <i>Interpretation</i> marks suggestions and comparisons.
            </li>
            <li>It says when there isn&apos;t enough data instead of guessing.</li>
            <li>The Spoiler Shield applies: nothing beyond where you&apos;ve got to.</li>
            <li>It can only suggest adding to your queue, a plan or a list, with a preview you confirm. It never deletes, rates, changes progress, buys, renews or cancels.</li>
            <li>{keepConversation ? "This conversation is kept in this browser tab until you close it." : "This conversation isn't saved anywhere."}</li>
          </ul>
          <Link className="hint" href="/studio/settings#assistant">
            Assistant settings
          </Link>
        </section>
      </aside>
      {sheet && <ConfirmSheet p={sheet} onConfirm={confirm} onCancel={cancelSheet} />}
      {toast && (
        <div className="as-toast" role="status">
          <span>{toast.text}</span>
          {toast.href && (
            <Link href={toast.href} className="btn small ghost">
              Open
            </Link>
          )}
          {toast.token && (
            <button type="button" className="btn small" onClick={() => undo(toast.token!)}>
              Undo
            </button>
          )}
          <button type="button" className="btn small ghost" aria-label="Dismiss" onClick={() => setToast(null)}>
            ✕
          </button>
        </div>
      )}
    </div>
  );
}

function SaveComparison({ ids }: { ids: number[] }) {
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  return (
    <button
      type="button"
      className="btn small ghost"
      disabled={state === "saving" || state === "saved"}
      onClick={() => {
        setState("saving");
        eco("savedCompare.save", { mediaIds: ids }).then(() => setState("saved"), () => setState("error"));
      }}
    >
      {state === "saved" ? "Comparison saved" : state === "error" ? "Couldn't save — retry" : "Save comparison"}
    </button>
  );
}

function AnswerView({ a, onFollow, onOffer }: { a: Answer; onFollow: (q: string) => void; onOffer: (o: ProposalOffer) => void }) {
  const compare = a.intent === "decide" && a.state === "ok" && (a.resolved?.mediaIds.length ?? 0) >= 2 ? a.resolved!.mediaIds.slice(0, 6) : null;
  return (
    <article className={`as-answer state-${a.state}`}>
      <p className="as-understood">
        <span>Understood as:</span> {a.understood}
        {a.routing === "llm-routed" && <span className="as-tag">routed by external model</span>}
      </p>
      <div className="as-retrieved">
        <span className="as-label">{a.state === "unknown" ? "Can't answer" : a.state === "ok" ? "From your records" : "Not enough data"}</span>
        <p className="as-text">{a.text}</p>
      </div>
      {a.interpretation && (
        <div className="as-interp">
          <span className="as-label">Interpretation</span>
          <p>{a.interpretation}</p>
        </div>
      )}
      {!!a.spoilersHidden && <p className="hint as-shield">{a.spoilersHidden} hidden by the Spoiler Shield (beyond where you&apos;ve got to).</p>}
      {!!a.cards.length && (
        <ul className="as-cards">
          {a.cards.map((c) => (
            <CardView key={c.key} c={c} />
          ))}
        </ul>
      )}
      {!!a.stats.length && (
        <dl className="as-stats">
          {a.stats.map((s) => (
            <div key={s.label}>
              <dt>{s.label}</dt>
              <dd>
                {s.value}
                {s.basis === "estimated" && <span className="as-basis"> estimated</span>}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {!!a.evidence.length && (
        <details className="as-evidence">
          <summary>Evidence ({a.evidence.length})</summary>
          <ul>
            {a.evidence.map((e, i) => (
              <li key={i}>{e.href ? <Link href={e.href}>{e.text}</Link> : e.text}</li>
            ))}
          </ul>
        </details>
      )}
      {(!!a.offers.length || !!a.links.length || compare) && (
        <div className="toolbar as-actions">
          {compare && <SaveComparison ids={compare} />}
          {a.offers.map((o) => (
            <button key={o.label} type="button" className="btn small" onClick={() => onOffer(o)}>
              {o.label}…
            </button>
          ))}
          {a.links.map((l) => (
            <Link key={l.href} className="btn small ghost" href={l.href}>
              {l.label}
            </Link>
          ))}
        </div>
      )}
      {!!a.followUps.length && (
        <div className="chips as-follow" aria-label="Follow-up questions">
          {a.followUps.map((f) => (
            <button key={f} type="button" className="chip" onClick={() => onFollow(f)}>
              {f}
            </button>
          ))}
        </div>
      )}
    </article>
  );
}

function CardView({ c }: { c: AnswerCard }) {
  const img = c.posterUrl ? posterSrc(c.posterUrl) : null;
  const body = (
    <>
      <span className="as-poster">{img ? <img src={img} alt="" loading="lazy" /> : <span aria-hidden="true">{c.title.slice(0, 1)}</span>}</span>
      <span className="as-card-body">
        <b>{c.title}</b>
        {c.line && <small>{c.line}</small>}
        {c.reasons.slice(0, 3).map((r, i) => (
          <small key={i} className="as-reason">
            {r.text}
          </small>
        ))}
      </span>
    </>
  );
  return <li className="as-card">{c.href ? <Link href={c.href}>{body}</Link> : <div>{body}</div>}</li>;
}

function ConfirmSheet({ p, onConfirm, onCancel }: { p: Proposal; onConfirm: () => void; onCancel: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog ref={ref} className="as-sheet" aria-labelledby="as-sheet-h" onCancel={(e) => (e.preventDefault(), onCancel())}>
      <h2 id="as-sheet-h">{p.summary}?</h2>
      <p className="muted">Exactly what will change:</p>
      <ul className="as-preview">
        {p.preview.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      <div className="toolbar">
        <button type="button" className="btn primary" onClick={onConfirm} autoFocus>
          Confirm
        </button>
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </dialog>
  );
}
