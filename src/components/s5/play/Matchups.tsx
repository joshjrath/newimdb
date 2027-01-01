"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { eco } from "@/lib/client/eco";
import { useAction } from "@/components/useAction";
import { Poster } from "@/components/Poster";
import type { Candidate } from "@/lib/s5/play/entities";
import type { Factor, MatchupView, Position, SideView } from "@/lib/s5/play/matchups";
import { BASES, BASIS_LABEL, FACTOR_KEYS, FACTOR_LABEL, type Basis, type FactorKey } from "@/lib/s5/play/constants";
import { CandidateGrid, searchPool, useCandidateSearch, when } from "./shared";

const Disclaimer = () => (
  <p className="pl-disclaimer" role="note">
    <strong>Your opinion, not a fact.</strong> Matchups are your own reasoning. Every factor says where it comes from — documented, your rating, an assumption or speculation — and the conclusion is yours.
  </p>
);

function Portrait({ side, label }: { side: SideView; label: string }) {
  return (
    <div className={`mu-side${side.withheld ? " withheld" : ""}`}>
      <div className="mu-portrait">
        {side.withheld ? <div className="pl-art pl-hidden"><span aria-hidden="true">🔒</span></div> : <Poster url={side.imageUrl} title={side.name} />}
      </div>
      <strong>{side.href ? <Link href={side.href}>{side.name}</Link> : side.name}</strong>
      <small>{label}{side.version ? ` · ${side.version}` : side.versionHidden ? " · version hidden" : ""}</small>
    </div>
  );
}

