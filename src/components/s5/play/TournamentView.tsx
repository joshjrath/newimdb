"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { eco } from "@/lib/client/eco";
import { useAction } from "@/components/useAction";
import { Sheet } from "@/components/ui/Sheet";
import type { EntrantView, LogView, MatchView, TournamentView as TView } from "@/lib/s5/play/tournaments";
import { burstConfetti } from "@/components/confetti";
import { CardArt, when } from "./shared";

const ACTION_LABEL: Record<string, string> = { pick: "Picked", undo: "Cleared", correct: "Corrected", seed: "Seeded", complete: "Completed", reopen: "Reopened" };

export function TournamentView({ initial, reveal }: { initial: TView; reveal: boolean }) {
  const router = useRouter();
  const { busy, run } = useAction();
  const [t, setT] = useState(initial);
  const [justWon, setJustWon] = useState<number | null>(null);
  const [sheet, setSheet] = useState<MatchView | null>(null);
  const [note, setNote] = useState("");
  const [tiebreak, setTiebreak] = useState("");
  const [boardOpen, setBoardOpen] = useState(false);
  const [boardSubject, setBoardSubject] = useState<"media" | "character" | "franchise">("character");
  const [editOpen, setEditOpen] = useState(false);
  const [name, setName] = useState(initial.name);
  const rv = reveal ? { reveal: true } : {};
  const byId = useMemo(() => new Map(t.entrants.map((e) => [e.id, e])), [t.entrants]);
  const editable = t.status === "active" && !t.deletedAt;
  const champion = t.championId ? byId.get(t.championId) : null;
  const firstOpen = t.rounds.findIndex((r) => r.matches.some((m) => m.ready));
  const [tab, setTab] = useState(firstOpen >= 0 ? firstOpen : Math.max(0, t.rounds.length - 1));
  const activeTab = Math.min(tab, Math.max(0, t.rounds.length - 1));
  const subjects = (["character", "media", "franchise"] as const).filter((s) => t.entrants.some((e) => e.card.entity === s && !e.card.withheld));

  const set = (v: TView | undefined, matchId?: number) => {
    if (!v) return;
    if (v.status === "complete" && t.status !== "complete") burstConfetti(); // nothing moves with reduced motion
    setT(v);
    if (matchId) setJustWon(matchId);
    // Follow the action on phones: jump to the next round with an open match.
    const next = v.rounds.findIndex((r) => r.matches.some((m) => m.ready));
    if (next >= 0) setTab(next);
  };
  const decide = async (m: MatchView, winner: number) => {
    if (!editable) return;
    if (m.winnerId != null && m.winnerId !== winner && !window.confirm("Change the winner? Any later results that depended on this match will be cleared (they stay in the history).")) return;
    if (m.winnerId === winner) return;
    set(await run(() => eco<TView>("play.tournament.decide", { matchId: m.id, winnerId: winner, ...rv }), { ok: (r) => (r.status === "complete" ? "We have a champion!" : "Result saved.") }), m.id);
  };
  const undo = async (m: MatchView) => {
    set(await run(() => eco<TView>("play.tournament.undo", { matchId: m.id, ...rv }), { ok: "Result cleared." }));
    setSheet(null);
  };
  const saveNote = async () => {
    if (!sheet || sheet.winnerId == null) return;
    set(await run(() => eco<TView>("play.tournament.decide", { matchId: sheet.id, winnerId: sheet.winnerId, note, tiebreak: tiebreak || null, ...rv }), { ok: "Saved." }));
    setSheet(null);
  };
  const act = async (action: string, args: Record<string, unknown>, ok: string) => set(await run(() => eco<TView>(action, args), { ok }));
  const openSheet = (m: MatchView) => {
    setSheet(m);
    setNote(m.note === "Bye" ? "" : m.note);
    setTiebreak(m.tiebreak ?? "");
  };
  const remove = async () => {
    if (!window.confirm("Move this tournament to Recently deleted? You can restore it from the Tournaments page.")) return;
    if (await run(() => eco("play.tournament.delete", { id: t.id }), { ok: "Moved to Recently deleted." })) router.push("/arena/tournaments");
  };
  const toBoard = async () => {
    const r = await run(() => eco<{ boardId: number; href: string; added: number; skipped: number }>("play.tournament.toBoard", { id: t.id, subject: boardSubject, confirm: true, ...rv }), { ok: (x) => `New board created with ${x.added} entr${x.added === 1 ? "y" : "ies"}.` });
    if (r) router.push(r.href);
  };

  const sideEl = (m: MatchView, id: number | null, side: "a" | "b") => {
    const e = id != null ? byId.get(id) : null;
    if (!e) return <div className="bk-side empty">{m.bye && side === "b" ? "Bye" : "TBD"}</div>;
    const won = m.winnerId === e.id, lost = m.winnerId != null && !won;
    const canPick = editable && !m.bye && m.aId != null && m.bId != null;
    return (
      <button
        type="button"
        className={`bk-side${won ? " won" : ""}${lost ? " lost" : ""}${won && justWon === m.id ? " pl-win" : ""}`}
        disabled={!canPick || busy}
        aria-pressed={won}
        aria-label={`${e.card.title}${won ? " (winner)" : canPick ? " — pick as winner" : ""}`}
        onClick={() => void decide(m, e.id)}
      >
        <CardArt card={e.card} className="bk-thumb" />
        <span className="bk-seed">{e.seed}</span>
        <span className="bk-name">{e.card.title}</span>
        {won && <span className="bk-check" aria-hidden="true">✓</span>}
      </button>
    );
  };
  const matchEl = (m: MatchView) => (
    <div key={m.id} className={`bk-match${m.ready ? " ready" : ""}${m.bye ? " bye" : ""}`} data-testid="match" data-ready={m.ready ? "1" : "0"} data-decided={m.winnerId != null ? "1" : "0"}>
      {sideEl(m, m.aId, "a")}
      {sideEl(m, m.bId, "b")}
      {(m.winnerId != null && !m.bye) || m.history.length ? (
        <div className="bk-meta">
          {m.history.length > 0 && <span className="bk-h" title={m.history.map((h) => h.tournamentName).join(", ")}>Met {m.history.length}× before</span>}
          {m.tiebreak && <span className="bk-h">Tiebreak: {m.tiebreak}</span>}
          {m.winnerId != null && !m.bye && !t.deletedAt && (
            <button type="button" className="bk-more" aria-label="Match details, note and undo" onClick={() => openSheet(m)}>⋯</button>
          )}
        </div>
      ) : null}
    </div>
  );

  return (
    <div className="pl-page pl-tourn" data-status={t.status}>
      <header className="pl-head">
        <div>
          <p className="pl-kicker"><Link href="/arena/tournaments">Tournaments</Link>{t.draft ? <> · from <Link href={`/arena/drafts/${t.draft.id}`}>{t.draft.name}</Link></> : null}</p>
          <h1>{t.name}</h1>
          <ul className="chip-row" role="list">
            <li className="chip">{t.entrants.length} entrants</li>
            <li className="chip">{t.format === "groups" ? `Groups (${t.rules.groups?.count}) → knockout` : "Single elimination"}</li>
            <li className="chip">{t.seeding === "random" ? "Random seeding" : "Manual seeding"}</li>
          </ul>
          {t.rules.description ? <p className="pl-rules">{t.rules.description}</p> : null}
        </div>
        <div className="toolbar">
          {!t.deletedAt && <button type="button" className="btn small" onClick={() => setEditOpen(true)}>Rename</button>}
          {editable && t.log.some((l) => l.action === "pick" || l.action === "correct") && (
            <button type="button" className="btn small" disabled={busy} onClick={() => void act("play.tournament.undoLast", { id: t.id, ...rv }, "Last result cleared.")}>↶ Undo last result</button>
          )}
        </div>
      </header>

      {t.deletedAt && (
        <div className="pl-banner warn" role="status">This tournament is in Recently deleted. <button type="button" className="btn small" disabled={busy} onClick={async () => { if (await run(() => eco("play.tournament.restore", { id: t.id }), { ok: "Restored." })) setT({ ...t, deletedAt: null }); }}>Restore</button></div>
      )}

      {t.status === "complete" && champion && (
        <section className="pl-champ" aria-label="Champion">
          <CardArt card={champion.card} className="pl-champ-art" />
          <div>
            <p className="pl-kicker">🏆 Champion · {when(t.completedAt)}</p>
            <h2 data-testid="champion">{champion.card.title}</h2>
            <p className="hint">Just for fun: this doesn&apos;t change your ratings, rankings or Awards.</p>
            {!t.deletedAt && (
              <div className="toolbar">
                <button type="button" className="btn small" disabled={busy} onClick={() => void act("play.tournament.reopen", { id: t.id }, "Reopened — you can change results now.")}>Reopen to change results</button>
                {subjects.length > 0 && <button type="button" className="btn small" onClick={() => (setBoardSubject(subjects[0]), setBoardOpen(true))}>Use this result in a ranking board…</button>}
              </div>
            )}
          </div>
        </section>
      )}

      {t.stage === "setup" && (
        <section className="pl-setup" aria-labelledby="pl-t-seed">
          <h2 id="pl-t-seed">Seeds</h2>
          <ol className="pl-seeds">
            {t.entrants.map((e, i) => (
              <li key={e.id}>
                <span className="pl-seed">{e.seed}</span>
                <span className="pl-seed-t">{e.card.title}</span>
                <button type="button" className="btn small ghost" aria-label={`Move ${e.card.title} up`} disabled={i === 0 || busy} onClick={() => { const o = t.entrants.map((x) => x.id); [o[i - 1], o[i]] = [o[i], o[i - 1]]; void act("play.tournament.reseed", { id: t.id, order: o }, "Seeds updated."); }}>↑</button>
              </li>
            ))}
          </ol>
          <div className="toolbar">
            <button type="button" className="btn small" disabled={busy} onClick={() => void act("play.tournament.shuffle", { id: t.id }, "Seeds shuffled.")}>🎲 Random draw</button>
            <button type="button" className="btn primary" disabled={busy} onClick={() => void act("play.tournament.start", { id: t.id }, "Let the games begin.")}>Start</button>
          </div>
        </section>
      )}

      {t.groups.length > 0 && (
        <section aria-labelledby="pl-t-groups">
          <h2 id="pl-t-groups">Group stage</h2>
          <div className="pl-groups">
            {t.groups.map((g) => (
              <div key={g.label} className="pl-group">
                <h3>Group {g.label}</h3>
                <table className="pl-table">
                  <thead><tr><th scope="col">#</th><th scope="col">Entrant</th><th scope="col">W</th><th scope="col">L</th></tr></thead>
                  <tbody>
                    {g.standings.map((s) => (
                      <tr key={s.entrantId} className={s.advances ? "adv" : ""}>
                        <td>{s.place}</td>
                        <td>{byId.get(s.entrantId)?.card.title}{s.tiebreak ? <small title={s.tiebreak}> *</small> : null}</td>
                        <td>{s.wins}</td>
                        <td>{s.losses}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {g.standings.some((s) => s.tiebreak) && <p className="hint">* tied on wins: {g.standings.find((s) => s.tiebreak)?.tiebreak?.toLowerCase()}.</p>}
                <div className="pl-gmatches">{g.matches.map((m) => matchEl(m))}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      {t.rounds.length > 0 && (
        <section aria-labelledby="pl-t-bracket" className="bk">
          <h2 id="pl-t-bracket">{t.groups.length ? "Knockout" : "Bracket"}</h2>
          <div className="bk-tabs seg" role="tablist" aria-label="Rounds">
            {t.rounds.map((r, i) => (
              <button key={r.round} type="button" role="tab" aria-selected={i === activeTab} className={`seg-b${i === activeTab ? " on" : ""}`} onClick={() => setTab(i)}>
                {r.name}
                {r.matches.some((m) => m.ready) ? <span className="bk-dot" aria-label="has open matches" /> : null}
              </button>
            ))}
          </div>
          <div className="bk-scroll">
            <div className="bk-cols" style={{ ["--rounds" as string]: t.rounds.length }}>
              {t.rounds.map((r, i) => (
                <div key={r.round} className={`bk-col${i === activeTab ? " on" : ""}`} role="tabpanel" aria-label={r.name}>
                  <h3 className="bk-col-h">{r.name}</h3>
                  <div className="bk-col-m">{r.matches.map((m) => matchEl(m))}</div>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      <details className="pl-log">
        <summary>History ({t.log.length})</summary>
        <ol>{t.log.map((l) => <li key={l.id}>{logLine(l, byId)} <small>{new Date(l.at).toLocaleString()}</small></li>)}</ol>
        <p className="hint">Every pick, undo and correction is kept here, even after results are cleared.</p>
      </details>

      {!t.deletedAt && (
        <footer className="pl-foot toolbar">
          <button type="button" className="btn small danger" disabled={busy} onClick={() => void remove()}>Delete</button>
        </footer>
      )}

      <Sheet open={!!sheet} onClose={() => setSheet(null)} title="Match">
        {sheet && (
          <div className="pl-form">
            <p><strong>{byId.get(sheet.winnerId ?? 0)?.card.title}</strong> beat {byId.get(sheet.winnerId === sheet.aId ? (sheet.bId ?? 0) : (sheet.aId ?? 0))?.card.title}.</p>
            {sheet.history.length > 0 && (
              <ul className="pl-hist">{sheet.history.map((h, i) => <li key={i}><Link href={`/arena/tournaments/${h.tournamentId}`}>{h.tournamentName}</Link>: {byId.get((h.winnerSide === "a" ? sheet.aId : sheet.bId) ?? 0)?.card.title} won</li>)}</ul>
            )}
            <label className="field"><span>Tiebreak (how a close one was decided)</span><input className="input" value={tiebreak} onChange={(e) => setTiebreak(e.target.value)} maxLength={500} disabled={!editable} /></label>
            <label className="field"><span>Note</span><textarea className="textarea pl-short" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} disabled={!editable} /></label>
            {editable ? (
              <div className="toolbar">
                <button type="button" className="btn primary" disabled={busy} onClick={() => void saveNote()}>Save note</button>
                <button type="button" className="btn danger" disabled={busy} onClick={() => void undo(sheet)}>Undo result</button>
              </div>
            ) : <p className="hint">Reopen the tournament to change results.</p>}
            {editable && <p className="hint">Undoing also clears later results that depended on this one. To change the winner, tap the other entrant.</p>}
          </div>
        )}
      </Sheet>

      <Sheet open={boardOpen} onClose={() => setBoardOpen(false)} title="Use this result in a ranking board">
        <div className="pl-form">
          <p>This creates a <strong>new</strong> ranking board with the final placings, then opens it in the board editor. Your existing boards, ratings, character rankings and Awards are not changed.</p>
          {subjects.length > 1 && (
            <label className="field"><span>Which entrants</span>
              <select className="select" value={boardSubject} onChange={(e) => setBoardSubject(e.target.value as typeof boardSubject)}>{subjects.map((s) => <option key={s} value={s}>{s === "media" ? "Titles" : s === "character" ? "Characters" : "Franchises"}</option>)}</select>
            </label>
          )}
          <div className="toolbar">
            <button type="button" className="btn primary" disabled={busy} onClick={() => void toBoard()}>Create the board</button>
            <button type="button" className="btn ghost" onClick={() => setBoardOpen(false)}>Cancel</button>
          </div>
        </div>
      </Sheet>

      <Sheet open={editOpen} onClose={() => setEditOpen(false)} title="Rename tournament">
        <form className="pl-form" onSubmit={async (e) => { e.preventDefault(); const v = await run(() => eco<TView>("play.tournament.rename", { id: t.id, name }), { ok: "Saved." }); if (v) (set(v), setEditOpen(false)); }}>
          <label className="field"><span>Name</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required /></label>
          <button className="btn primary" disabled={busy}>Save</button>
        </form>
      </Sheet>
    </div>
  );
}

function logLine(l: LogView, byId: Map<number, EntrantView>): string {
  const nm = (id: unknown) => (typeof id === "number" ? (byId.get(id)?.card.title ?? "a removed entrant") : "—");
  switch (l.action) {
    case "pick": return `${ACTION_LABEL.pick} ${nm(l.winnerId)}${l.detail.tiebreak ? ` (tiebreak: ${l.detail.tiebreak})` : ""}`;
    case "correct": return `${ACTION_LABEL.correct}: ${nm(l.detail.from)} → ${nm(l.detail.to)}`;
    case "undo":
      if (l.matchId == null && l.detail.bracketCleared) return "Knockout bracket cleared (a group result changed)";
      return `${ACTION_LABEL.undo} ${nm(l.detail.previousWinner)}'s win${l.detail.cascadeFrom ? " (depended on an earlier result)" : ""}`;
    case "seed": return l.detail.stage === "bracket" ? "Knockout bracket drawn from the group standings" : `Seeded (${l.detail.seeding === "random" ? "random draw" : "as listed"})`;
    case "complete": return `Champion: ${nm(l.winnerId)}`;
    case "reopen": return "Reopened";
    default: return l.action;
  }
}
