"use client";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { useEco, fmtMinutes } from "@/components/eco/hub/useEco";
import { StarInput } from "@/components/StarInput";
import { Stars } from "@/components/Stars";
import type { GameSummary, RunDetail, ShownItem } from "@/lib/s4/track/games";
import { GAME_ITEM_KINDS, GAME_ITEM_LABEL, TRACK_TEMPLATES, type GameItemKind } from "@/lib/s4/track/templates";

type RunLite = { id: number; number: number; label: string | null; outcome: string; percent: number | null; minutes: number; detail: RunDetail };
type Boss = { id: number; title: string; rating: number | null; withheld: boolean; defeated: boolean };
const RATEABLE: GameItemKind[] = ["boss", "ending", "route", "dlc", "quest", "mission", "chapter"];
const STATES = { todo: "To do", doing: "In progress", done: "Done", skipped: "Skipped" } as const;

/**
 * The game tracker: separate facts side by side (your completion %, recorded time, achievements,
 * main story, optional content and DLC), a checklist grouped by kind, your boss ranking and the
 * playthrough detail. Nothing here converts one fact into another.
 */
export function GameTracker({ mediaId, summary, items: initial, shield, primaryKinds, bosses, runs, subtype }: { mediaId: number; summary: GameSummary; items: ShownItem[]; shield: boolean; primaryKinds: GameItemKind[]; bosses: Boss[]; runs: RunLite[]; subtype: string | null }) {
  const { busy, run } = useEco();
  const [items, setItems] = useState(initial);
  const [revealed, setRevealed] = useState(false);
  const [more, setMore] = useState(false);
  const [draft, setDraft] = useState({ kind: (primaryKinds[0] ?? "quest") as GameItemKind, title: "", optional: false, spoiler: false });
  const [runId, setRunId] = useState<number | null>(runs.at(-1)?.id ?? null);
  const withheld = items.filter((i) => i.withheld).length;
  const kinds = more ? [...primaryKinds, ...GAME_ITEM_KINDS.filter((k) => !primaryKinds.includes(k))] : primaryKinds;
  const shownKinds = [...new Set([...kinds, ...items.map((i) => i.kind)])];
  const cur = runs.find((r) => r.id === runId) ?? null;

  const reveal = async () => {
    const all = await eco<ShownItem[]>("game.items", { mediaId, reveal: !revealed, limit: 600 }).catch(() => null);
    if (all) (setItems(all), setRevealed(!revealed));
  };
  const setState = (i: ShownItem, state: ShownItem["state"]) =>
    run<{ before: ShownItem; after: ShownItem }>("game.itemUpdate", { id: i.id, patch: { state }, expected: i.updatedAt }, { ok: i.withheld ? "Updated." : `“${i.title}”: ${STATES[state].toLowerCase()}.`, undo: (r) => ({ action: "game.itemRestore", args: { before: r.before } }) }).then((r) => r && setItems((xs) => xs.map((x) => (x.id === i.id ? { ...r.after, withheld: false } : x))));

  return (
    <section className="panel eco-panel trk-game" aria-labelledby={`gt-h-${mediaId}`}>
      <header className="eco-head">
        <h2 id={`gt-h-${mediaId}`}>{subtype === "visual_novel" ? "Routes & progress" : "Game tracker"}</h2>
        <label className="trk-inline">
          <span>Template</span>
          <select className="select" value={summary.template ?? ""} disabled={busy} onChange={(e) => run("game.template", { mediaId, template: e.target.value || null }, { ok: "Template saved. Every kind stays available." })}>
            <option value="">General</option>
            {Object.entries(TRACK_TEMPLATES).filter(([k]) => k !== "general").map(([k, t]) => <option key={k} value={k}>{t.label}</option>)}
          </select>
        </label>
      </header>

      <dl className="trk-facts" aria-label="Separate progress facts">
        <div><dt>Completion you set</dt><dd>{summary.percent != null ? `${summary.percent}%` : "—"}</dd></div>
        <div><dt>Recorded time</dt><dd>{summary.recordedMin ? fmtMinutes(summary.recordedMin) : "None logged"}</dd>{summary.sharedMin > 0 && <small>{fmtMinutes(summary.sharedMin)} together</small>}</div>
        <div><dt>Main story</dt><dd>{summary.mainStatus ? summary.mainStatus.replace("_", " ") : "—"}</dd></div>
        <div><dt>Optional content</dt><dd>{summary.optionalPercent != null ? `${summary.optionalPercent}%` : "—"}</dd></div>
        <div><dt>Achievements</dt><dd>{summary.achievements.source === "none" ? "—" : `${summary.achievements.done}${summary.achievements.total != null ? ` / ${summary.achievements.total}` : ""}`}</dd>{summary.achievements.source === "counts" && <small>counts you entered</small>}</div>
        <div><dt>DLC</dt><dd>{summary.dlc.total ? `${summary.dlc.done} / ${summary.dlc.total}` : "—"}</dd></div>
      </dl>
      <p className="hint">Each is recorded on its own: playtime is never estimated from a percentage.</p>

      {shield && (withheld > 0 || revealed) && (
        <button className="btn small ghost" aria-pressed={revealed} onClick={reveal}>{revealed ? "Hide spoilers again" : `Reveal ${withheld} spoiler item${withheld === 1 ? "" : "s"}`}</button>
      )}

      {shownKinds.map((k) => {
        const list = items.filter((i) => i.kind === k);
        if (!list.length && !primaryKinds.includes(k)) return null;
        const done = list.filter((i) => i.state === "done").length;
        return (
          <details key={k} className="trk-group" open={list.length > 0 && list.length <= 30}>
            <summary><span>{GAME_ITEM_LABEL[k][1]}</span><small>{list.length ? `${done} of ${list.length}` : "none yet"}</small></summary>
            {list.length > 0 && (
              <ul className="trk-items">
                {list.map((i) => (
                  <li key={i.id} className={`trk-item s-${i.state}`}>
                    <label className="check">
                      <input type="checkbox" checked={i.state === "done"} disabled={busy} onChange={() => setState(i, i.state === "done" ? "todo" : "done")} />
                      <span>{i.withheld ? <em className="trk-withheld">Spoiler — hidden until done or revealed</em> : i.title}{i.optional && <small className="pill">optional</small>}</span>
                    </label>
                    {!i.withheld && RATEABLE.includes(i.kind) && (
                      <span className="trk-rate">
                        <StarInput label={`Your rating of ${i.title}`} value={i.rating} onChange={(v) => run("game.itemRate", { id: i.id, rating: v }, { ok: v == null ? "Rating cleared." : "Rated." }).then((r) => r && setItems((xs) => xs.map((x) => (x.id === i.id ? { ...x, rating: v } : x))))} />
                      </span>
                    )}
                    <button className="btn small ghost" aria-label={`Delete ${i.withheld ? "hidden item" : i.title}`} disabled={busy} onClick={() => run("game.itemDelete", { id: i.id }, { ok: "Deleted." }).then((r) => r && setItems((xs) => xs.filter((x) => x.id !== i.id)))}>✕</button>
                  </li>
                ))}
              </ul>
            )}
          </details>
        );
      })}
      <button className="btn small ghost" onClick={() => setMore(!more)} aria-expanded={more}>{more ? "Fewer kinds" : "More kinds (mods, collectibles, routes…)"}</button>

      <form
        className="toolbar trk-add"
        onSubmit={(e) => {
          e.preventDefault();
          if (!draft.title.trim()) return;
          run<ShownItem[]>("game.itemAdd", { mediaId, items: [draft] }, { ok: "Added." }).then((r) => r && (setItems(r), setDraft({ ...draft, title: "" })));
        }}
      >
        <select className="select" aria-label="Kind" value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as GameItemKind })}>
          {GAME_ITEM_KINDS.map((k) => <option key={k} value={k}>{GAME_ITEM_LABEL[k][0]}</option>)}
        </select>
        <input className="input" aria-label="Name" placeholder="Name (e.g. The Warden)" value={draft.title} maxLength={200} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
        <label className="check"><input type="checkbox" checked={draft.optional} onChange={(e) => setDraft({ ...draft, optional: e.target.checked })} /> Optional</label>
        <label className="check"><input type="checkbox" checked={draft.spoiler} onChange={(e) => setDraft({ ...draft, spoiler: e.target.checked })} /> Spoiler</label>
        <button className="btn small primary" disabled={busy || !draft.title.trim()}>Add</button>
      </form>

      {bosses.length > 0 && (
        <div className="trk-bosses">
          <h3>Your boss ranking</h3>
          <ol>
            {bosses.map((b) => (
              <li key={b.id}>{b.withheld ? <em className="trk-withheld">Hidden boss (not defeated yet)</em> : <span>{b.title}</span>} <Stars value={b.rating} size={13} /></li>
            ))}
          </ol>
        </div>
      )}

      {runs.length > 0 && (
        <div className="trk-run">
          <h3>Playthrough detail</h3>
          {runs.length > 1 && (
            <label className="trk-inline">
              <span>Playthrough</span>
              <select className="select" value={runId ?? ""} onChange={(e) => setRunId(Number(e.target.value))}>
                {runs.map((r) => <option key={r.id} value={r.id}>{r.label ?? `Playthrough ${r.number}`} · {r.outcome.replace("_", " ")}</option>)}
              </select>
            </label>
          )}
          {cur && <RunDetailForm key={cur.id} run={cur} busy={busy} save={(patch) => run("game.runDetail", { runId: cur.id, patch }, { ok: "Playthrough detail saved." })} />}
        </div>
      )}
      {runs.length === 0 && <p className="hint">Start a playthrough above to record difficulty, mode, ending and achievements for it.</p>}
    </section>
  );
}

