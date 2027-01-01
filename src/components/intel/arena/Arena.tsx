"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { eco } from "@/lib/client/eco";
import { posterSrc } from "@/lib/client/api";
import { useToast } from "@/components/Toasts";
import type { ApplyPreview, ApplyUndo, ArenaStandingX, ArenaView } from "@/lib/intel/arena";

type Result = "left" | "right" | "tie" | "skip";
type History = { id: number; scope: string; result: Result; at: string; undone: boolean; left: string; right: string }[];
export interface ArenaPageData {
  view: ArenaView;
  scopes: { value: string; label: string }[];
  boards: { id: number; name: string; mode: "tiers" | "top" }[];
  history: History;
}
const SUBJECTS: { key: ArenaView["subject"]; label: string }[] = [
  { key: "media", label: "Titles" },
  { key: "character", label: "Characters" },
  { key: "segment", label: "Seasons" },
  { key: "episode", label: "Episodes" },
  { key: "arc", label: "Arcs" },
  { key: "unit", label: "Chapters & issues" },
  { key: "franchise", label: "Franchises" },
  // Sprint 04: only what the Spoiler Shield reveals to you is offered.
  { key: "story_part", label: "Sagas & arcs" },
  { key: "moment", label: "Moments" },
  { key: "lore", label: "Factions & places" },
];
const RESULT_TEXT: Record<Result, string> = { left: "picked left", right: "picked right", tie: "tie", skip: "skipped" };