export function MatchupsHome({ matchups, deleted, reveal }: { matchups: MatchupView[]; deleted: MatchupView[]; reveal: boolean }) {
  const router = useRouter();
  const { busy, run } = useAction();
  const [a, setA] = useState<Candidate | null>(null);
  const [b, setB] = useState<Candidate | null>(null);
  const search = useCandidateSearch((q) => searchPool("character", q, reveal), [reveal]);
  const choose = (c: Candidate) => (!a ? setA(c) : setB(c));
  const create = async () => {
    const r = await run(() => eco<{ id: number }>("play.matchup.create", { aCharacterId: a?.entityId ?? null, bCharacterId: b?.entityId ?? null, ...(reveal ? { reveal: true } : {}) }));
    if (r) router.push(`/arena/matchups/${r.id}${reveal ? "?spoilers=1" : ""}`);
  };
  return (
    <div className="pl-page">
      <Disclaimer />
      <section className="pl-hero" aria-labelledby="mu-t-new">
        <h2 id="mu-t-new">New matchup</h2>
        <div className="mu-pair">
          <button type="button" className={`mu-slot${a ? " set" : ""}`} onClick={() => setA(null)} aria-label={a ? `Side A: ${a.title} (tap to change)` : "Side A: choose below"}>{a ? a.title : "Choose side A"}</button>
          <span className="mu-vs" aria-hidden="true">VS</span>
          <button type="button" className={`mu-slot${b ? " set" : ""}`} onClick={() => setB(null)} aria-label={b ? `Side B: ${b.title} (tap to change)` : "Side B: choose below"}>{b ? b.title : "Choose side B"}</button>
        </div>
        <input className="input pl-search" type="search" placeholder="Search your characters…" aria-label="Search characters" value={search.q} onChange={(e) => search.setQ(e.target.value)} />
        <CandidateGrid items={search.items.slice(0, 12)} onPick={choose} label="Choose" />
        <button type="button" className="btn primary" disabled={busy || !a || !b} onClick={() => void create()}>Start the write-up</button>
        <p className="hint">Only characters you&apos;ve reached are offered. Pick the same character twice to compare two versions or forms.</p>
      </section>
      <section aria-labelledby="mu-t-list">
        <h2 id="mu-t-list">Your matchups</h2>
        {matchups.length === 0 ? (
          <div className="pl-empty"><strong>No matchups yet.</strong><span>Pick two characters above.</span></div>
        ) : (
          <ul className="pl-list" role="list">
            {matchups.map((m) => (
              <li key={m.id}>
                <Link href={`/arena/matchups/${m.id}${reveal ? "?spoilers=1" : ""}`} className="pl-tile mu-tile">
                  <div className="pl-tile-art" aria-hidden="true">
                    {[m.a, m.b].map((s, i) => <div key={i} className={`pl-art${s.withheld ? " pl-hidden" : ""}`}>{s.withheld ? <span>🔒</span> : <Poster url={s.imageUrl} title={s.name} />}</div>)}
                  </div>
                  <div className="pl-tile-body">
                    <strong>{m.title}</strong>
                    <span>{m.factors.length} factor{m.factors.length === 1 ? "" : "s"}{m.withheldFactors ? ` · ${m.withheldFactors} hidden` : ""}</span>
                    <span className="pl-status">{m.winner === "a" ? `Your call: ${m.a.name}` : m.winner === "b" ? `Your call: ${m.b.name}` : m.winner === "draw" ? "Your call: draw" : "Undecided"}</span>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      {deleted.length > 0 && (
        <details className="pl-deleted">
          <summary>Recently deleted ({deleted.length})</summary>
          <ul role="list">{deleted.map((m) => <li key={m.id}><span>{m.title} <small>deleted {when(m.deletedAt)}</small></span><button type="button" className="btn small" disabled={busy} onClick={async () => { if (await run(() => eco("play.matchup.restore", { id: m.id }), { ok: "Restored." })) router.refresh(); }}>Restore</button></li>)}</ul>
        </details>
      )}
    </div>
  );
}

type Draft = Omit<Factor, "id"> & { id?: string };
const blank = (key: FactorKey): Draft => ({ key, label: FACTOR_LABEL[key], a: "", b: "", edge: null, basis: "assumption", position: null });

function PositionPicker({ value, onChange, reveal }: { value: Position | null | undefined; onChange: (p: Position | null) => void; reveal: boolean }) {
  const [open, setOpen] = useState(!!value);
  const [titles, setTitles] = useState<Candidate[]>([]);
  const [q, setQ] = useState("");
  const [opts, setOpts] = useState<{ mediaId: number; title: string; episodes: { id: number; label: string }[]; units: { id: number; label: string }[] } | null>(null);
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => void searchPool("media", q, reveal).then(setTitles).catch(() => setTitles([])), 180);
    return () => clearTimeout(t);
  }, [q, open, reveal]);
  useEffect(() => {
    if (value?.mediaId && (!opts || opts.mediaId !== value.mediaId)) void eco<typeof opts>("play.positions", { mediaId: value.mediaId }).then(setOpts).catch(() => setOpts(null));
  }, [value?.mediaId, opts]);
  if (!open) return <button type="button" className="btn small ghost" onClick={() => setOpen(true)}>+ Tie to a story point</button>;
  return (
    <div className="mu-pos">
      {value?.mediaId && opts ? (
        <div className="pl-row">
          <span className="chip">{opts.title}</span>
          {(opts.episodes.length > 0 || opts.units.length > 0) && (
            <select className="select small" aria-label="Episode or chapter" value={value.episodeId ? `e${value.episodeId}` : value.unitId ? `u${value.unitId}` : ""} onChange={(e) => {
              const v = e.target.value;
              onChange({ mediaId: value.mediaId, episodeId: v.startsWith("e") ? Number(v.slice(1)) : null, unitId: v.startsWith("u") ? Number(v.slice(1)) : null });
            }}>
              <option value="">Whole title (hidden until you finish it)</option>
              {opts.episodes.map((e) => <option key={`e${e.id}`} value={`e${e.id}`}>{e.label}</option>)}
              {opts.units.map((u) => <option key={`u${u.id}`} value={`u${u.id}`}>{u.label}</option>)}
            </select>
          )}
          <button type="button" className="btn small ghost" onClick={() => (onChange(null), setOpen(false))}>Remove</button>
        </div>
      ) : (
        <div className="pl-row">
          <input className="input small" placeholder="Which title?" aria-label="Title for the story point" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="select small" aria-label="Choose title" value="" onChange={(e) => e.target.value && onChange({ mediaId: Number(e.target.value), episodeId: null, unitId: null })}>
            <option value="">{titles.length ? "Choose…" : "No matches"}</option>
            {titles.map((t) => <option key={t.entityId} value={t.entityId}>{t.title}</option>)}
          </select>
          <button type="button" className="btn small ghost" onClick={() => setOpen(false)}>Cancel</button>
        </div>
      )}
      <p className="hint">Hidden until you reach that point (transformations, late-story powers…).</p>
    </div>
  );
}

export function MatchupEditor({ initial, reveal }: { initial: MatchupView; reveal: boolean }) {
  const router = useRouter();
  const { busy, run } = useAction();
  const [m, setM] = useState(initial);
  const [title, setTitle] = useState(initial.title);
  const [aVersion, setAVersion] = useState(initial.a.version);
  const [bVersion, setBVersion] = useState(initial.b.version);
  const [aPos, setAPos] = useState<Position | null>(initial.a.versionPosition);
  const [bPos, setBPos] = useState<Position | null>(initial.b.versionPosition);
  const [conditions, setConditions] = useState(initial.conditions);
  const [factors, setFactors] = useState<Draft[]>(initial.factors);
  const [conclusion, setConclusion] = useState(initial.conclusion);
  const [winner, setWinner] = useState(initial.winner ?? "undecided");
  const locked = m.a.withheld || m.b.withheld || !!m.deletedAt;
  const upd = (i: number, patch: Partial<Draft>) => setFactors((xs) => xs.map((f, k) => (k === i ? { ...f, ...patch } : f)));
  const tally = factors.reduce((t, f) => (f.edge === "a" ? { ...t, a: t.a + 1 } : f.edge === "b" ? { ...t, b: t.b + 1 } : f.edge === "even" ? { ...t, even: t.even + 1 } : t), { a: 0, b: 0, even: 0 });
  const rv = reveal ? { reveal: true } : {};

  const save = async () => {
    const patch: Record<string, unknown> = {
      title, conditions, conclusion, winner,
      factors: factors.map((f) => ({ ...(f.id ? { id: f.id } : {}), key: f.key, label: f.label, a: f.a, b: f.b, edge: f.edge, basis: f.basis, ...(f.source ? { source: f.source } : {}), position: f.position ?? null })),
    };
    if (!m.a.versionHidden) Object.assign(patch, { aVersion, aPosition: aPos });
    if (!m.b.versionHidden) Object.assign(patch, { bVersion, bPosition: bPos });
    const v = await run(() => eco<MatchupView>("play.matchup.update", { id: m.id, patch, ...rv }), { ok: "Saved." });
    if (v) (setM(v), setFactors(v.factors));
  };
  const remove = async () => {
    if (!window.confirm("Move this matchup to Recently deleted?")) return;
    if (await run(() => eco("play.matchup.delete", { id: m.id }), { ok: "Moved to Recently deleted." })) router.push("/arena/matchups");
  };

  return (
    <div className="pl-page mu">
      <p className="pl-kicker"><Link href="/arena/matchups">Matchups</Link></p>
      {locked && !m.deletedAt ? (
        <div className="pl-banner warn" role="status">Part of this matchup is hidden by the Spoiler Shield. <Link href={`/arena/matchups/${m.id}?spoilers=1`}>Show spoilers to see and edit it</Link></div>
      ) : null}
      {m.deletedAt && <div className="pl-banner warn" role="status">This matchup is in Recently deleted. <button type="button" className="btn small" onClick={async () => { if (await run(() => eco("play.matchup.restore", { id: m.id }), { ok: "Restored." })) setM({ ...m, deletedAt: null }); }}>Restore</button></div>}
      <div className="mu-versus">
        <Portrait side={m.a} label="A" />
        <span className="mu-vs big" aria-hidden="true">VS</span>
        <Portrait side={m.b} label="B" />
      </div>
      <Disclaimer />
      {!locked && (
        <form className="mu-form" onSubmit={(e) => (e.preventDefault(), void save())}>
          <label className="field"><span>Title</span><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} required /></label>
          <div className="mu-versions">
            <div className="field"><span className="label">Side A version / form</span>
              {m.a.versionHidden ? <p className="hint">Hidden — tied to a story point you haven&apos;t reached. Kept as saved.</p> : <><input className="input" value={aVersion} onChange={(e) => setAVersion(e.target.value)} maxLength={120} placeholder="e.g. Start of series" /><PositionPicker value={aPos} onChange={setAPos} reveal={reveal} /></>}
            </div>
            <div className="field"><span className="label">Side B version / form</span>
              {m.b.versionHidden ? <p className="hint">Hidden — tied to a story point you haven&apos;t reached. Kept as saved.</p> : <><input className="input" value={bVersion} onChange={(e) => setBVersion(e.target.value)} maxLength={120} placeholder="e.g. After training arc" /><PositionPicker value={bPos} onChange={setBPos} reveal={reveal} /></>}
            </div>
          </div>
          <label className="field"><span>Conditions &amp; custom rules</span><textarea className="textarea pl-short" value={conditions} onChange={(e) => setConditions(e.target.value)} maxLength={4000} placeholder="Where, prep time, win condition…" /></label>

          <section aria-labelledby="mu-t-f">
            <div className="pl-sec-head">
              <h2 id="mu-t-f">Factors</h2>
              <span className="mu-tally" aria-label="Tally of your factor labels">A {tally.a} · Even {tally.even} · B {tally.b} <small>(a count of your labels, not a verdict)</small></span>
            </div>
            {m.withheldFactors > 0 && <p className="hint">{m.withheldFactors} factor{m.withheldFactors === 1 ? " is" : "s are"} hidden (tied to story points you haven&apos;t reached) and kept as saved.</p>}
            <ol className="mu-factors">
              {factors.map((f, i) => (
                <li key={f.id ?? `new-${i}`} className={`mu-factor b-${f.basis}`} data-testid="factor">
                  <div className="pl-row">
                    <select className="select small" aria-label="Factor" value={f.key} onChange={(e) => upd(i, { key: e.target.value as FactorKey, label: FACTOR_LABEL[e.target.value as FactorKey] })}>{FACTOR_KEYS.map((k) => <option key={k} value={k}>{FACTOR_LABEL[k]}</option>)}</select>
                    {f.key === "custom" && <input className="input small" aria-label="Custom factor name" value={f.label} onChange={(e) => upd(i, { label: e.target.value })} maxLength={80} />}
                    <button type="button" className="btn small ghost" aria-label="Remove factor" onClick={() => setFactors((xs) => xs.filter((_, k) => k !== i))}>✕</button>
                  </div>
                  <div className="mu-ab">
                    <input className="input" aria-label={`${f.label}: side A`} placeholder={`${m.a.name}…`} value={f.a} onChange={(e) => upd(i, { a: e.target.value })} maxLength={1000} />
                    <div className="mu-edge" role="radiogroup" aria-label="Edge">
                      {(["a", "even", "b"] as const).map((x) => <button key={x} type="button" role="radio" aria-checked={f.edge === x} className={f.edge === x ? "on" : ""} onClick={() => upd(i, { edge: f.edge === x ? null : x })}>{x === "even" ? "=" : x.toUpperCase()}</button>)}
                    </div>
                    <input className="input" aria-label={`${f.label}: side B`} placeholder={`${m.b.name}…`} value={f.b} onChange={(e) => upd(i, { b: e.target.value })} maxLength={1000} />
                  </div>
                  <div className="mu-basis" role="radiogroup" aria-label="Basis">
                    {BASES.map((b: Basis) => <button key={b} type="button" role="radio" aria-checked={f.basis === b} className={`chip b-${b}${f.basis === b ? " on" : ""}`} onClick={() => upd(i, { basis: b })}>{BASIS_LABEL[b]}</button>)}
                  </div>
                  {f.basis === "documented" && <input className="input small" aria-label="Source" placeholder="Where it's shown (episode, chapter, guidebook…)" value={f.source ?? ""} onChange={(e) => upd(i, { source: e.target.value })} maxLength={500} />}
                  <PositionPicker value={f.position} onChange={(p) => upd(i, { position: p })} reveal={reveal} />
                </li>
              ))}
            </ol>
            <div className="chip-row">
              {(["abilities", "strengths", "weaknesses", "intelligence", "speed", "durability", "experience", "equipment", "custom"] as FactorKey[]).map((k) => (
                <button key={k} type="button" className="chip" onClick={() => setFactors((xs) => [...xs, blank(k)])}>+ {FACTOR_LABEL[k]}</button>
              ))}
            </div>
          </section>

          <label className="field"><span>Your conclusion</span><textarea className="textarea pl-short" value={conclusion} onChange={(e) => setConclusion(e.target.value)} maxLength={8000} placeholder="Who you think wins, and why — in your words." /></label>
          <div className="mu-winner" role="radiogroup" aria-label="Your call">
            {([["a", m.a.name], ["draw", "Draw"], ["undecided", "Undecided"], ["b", m.b.name]] as const).map(([v, l]) => (
              <button key={v} type="button" role="radio" aria-checked={winner === v} className={`chip${winner === v ? " on" : ""}`} onClick={() => setWinner(v)}>{l}</button>
            ))}
          </div>
          <div className="toolbar">
            <button className="btn primary" disabled={busy}>Save</button>
            <button type="button" className="btn small danger" disabled={busy} onClick={() => void remove()}>Delete</button>
          </div>
        </form>
      )}
    </div>
  );
}