function RunDetailForm({ run: r, busy, save }: { run: RunLite; busy: boolean; save: (patch: Record<string, unknown>) => void }) {
  const d = r.detail;
  const num = (v: string) => (v === "" ? null : Number(v));
  return (
    <div className="trk-detail-grid">
      <label className="field"><span>Difficulty</span><input className="input" defaultValue={d.difficulty ?? ""} maxLength={60} onBlur={(e) => e.target.value !== (d.difficulty ?? "") && save({ difficulty: e.target.value || null })} /></label>
      <label className="field"><span>Mode</span>
        <select className="select" defaultValue={d.mode ?? ""} disabled={busy} onChange={(e) => save({ mode: e.target.value || null })}>
          <option value="">—</option>{["story", "main", "completionist", "competitive", "sandbox", "coop", "other"].map((m) => <option key={m}>{m}</option>)}
        </select>
      </label>
      <label className="field"><span>Main story</span>
        <select className="select" defaultValue={d.mainStatus ?? ""} disabled={busy} onChange={(e) => save({ mainStatus: e.target.value || null })}>
          <option value="">—</option>{["not_started", "in_progress", "finished", "abandoned"].map((m) => <option key={m} value={m}>{m.replace("_", " ")}</option>)}
        </select>
      </label>
      <label className="field"><span>Optional content %</span><input className="input num" type="number" min={0} max={100} defaultValue={d.optionalPercent ?? ""} onBlur={(e) => num(e.target.value) !== d.optionalPercent && save({ optionalPercent: num(e.target.value) })} /></label>
      <label className="field"><span>Achievements done</span><input className="input num" type="number" min={0} defaultValue={d.achievementsDone ?? ""} onBlur={(e) => num(e.target.value) !== d.achievementsDone && save({ achievementsDone: num(e.target.value) })} /></label>
      <label className="field"><span>of total</span><input className="input num" type="number" min={0} defaultValue={d.achievementsTotal ?? ""} onBlur={(e) => num(e.target.value) !== d.achievementsTotal && save({ achievementsTotal: num(e.target.value) })} /></label>
      <label className="field"><span>Ending reached</span><input className="input" defaultValue={d.ending ?? ""} maxLength={200} onBlur={(e) => e.target.value !== (d.ending ?? "") && save({ ending: e.target.value || null })} /></label>
      <label className="field"><span>Platform</span><input className="input" defaultValue={d.platform ?? ""} maxLength={60} onBlur={(e) => e.target.value !== (d.platform ?? "") && save({ platform: e.target.value || null })} /></label>
      <label className="field wide"><span>Mods</span><input className="input" defaultValue={d.mods} maxLength={4000} onBlur={(e) => e.target.value !== d.mods && save({ mods: e.target.value })} /></label>
      <p className="hint wide">This playthrough: {r.percent != null ? `${r.percent}% (you set)` : "no completion set"} · {r.minutes ? `${fmtMinutes(r.minutes)} recorded` : "no time recorded"}.</p>
    </div>
  );
}
