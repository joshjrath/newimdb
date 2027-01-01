"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { useAction } from "@/components/useAction";
import { Sheet } from "@/components/ui/Sheet";
import type { TournamentSummary } from "@/lib/s5/play/tournaments";
import type { Candidate, PlayCard } from "@/lib/s5/play/entities";
import { POOL_LABEL, type Pool } from "@/lib/s5/play/constants";
import { CandidateGrid, CardArt, ENTITY_LABEL, searchPool, useCandidateSearch, when } from "./shared";

type Picked = PlayCard & { key: string };
const POOL_CHOICES: Pool[] = ["mixed", "character", "anime", "movie", "tv", "game", "reading", "franchise", "faction"];
const nextPow2 = (n: number) => {
  let s = 2;
  while (s < n) s *= 2;
  return s;
};

export function TournamentsHome({ tournaments, deleted, drafts, reveal, prefill = [] }: { tournaments: TournamentSummary[]; deleted: TournamentSummary[]; drafts: { id: number; name: string; picks: number; seats: number }[]; reveal: boolean; prefill?: PlayCard[] }) {
  const router = useRouter();
  const { busy, run } = useAction();
  const [open, setOpen] = useState(prefill.length > 0);
  const [name, setName] = useState("");
  const [pool, setPool] = useState<Pool>("mixed");
  const [picked, setPicked] = useState<Picked[]>(() => prefill.map((c) => ({ ...c, key: `${c.entity}:${c.entityId ?? c.title.toLowerCase()}` })));
  const [custom, setCustom] = useState("");
  const [seeding, setSeeding] = useState<"manual" | "random">("manual");
  const [format, setFormat] = useState<"single" | "groups">("single");
  const [groupCount, setGroupCount] = useState(2);
  const [advance, setAdvance] = useState(2);
  const [draftId, setDraftId] = useState<number | "">("");
  const [draftMode, setDraftMode] = useState<"picks" | "teams">("picks");
  const keyOf = (c: PlayCard) => `${c.entity}:${c.entityId ?? c.title.toLowerCase()}`;
  const search = useCandidateSearch((q) => searchPool(pool, q, reveal), [pool, reveal]);
  const shown = search.items.filter((c) => !picked.some((p) => p.key === keyOf(c)));
  const add = (c: Candidate | PlayCard) => setPicked((x) => (x.some((p) => p.key === keyOf(c)) || x.length >= 64 ? x : [...x, { ...c, key: keyOf(c) }]));
  const move = (i: number, d: -1 | 1) => setPicked((x) => {
    const y = [...x];
    const j = i + d;
    if (j < 0 || j >= y.length) return x;
    [y[i], y[j]] = [y[j], y[i]];
    return y;
  });
  const n = picked.length;
  const size = n >= 2 ? nextPow2(n) : 0;

  const create = async () => {
    const groups = format === "groups" ? { count: groupCount, advance } : undefined;
    const r = draftId
      ? await run(() => eco<{ id: number }>("play.tournament.fromDraft", { draftId, mode: draftMode, seeding, format, ...(groups ? { groups } : {}), ...(name.trim() ? { name } : {}) }))
      : await run(() =>
          eco<{ id: number }>("play.tournament.create", {
            name, seeding, format, ...(groups ? { groups } : {}), ...(reveal ? { reveal: true } : {}),
            entrants: picked.map((p) => (p.entity === "custom" ? { entity: "custom", customLabel: p.title } : { entity: p.entity, entityId: p.entityId })),
          }),
        );
    if (r) router.push(`/arena/tournaments/${r.id}`);
  };
  const restore = async (id: number) => {
    if (await run(() => eco("play.tournament.restore", { id }), { ok: "Restored." })) router.refresh();
  };

  return (
    <div className="pl-page">
      <div className="pl-hero pl-hero-t">
        <div className="pl-hero-head">
          <div>
            <h2>Settle it with a bracket</h2>
            <p className="hint">Titles, characters, franchises, factions or anything you type. 4 to 64 entrants — odd numbers get byes.</p>
          </div>
          <button type="button" className="btn primary" onClick={() => setOpen(true)}>New tournament</button>
        </div>
      </div>

      <section aria-labelledby="pl-t-list">
        <h2 id="pl-t-list">Your tournaments</h2>
        {tournaments.length === 0 ? (
          <div className="pl-empty"><strong>No tournaments yet.</strong><span>Start one here, or make one from a finished draft.</span></div>
        ) : (
          <ul className="pl-list" role="list">
            {tournaments.map((t) => (
              <li key={t.id}>
                <Link href={`/arena/tournaments/${t.id}`} className="pl-tile">
                  <div className="pl-tile-art" aria-hidden="true">{t.art.map((c, i) => <CardArt key={i} card={c} />)}</div>
                  <div className="pl-tile-body">
                    <strong>{t.name}</strong>
                    <span>{t.entrants} entrants · {t.format === "groups" ? "Groups + knockout" : "Single elimination"}</span>
                    {t.status === "complete" && t.champion ? (
                      <span className="pl-status s-complete">🏆 {t.champion.title}</span>
                    ) : (
                      <span className={`pl-status s-${t.status}`}>{t.status === "setup" ? "Seeding" : `${t.decided} of ${t.matches} results`}</span>
                    )}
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
          <ul role="list">{deleted.map((t) => <li key={t.id}><span>{t.name} <small>deleted {when(t.deletedAt)}</small></span><button type="button" className="btn small" disabled={busy} onClick={() => void restore(t.id)}>Restore</button></li>)}</ul>
        </details>
      )}

      <Sheet open={open} onClose={() => setOpen(false)} title="New tournament">
        <div className="pl-form">
          <label className="field"><span>Name</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder={draftId ? "Leave empty to name it after the draft" : "e.g. Best anime opening of all time"} /></label>
          {drafts.length > 0 && (
            <label className="field"><span>From a draft (optional)</span>
              <select className="select" value={draftId} onChange={(e) => setDraftId(e.target.value ? Number(e.target.value) : "")}>
                <option value="">— No, pick entrants —</option>
                {drafts.map((d) => <option key={d.id} value={d.id}>{d.name} ({d.picks} picks)</option>)}
              </select>
            </label>
          )}
          {draftId ? (
            <div className="seg" role="radiogroup" aria-label="Entrants from the draft">
              <button type="button" className={`seg-b${draftMode === "picks" ? " on" : ""}`} onClick={() => setDraftMode("picks")}>Every pick</button>
              <button type="button" className={`seg-b${draftMode === "teams" ? " on" : ""}`} onClick={() => setDraftMode("teams")}>Team vs team</button>
            </div>
          ) : (
            <>
              <div className="pl-row">
                <select className="select small" aria-label="Search in" value={pool} onChange={(e) => setPool(e.target.value as Pool)}>{POOL_CHOICES.map((p) => <option key={p} value={p}>{POOL_LABEL[p]}</option>)}</select>
                <input className="input" type="search" aria-label="Search entrants" placeholder="Search your library…" value={search.q} onChange={(e) => search.setQ(e.target.value)} />
              </div>
              <CandidateGrid items={shown.slice(0, 18)} onPick={add} label="Add" />
              <form className="pl-row" onSubmit={(e) => { e.preventDefault(); if (custom.trim()) add({ entity: "custom", entityId: null, title: custom.trim(), subtitle: "Custom", imageUrl: null, href: null, withheld: false }); setCustom(""); }}>
                <input className="input" aria-label="Custom entrant" placeholder="Add a custom entrant…" value={custom} onChange={(e) => setCustom(e.target.value)} maxLength={120} />
                <button className="btn small" disabled={!custom.trim()}>Add</button>
              </form>
              <div>
                <p className="label">Entrants {n ? `(${n}) — seed order, top is #1` : ""}</p>
                {n === 0 ? <p className="pl-empty-s">Tap results above to add them.</p> : (
                  <ol className="pl-seeds" data-testid="seed-list">
                    {picked.map((p, i) => (
                      <li key={p.key}>
                        <span className="pl-seed">{i + 1}</span>
                        <span className="pl-seed-t">{p.title} <small>{ENTITY_LABEL[p.entity]}</small></span>
                        <button type="button" className="btn small ghost" aria-label={`Move ${p.title} up`} onClick={() => move(i, -1)} disabled={i === 0}>↑</button>
                        <button type="button" className="btn small ghost" aria-label={`Move ${p.title} down`} onClick={() => move(i, 1)} disabled={i === n - 1}>↓</button>
                        <button type="button" className="btn small ghost" aria-label={`Remove ${p.title}`} onClick={() => setPicked((x) => x.filter((y) => y.key !== p.key))}>✕</button>
                      </li>
                    ))}
                  </ol>
                )}
                {n >= 2 && format === "single" && <p className="hint">{size}-slot bracket{size > n ? `, ${size - n} bye${size - n === 1 ? "" : "s"} for the top seeds` : ""}.</p>}
              </div>
            </>
          )}
          <div className="pl-row">
            <label className="field"><span>Seeding</span>
              <select className="select" value={seeding} onChange={(e) => setSeeding(e.target.value as "manual" | "random")}><option value="manual">As listed</option><option value="random">Random draw</option></select>
            </label>
            <label className="field"><span>Format</span>
              <select className="select" value={format} onChange={(e) => setFormat(e.target.value as "single" | "groups")}><option value="single">Single elimination</option><option value="groups">Groups, then knockout</option></select>
            </label>
          </div>
          {format === "groups" && (
            <div className="pl-row">
              <label className="field"><span>Groups</span><input className="input" type="number" min={2} max={8} value={groupCount} onChange={(e) => setGroupCount(Number(e.target.value))} /></label>
              <label className="field"><span>Advance from each</span><input className="input" type="number" min={1} max={8} value={advance} onChange={(e) => setAdvance(Number(e.target.value))} /></label>
            </div>
          )}
          <button type="button" className="btn primary" disabled={busy || (!draftId && (n < 2 || !name.trim()))} onClick={() => void create()}>Create bracket</button>
        </div>
      </Sheet>
    </div>
  );
}