/** Head-to-head ranking. Writes only arena_match (and a board, on an explicit, previewed apply). */
export function Arena({ initial }: { initial: ArenaPageData }) {
  const [d, setD] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<{ left: number; right: number } | null>(null);
  const toast = useToast();
  const { view } = d;

  const reload = useCallback(async (subject: string, scope: string) => {
    setBusy(true);
    try {
      setD(await eco<ArenaPageData>("arena.page", { subject, scope }));
      const u = new URL(window.location.href);
      u.searchParams.set("subject", subject);
      u.searchParams.set("scope", scope);
      window.history.replaceState(null, "", u.toString());
    } catch (e) {
      toast.push("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [toast]);

  const refreshHistory = useCallback(async (v: ArenaView) => {
    try {
      const history = await eco<History>("arena.history", { subject: v.subject, scope: null });
      setD((x) => ({ ...x, view: v, history: history.slice(0, 20) }));
    } catch {
      setD((x) => ({ ...x, view: v }));
    }
  }, []);

  const choose = useCallback(async (result: Result, pair?: { left: number; right: number }) => {
    const p = pair ?? (view.pair ? { left: view.pair[0].id, right: view.pair[1].id } : null);
    if (!p || busy) return;
    setBusy(true);
    try {
      const r = await eco<{ id: number; view: ArenaView }>("arena.match", { subject: view.subject, scope: view.scope, left: p.left, right: p.right, result });
      setLast(p);
      await refreshHistory(r.view);
    } catch (e) {
      toast.push("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [view, busy, toast, refreshHistory]);

  const undo = useCallback(async (id?: number) => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await eco<{ id: number; view: ArenaView }>("arena.undo", { subject: view.subject, scope: view.scope, ...(id ? { id } : {}) });
      await refreshHistory(r.view);
      toast.push("info", "Comparison undone.", {
        label: "Redo",
        run: () => {
          eco<{ view: ArenaView }>("arena.redo", { subject: view.subject, scope: view.scope, id: r.id }).then((x) => refreshHistory(x.view)).catch((e) => toast.push("error", (e as Error).message));
        },
      });
    } catch (e) {
      toast.push("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [view, busy, toast, refreshHistory]);

  // "Compare again": show the last pair once more, to record a fresh judgement.
  const [again, setAgain] = useState(false);
  const shown = again && last ? pairFrom(view, last) : view.pair;
  const vote = (r: Result) => {
    if (again && last) {
      setAgain(false);
      void choose(r, last);
    } else void choose(r);
  };

  const keyRef = useRef(vote);
  keyRef.current = vote;
  const undoRef = useRef(undo);
  undoRef.current = undo;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "arrowleft" || k === "a") keyRef.current("left");
      else if (k === "arrowright" || k === "d") keyRef.current("right");
      else if (k === "arrowdown" || k === "t") keyRef.current("tie");
      else if (k === "s") keyRef.current("skip");
      else if (k === "u" || k === "backspace") void undoRef.current();
      else if (k === "r") setAgain(true);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="ar">
      <div className="ar-filters">
        <nav className="chips" aria-label="What to rank">
          {SUBJECTS.map((s) => (
            <button key={s.key} type="button" className="chip" aria-pressed={view.subject === s.key} onClick={() => reload(s.key, "all")}>
              {s.label}
            </button>
          ))}
        </nav>
        <label className="ar-scope">
          <span className="tx-sr">Filter</span>
          <select className="select small" value={view.scope} onChange={(e) => reload(view.subject, e.target.value)} aria-label="Filter">
            {d.scopes.map((s) => (
              <option key={s.value} value={s.value}>{s.label}</option>
            ))}
          </select>
        </label>
      </div>

      {shown ? (
        <section className="ar-duel" aria-label="Which do you prefer?">
          <h2 className="ar-q display">Which do you prefer?{again ? <span className="hint"> (comparing again)</span> : null}</h2>
          <div className="ar-pair">
            <Side e={shown[0]} side="left" disabled={busy} onPick={() => vote("left")} />
            <span className="ar-vs" aria-hidden="true">vs</span>
            <Side e={shown[1]} side="right" disabled={busy} onPick={() => vote("right")} />
          </div>
          <div className="ar-controls" role="group" aria-label="Other choices">
            <button type="button" className="btn" disabled={busy} onClick={() => vote("tie")}>Tie <kbd>↓</kbd></button>
            <button type="button" className="btn" disabled={busy} onClick={() => vote("skip")}>Skip <kbd>S</kbd></button>
            <button type="button" className="btn" disabled={busy || !view.lastMatch} onClick={() => undo()}>Undo <kbd>U</kbd></button>
            <button type="button" className="btn" disabled={busy || !last} onClick={() => setAgain(true)}>Compare again <kbd>R</kbd></button>
          </div>
          {view.lastMatch ? (
            <p className="hint ar-last" aria-live="polite">Last: {view.lastMatch.left} vs {view.lastMatch.right}, {RESULT_TEXT[view.lastMatch.result]}.</p>
          ) : null}
          <p className="hint ar-keys">Keys: ← / A left · → / D right · ↓ / T tie · S skip · U undo · R compare again</p>
        </section>
      ) : (
        <div className="empty-state">
          <b>Not enough to compare</b>
          <p>
            {view.pool === 0
              ? "Nothing here you've experienced yet. Only things you've finished or watched are offered, so nothing is spoiled."
              : "You need at least two things here you've experienced."}
          </p>
        </div>
      )}

      <div className="ar-grid">
        <Standings view={view} />
        <div className="stack">
          <ApplyPanel view={view} boards={d.boards} onDone={() => reload(view.subject, view.scope)} />
          <section className="ar-card" aria-labelledby="ar-hist">
            <h2 id="ar-hist" className="display">History</h2>
            {d.history.length ? (
              <ol className="ar-history">
                {d.history.map((h) => (
                  <li key={h.id} className={h.undone ? "is-undone" : undefined}>
                    <span>
                      <b className={h.result === "left" ? "won" : undefined}>{h.left}</b> vs <b className={h.result === "right" ? "won" : undefined}>{h.right}</b>
                      <span className="hint"> · {RESULT_TEXT[h.result]}{h.undone ? " · undone" : ""}</span>
                    </span>
                    {!h.undone ? (
                      <button type="button" className="btn ghost small" disabled={busy} onClick={() => undo(h.id)} aria-label={`Undo ${h.left} vs ${h.right}`}>Undo</button>
                    ) : null}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="hint">No comparisons yet.</p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function pairFrom(view: ArenaView, last: { left: number; right: number }): ArenaView["pair"] {
  // The last pair may not be the one on screen; rebuild it from the leaderboard or the pair.
  const all = [...(view.pair ?? [])];
  const find = (id: number) => all.find((e) => e.id === id) ?? (() => {
    const s = view.standings.find((x) => x.entityId === id);
    return s ? { id, label: s.label, sub: s.sub, imageUrl: s.imageUrl ?? null, href: s.href ?? null, mediaId: null } : null;
  })();
  const a = find(last.left);
  const b = find(last.right);
  return a && b ? [a, b] : view.pair;
}

function Side({ e, side, onPick, disabled }: { e: NonNullable<ArenaView["pair"]>[number]; side: "left" | "right"; onPick: () => void; disabled: boolean }) {
  const src = posterSrc(e.imageUrl);
  return (
    <button type="button" className={`ar-side ar-${side}`} onClick={onPick} disabled={disabled} aria-label={`Prefer ${e.label}${e.sub ? ` (${e.sub})` : ""}`}>
      <span className="ar-img">
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt="" />
        ) : (
          <span aria-hidden="true">{e.label.slice(0, 1)}</span>
        )}
      </span>
      <span className="ar-label">{e.label}</span>
      {e.sub ? <span className="ar-sub">{e.sub}</span> : null}
      <kbd className="ar-kbd" aria-hidden="true">{side === "left" ? "←" : "→"}</kbd>
    </button>
  );
}

function Standings({ view }: { view: ArenaView }) {
  const rows = view.standings;
  return (
    <section className="ar-card" aria-labelledby="ar-lb">
      <h2 id="ar-lb" className="display">Leaderboard</h2>
      <p className="hint">
        {view.total} comparison{view.total === 1 ? "" : "s"} · {rows.length} ranked{view.unranked ? ` · ${view.unranked} not compared yet` : ""}. Ratings come only from your choices here, never from your stars or manual rankings. ± is a 95% range.
      </p>
      {rows.length ? (
        <ol className="ar-lb">
          {rows.map((s) => (
            <Row key={s.entityId} s={s} />
          ))}
        </ol>
      ) : (
        <p className="hint">Make a few choices to see a leaderboard.</p>
      )}
    </section>
  );
}

function Row({ s }: { s: ArenaStandingX }) {
  const mv = s.movement;
  return (
    <li className="ar-row">
      <span className={`ar-tier t-${s.tier}`} title={`Tier ${s.tier}`}>{s.tier}</span>
      <span className="ar-rank">{s.rank}</span>
      <span className="ar-name">
        {s.href ? <Link href={s.href}>{s.label}</Link> : s.label}
        {s.sub ? <span className="hint"> · {s.sub}</span> : null}
      </span>
      <span className="ar-rating" title={`${s.wins} won, ${s.losses} lost, ${s.ties} tied`}>
        {s.rating}<span className="hint"> ±{s.uncertainty}</span>
      </span>
      <span className="ar-wlt hint">{s.wins}–{s.losses}{s.ties ? `–${s.ties}` : ""}</span>
      <span className={`ar-move ${mv == null ? "" : mv > 0 ? "up" : mv < 0 ? "down" : "same"}`} aria-label={mv == null ? "new" : mv > 0 ? `up ${mv}` : mv < 0 ? `down ${-mv}` : "no change"}>
        {mv == null ? "new" : mv > 0 ? `▲${mv}` : mv < 0 ? `▼${-mv}` : "–"}
      </span>
    </li>
  );
}

function ApplyPanel({ view, boards, onDone }: { view: ArenaView; boards: ArenaPageData["boards"]; onDone: () => void }) {
  const [mode, setMode] = useState<"tiers" | "top">("tiers");
  const [target, setTarget] = useState<string>("new");
  const [name, setName] = useState("Arena ranking");
  const [preview, setPreview] = useState<ApplyPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => setPreview(null), [view.subject, view.scope, view.total, mode, target]);
  const args = { subject: view.subject, scope: view.scope, mode, boardId: target === "new" ? null : Number(target), name };
  const doPreview = async () => {
    setBusy(true);
    try {
      setPreview(await eco<ApplyPreview>("arena.applyPreview", args));
    } catch (e) {
      toast.push("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      const r = await eco<{ boardId: number; undo: ApplyUndo }>("arena.apply", { ...args, fingerprint: preview.fingerprint });
      setPreview(null);
      toast.push("ok", `Applied to “${preview.board.name}”.`, {
        label: "Undo",
        run: () => {
          eco("arena.applyUndo", r.undo).then(() => { toast.push("info", "Board put back as it was."); onDone(); }).catch((e) => toast.push("error", (e as Error).message));
        },
      });
      onDone();
    } catch (e) {
      toast.push("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!view.standings.length) return null;
  return (
    <section className="ar-card" aria-labelledby="ar-apply">
      <h2 id="ar-apply" className="display">Apply to a board</h2>
      <p className="hint">Optional. You&apos;ll see exactly what changes first; only that board is touched, and you can undo it.</p>
      <div className="ar-apply-form">
        <label className="field"><span>Board</span>
          <select className="select small" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="new">New board…</option>
            {boards.map((b) => (<option key={b.id} value={b.id}>{b.name}</option>))}
          </select>
        </label>
        {target === "new" ? (
          <label className="field"><span>Name</span><input className="input small" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></label>
        ) : null}
        <label className="field"><span>As</span>
          <select className="select small" value={mode} onChange={(e) => setMode(e.target.value as "tiers" | "top")}>
            <option value="tiers">Tier list</option>
            <option value="top">Numbered list</option>
          </select>
        </label>
        <button type="button" className="btn small" disabled={busy} onClick={doPreview}>Preview</button>
      </div>
      {preview ? (
        <div className="ar-preview" role="region" aria-label="Preview">
          <p>
            <b>{preview.board.name}</b>: {preview.changes.added} added, {preview.changes.moved} moved, {preview.changes.removed} removed.
          </p>
          <ol className="ar-preview-list">
            {preview.proposed.slice(0, 30).map((p) => {
              const before = preview.current.find((c) => c.id === p.id);
              return (
                <li key={p.id}>
                  {p.tier ? <span className={`ar-tier t-${p.tier}`}>{p.tier}</span> : null} {p.label}
                  <span className="hint">{before ? (before.position !== p.position || before.tier !== p.tier ? ` (was ${before.tier ?? `#${before.position}`})` : " (unchanged)") : " (new)"}</span>
                </li>
              );
            })}
          </ol>
          {preview.current.filter((c) => !preview.proposed.some((p) => p.id === c.id)).length ? (
            <p className="hint">Removed from the board: {preview.current.filter((c) => !preview.proposed.some((p) => p.id === c.id)).map((c) => c.label).join(", ")}</p>
          ) : null}
          <p className="hint">{preview.note}</p>
          <div className="toolbar">
            <button type="button" className="btn primary small" disabled={busy} onClick={confirm}>Confirm and apply</button>
            <button type="button" className="btn ghost small" onClick={() => setPreview(null)}>Cancel</button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
