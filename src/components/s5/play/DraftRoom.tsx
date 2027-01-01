"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { useAction } from "@/components/useAction";
import { Sheet } from "@/components/ui/Sheet";
import type { DraftView } from "@/lib/s5/play/drafts";
import type { Candidate } from "@/lib/s5/play/entities";
import { TYPE_LABEL } from "@/lib/domain/types";
import { CandidateGrid, CardArt, ENTITY_LABEL, useCandidateSearch } from "./shared";

export function DraftRoom({ initial, reveal }: { initial: DraftView; reveal: boolean }) {
  const router = useRouter();
  const { busy, run } = useAction();
  const [d, setD] = useState(initial);
  const [fresh, setFresh] = useState<number | null>(null);
  const [pending, setPending] = useState<Candidate | null>(null);
  const [slot, setSlot] = useState("");
  const [cost, setCost] = useState("");
  const [custom, setCustom] = useState("");
  const [seatText, setSeatText] = useState(initial.participants.map((p) => p.name).join(", "));
  const [editOpen, setEditOpen] = useState(false);
  const [name, setName] = useState(initial.name);
  const [tOpen, setTOpen] = useState(false);
  const rv = reveal ? { reveal: true } : {};
  const search = useCandidateSearch((q) => eco<Candidate[]>("play.draft.candidates", { id: d.id, q, ...rv }), [d.id, d.picks.length, reveal]);
  const deleted = !!d.deletedAt;
  const clockSeat = d.participants.find((p) => p.id === d.onClock?.participantId) ?? null;
  const needsDetail = !!d.rules.slots?.length || d.budget != null;
  const usedSlots = new Set(clockSeat?.picks.map((p) => p.slot).filter(Boolean));
  const openSlots = (d.rules.slots ?? []).filter((s) => !usedSlots.has(s));

  const apply = (v: DraftView | undefined) => {
    if (!v) return;
    const newest = v.picks.at(-1)?.id ?? null;
    if (newest && v.picks.length > d.picks.length) setFresh(newest);
    setD(v);
  };
  const doPick = async (ref: { entity: string; entityId?: number | null; customLabel?: string | null }, extra: { slot?: string; cost?: number | null } = {}) => {
    const v = await run(() => eco<DraftView>("play.draft.pick", { id: d.id, ref, ...(extra.slot ? { slot: extra.slot } : {}), ...(extra.cost != null ? { cost: extra.cost } : {}), ...rv }), { ok: (r) => (r.status === "complete" ? "Draft complete!" : "Picked.") });
    apply(v);
    if (v) {
      setPending(null);
      setCustom("");
      setCost("");
      search.setQ("");
    }
  };
  const choose = (c: Candidate) => {
    if (needsDetail) {
      setPending(c);
      setSlot(openSlots[0] ?? "");
      return;
    }
    void doPick({ entity: c.entity, entityId: c.entityId });
  };
  const call = async <T,>(action: string, args: Record<string, unknown>, ok?: string) => run(() => eco<T>(action, { ...args }), ok ? { ok } : {});

  const saveSetup = async () => {
    const names = seatText.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
    apply(await call<DraftView>("play.draft.seats", { id: d.id, names }, "Seats saved."));
  };
  const rename = async () => {
    const v = await call<DraftView>("play.draft.update", { id: d.id, patch: { name } }, "Saved.");
    if (v) (setD(v), setEditOpen(false));
  };
  const makeTournament = async (mode: "picks" | "teams") => {
    const r = await call<{ id: number }>("play.tournament.fromDraft", { draftId: d.id, mode });
    if (r) router.push(`/arena/tournaments/${r.id}`);
  };
  const duplicate = async (withPicks: boolean) => {
    const r = await call<{ id: number }>("play.draft.duplicate", { id: d.id, withPicks }, "Copied.");
    if (r) router.push(`/arena/drafts/${r.id}`);
  };
  const remove = async () => {
    if (!window.confirm("Move this draft to Recently deleted? You can restore it from the Drafts page.")) return;
    if (await call("play.draft.delete", { id: d.id }, "Moved to Recently deleted.")) router.push("/arena/drafts");
  };
  const restore = async () => {
    if (await call("play.draft.restore", { id: d.id }, "Restored.")) setD({ ...d, deletedAt: null });
  };

  const chips: string[] = [d.poolLabel, `${d.rounds} round${d.rounds === 1 ? "" : "s"}`, d.orderMode === "snake" ? "Snake order" : "Linear order"];
  if (d.rules.role) chips.push(`${d.rules.role[0].toUpperCase()}${d.rules.role.slice(1)}s only`);
  if (d.rules.kinds?.length) chips.push(d.rules.kinds.map((k) => TYPE_LABEL[k]).join(" / "));
  if (d.budget != null) chips.push(`Budget ${d.budget}`);

  return (
    <div className="pl-page pl-draft" data-status={d.status}>
      <header className="pl-head">
        <div>
          <p className="pl-kicker"><Link href="/arena/drafts">Drafts</Link>{d.copiedFrom ? <> · copied from <Link href={`/arena/drafts/${d.copiedFrom.id}`}>{d.copiedFrom.name}</Link></> : null}</p>
          <h1>{d.name}</h1>
          <ul className="chip-row" role="list" aria-label="Rules">{chips.map((c) => <li key={c} className="chip">{c}</li>)}</ul>
          {d.rules.description ? <p className="pl-rules">{d.rules.description}</p> : null}
        </div>
        <div className="toolbar">
          {!deleted && <button type="button" className="btn small" onClick={() => setEditOpen(true)}>Rename</button>}
          {!deleted && d.picks.length > 0 && <button type="button" className="btn small" onClick={() => setTOpen(true)}>Make a tournament</button>}
        </div>
      </header>

      {deleted && (
        <div className="pl-banner warn" role="status">
          This draft is in Recently deleted. <button type="button" className="btn small" onClick={() => void restore()} disabled={busy}>Restore</button>
        </div>
      )}

      {!deleted && d.status !== "complete" && d.onClock && clockSeat && (
        <div className="pl-clock" aria-live="polite">
          <span className="pl-clock-r">Round {d.onClock.round} · Pick {d.onClock.pickNo} of {d.totalPicks}</span>
          <strong data-testid="on-clock">{clockSeat.name === "You" ? "You're" : `${clockSeat.name} is`} on the clock</strong>
          {d.budget != null && <span className="pl-clock-b">{d.budget - clockSeat.spent} points left</span>}
        </div>
      )}
      {d.status === "complete" && (
        <div className="pl-done" role="status">
          <strong>Draft complete</strong>
          <span>{d.picks.length} picks across {d.participants.length} seat{d.participants.length === 1 ? "" : "s"}.</span>
          {!deleted && <button type="button" className="btn small primary" onClick={() => setTOpen(true)}>Settle it in a tournament</button>}
        </div>
      )}

      {!deleted && d.status === "setup" && d.picks.length === 0 && (
        <section className="pl-setup" aria-labelledby="pl-t-seats">
          <h2 id="pl-t-seats">Seats &amp; order</h2>
          <p className="hint">Local names only — no invitations, accounts or sharing. The first seat is you.</p>
          <div className="pl-row">
            <input className="input" aria-label="Seats (comma-separated)" value={seatText} onChange={(e) => setSeatText(e.target.value)} />
            <button type="button" className="btn small" onClick={() => void saveSetup()} disabled={busy}>Save seats</button>
            <button type="button" className="btn small" onClick={async () => apply(await call<DraftView>("play.draft.randomize", { id: d.id }, "Order shuffled."))} disabled={busy || d.participants.length < 2}>🎲 Randomise order</button>
          </div>
          <ol className="pl-order">{d.participants.map((p) => <li key={p.id}>{p.name}</li>)}</ol>
        </section>
      )}

      {!deleted && d.status !== "complete" && d.onClock && (
        <section className="pl-picker" aria-labelledby="pl-t-pick">
          <h2 id="pl-t-pick" className="visually-hidden">Make a pick</h2>
          <input className="input pl-search" type="search" placeholder={`Search ${d.poolLabel.toLowerCase()}…`} aria-label="Search your library" value={search.q} onChange={(e) => search.setQ(e.target.value)} />
          {d.pool === "mixed" && (
            <form className="pl-row" onSubmit={(e) => (e.preventDefault(), custom.trim() && (needsDetail ? (setPending({ entity: "custom", entityId: 0, title: custom.trim(), subtitle: "Custom", imageUrl: null, href: null, withheld: false }), setSlot(openSlots[0] ?? "")) : void doPick({ entity: "custom", customLabel: custom.trim() })))}>
              <input className="input" placeholder="Or add a custom pick…" aria-label="Custom pick" value={custom} onChange={(e) => setCustom(e.target.value)} maxLength={120} />
              <button className="btn small" disabled={busy || !custom.trim()}>Add</button>
            </form>
          )}
          {search.items.length ? (
            <CandidateGrid items={search.items} onPick={choose} disabled={busy} />
          ) : (
            <p className="pl-empty-s">{search.loading ? "Searching…" : search.q ? "Nothing matches (spoiler-hidden characters aren't offered)." : "Nothing left to pick in this pool."}</p>
          )}
        </section>
      )}

      <section aria-labelledby="pl-t-teams">
        <div className="pl-sec-head">
          <h2 id="pl-t-teams">Teams</h2>
          {!deleted && d.picks.length > 0 && (
            <button type="button" className="btn small" onClick={async () => apply(await call<DraftView>("play.draft.undoPick", { id: d.id, ...rv }, "Pick taken back."))} disabled={busy}>↶ Undo last pick</button>
          )}
        </div>
        <div className="pl-teams">
          {d.participants.map((p) => (
            <div key={p.id} className={`pl-team${p.id === d.onClock?.participantId ? " on" : ""}`} data-testid="team">
              <h3>{p.name}{d.budget != null ? <small> · {p.spent}/{d.budget}</small> : null}</h3>
              {p.picks.length === 0 ? (
                <p className="pl-empty-s">No picks yet</p>
              ) : (
                <ol className="pl-picks">
                  {p.picks.map((k) => (
                    <li key={k.id} className={k.id === fresh ? "pl-pop" : ""}>
                      <CardArt card={k.card} />
                      <div>
                        {k.card.href ? <Link href={k.card.href}>{k.card.title}</Link> : <span>{k.card.title}</span>}
                        <small>{[k.slot, k.cost != null ? `${k.cost} pts` : null, `#${k.pickNo}`].filter(Boolean).join(" · ")}</small>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          ))}
        </div>
      </section>

      {d.tournaments.length > 0 && (
        <section aria-labelledby="pl-t-tourn">
          <h2 id="pl-t-tourn">Tournaments from this draft</h2>
          <ul className="chip-row" role="list">{d.tournaments.map((t) => <li key={t.id}><Link className="chip" href={`/arena/tournaments/${t.id}`}>{t.name} <small>{t.status}</small></Link></li>)}</ul>
        </section>
      )}

      {d.picks.length > 0 && (
        <details className="pl-log">
          <summary>Pick history ({d.picks.length})</summary>
          <ol>{d.picks.map((k) => <li key={k.id}>#{k.pickNo} · {d.participants.find((p) => p.id === k.participantId)?.name} — {k.card.title} <small>({ENTITY_LABEL[k.card.entity]})</small></li>)}</ol>
        </details>
      )}

      {!deleted && (
        <footer className="pl-foot toolbar">
          {d.status === "complete" ? (
            <button type="button" className="btn small" onClick={async () => apply(await call<DraftView>("play.draft.finish", { id: d.id, finished: false }, "Reopened."))} disabled={busy}>Reopen draft</button>
          ) : d.picks.length > 0 ? (
            <button type="button" className="btn small" onClick={async () => apply(await call<DraftView>("play.draft.finish", { id: d.id, finished: true }, "Draft finished."))} disabled={busy}>Finish early</button>
          ) : null}
          <button type="button" className="btn small" onClick={() => void duplicate(false)} disabled={busy}>Duplicate setup</button>
          {d.picks.length > 0 && <button type="button" className="btn small" onClick={() => void duplicate(true)} disabled={busy}>Duplicate with picks</button>}
          <button type="button" className="btn small danger" onClick={() => void remove()} disabled={busy}>Delete</button>
        </footer>
      )}

      <Sheet open={!!pending} onClose={() => setPending(null)} title={pending ? `Pick ${pending.title}` : "Pick"}>
        {pending && (
          <form className="pl-form" onSubmit={(e) => (e.preventDefault(), void doPick(pending.entity === "custom" ? { entity: "custom", customLabel: pending.title } : { entity: pending.entity, entityId: pending.entityId }, { slot: slot || undefined, cost: cost.trim() ? Number(cost) : d.budget != null ? 0 : null }))}>
            {d.rules.slots?.length ? (
              <fieldset className="pl-slots"><legend className="label">Roster spot for {clockSeat?.name}</legend>
                {openSlots.map((s) => <label key={s} className={`chip${slot === s ? " on" : ""}`}><input type="radio" name="slot" value={s} checked={slot === s} onChange={() => setSlot(s)} /> {s}</label>)}
              </fieldset>
            ) : null}
            {d.budget != null && (
              <label className="field"><span>Cost (points) — {clockSeat ? d.budget - clockSeat.spent : d.budget} left</span><input className="input" type="number" min={0} value={cost} onChange={(e) => setCost(e.target.value)} placeholder="0" /></label>
            )}
            <button className="btn primary" disabled={busy}>Confirm pick</button>
          </form>
        )}
      </Sheet>

      <Sheet open={editOpen} onClose={() => setEditOpen(false)} title="Rename draft">
        <form className="pl-form" onSubmit={(e) => (e.preventDefault(), void rename())}>
          <label className="field"><span>Name</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required /></label>
          <button className="btn primary" disabled={busy}>Save</button>
        </form>
      </Sheet>

      <Sheet open={tOpen} onClose={() => setTOpen(false)} title="Make a tournament">
        <div className="pl-form">
          <p className="hint">Results are just for fun — they never change your ratings, rankings or Awards.</p>
          <button type="button" className="btn primary" onClick={() => void makeTournament("picks")} disabled={busy}>Every pick as an entrant ({d.picks.length})</button>
          {d.participants.filter((p) => p.picks.length).length >= 2 && (
            <button type="button" className="btn" onClick={() => void makeTournament("teams")} disabled={busy}>Team vs team ({d.participants.filter((p) => p.picks.length).length} teams)</button>
          )}
        </div>
      </Sheet>
    </div>
  );
}
