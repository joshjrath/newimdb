"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { useAction } from "@/components/useAction";
import { Sheet } from "@/components/ui/Sheet";
import type { DraftSummary, DraftTemplate } from "@/lib/s5/play/drafts";
import { POOL_LABEL, POOLS, type Pool } from "@/lib/s5/play/constants";
import { MEDIA_TYPES, TYPE_LABEL, type MediaType } from "@/lib/domain/types";
import { CardArt, when } from "./shared";

const TEMPLATE_ICON: Record<string, string> = { "anime-protagonists": "⚔️", villains: "🦹", superheroes: "🦸", "all-time": "🏆", "anime-cast": "🎭", gaming: "🎮", crossover: "🌀" };
const ROLE_OPTS = [["", "Any role"], ["protagonist", "Protagonists"], ["antagonist", "Antagonists / villains"], ["supporting", "Supporting"]] as const;

export function DraftsHome({ drafts, deleted, templates }: { drafts: DraftSummary[]; deleted: DraftSummary[]; templates: DraftTemplate[] }) {
  const router = useRouter();
  const { busy, run } = useAction();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [pool, setPool] = useState<Pool>("character");
  const [rounds, setRounds] = useState(5);
  const [seats, setSeats] = useState("You");
  const [orderMode, setOrderMode] = useState<"snake" | "linear">("snake");
  const [role, setRole] = useState("");
  const [kinds, setKinds] = useState<MediaType[]>([]);
  const [slots, setSlots] = useState("");
  const [budget, setBudget] = useState("");
  const [description, setDescription] = useState("");

  const fromTemplate = async (key: string) => {
    const r = await run(() => eco<{ id: number }>("play.draft.fromTemplate", { key }));
    if (r) router.push(`/arena/drafts/${r.id}`);
  };
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    const slotList = slots.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
    const r = await run(() =>
      eco<{ id: number }>("play.draft.create", {
        name, pool, rounds, orderMode,
        participants: seats.split(/[,\n]/).map((s) => s.trim()).filter(Boolean),
        budget: budget.trim() ? Number(budget) : null,
        rules: { ...(role ? { role } : {}), ...(kinds.length ? { kinds } : {}), ...(slotList.length ? { slots: slotList } : {}), ...(description.trim() ? { description } : {}) },
      }),
    );
    if (r) router.push(`/arena/drafts/${r.id}`);
  };
  const restore = async (id: number) => {
    if (await run(() => eco("play.draft.restore", { id }), { ok: "Restored." })) router.refresh();
  };

  return (
    <div className="pl-page">
      <section className="pl-hero" aria-labelledby="pl-t-templates">
        <div className="pl-hero-head">
          <h2 id="pl-t-templates">Start a draft in one tap</h2>
          <button type="button" className="btn primary" onClick={() => setOpen(true)}>Custom draft</button>
        </div>
        <ul className="pl-templates" role="list">
          {templates.map((t) => (
            <li key={t.key}>
              <button type="button" className="pl-template" disabled={busy} onClick={() => void fromTemplate(t.key)}>
                <span className="pl-template-i" aria-hidden="true">{TEMPLATE_ICON[t.key] ?? "✨"}</span>
                <strong>{t.name}</strong>
                <span>{t.blurb}</span>
                <small>{POOL_LABEL[t.pool]} · {t.rounds} rounds</small>
              </button>
            </li>
          ))}
        </ul>
        <p className="hint">Seats are local names — you and whoever&apos;s in the room. There are no invitations or accounts; nothing is shared. Picks never change your ratings or rankings.</p>
      </section>

      <section aria-labelledby="pl-t-drafts">
        <h2 id="pl-t-drafts">Your drafts</h2>
        {drafts.length === 0 ? (
          <div className="pl-empty">
            <strong>No drafts yet.</strong>
            <span>Pick a template above — you&apos;ll be drafting in seconds.</span>
          </div>
        ) : (
          <ul className="pl-list" role="list">
            {drafts.map((d) => (
              <li key={d.id}>
                <Link href={`/arena/drafts/${d.id}`} className="pl-tile">
                  <div className="pl-tile-art" aria-hidden="true">
                    {d.art.length ? d.art.map((c, i) => <CardArt key={i} card={c} />) : <div className="pl-art pl-ph">{TEMPLATE_ICON[d.template ?? ""] ?? "✨"}</div>}
                  </div>
                  <div className="pl-tile-body">
                    <strong>{d.name}</strong>
                    <span>{d.poolLabel} · {d.seats} seat{d.seats === 1 ? "" : "s"}</span>
                    <span className={`pl-status s-${d.status}`}>{d.status === "complete" ? "Complete" : d.status === "drafting" ? `Pick ${d.picks + 1} of ${d.total}` : "Ready to draft"}</span>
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
          <ul role="list">
            {deleted.map((d) => (
              <li key={d.id}>
                <span>{d.name} <small>deleted {when(d.deletedAt)}</small></span>
                <button type="button" className="btn small" disabled={busy} onClick={() => void restore(d.id)}>Restore</button>
              </li>
            ))}
          </ul>
        </details>
      )}

      <Sheet open={open} onClose={() => setOpen(false)} title="Custom draft">
        <form className="pl-form" onSubmit={create}>
          <label className="field"><span>Name</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} placeholder="e.g. Ultimate heist crew" /></label>
          <label className="field"><span>Draft from</span>
            <select className="select" value={pool} onChange={(e) => setPool(e.target.value as Pool)}>
              {POOLS.map((p) => <option key={p} value={p}>{POOL_LABEL[p]}</option>)}
            </select>
          </label>
          <div className="pl-row">
            <label className="field"><span>Rounds</span><input className="input" type="number" min={1} max={50} value={rounds} onChange={(e) => setRounds(Number(e.target.value))} /></label>
            <label className="field"><span>Order</span>
              <select className="select" value={orderMode} onChange={(e) => setOrderMode(e.target.value as "snake" | "linear")}>
                <option value="snake">Snake (1→n, n→1)</option>
                <option value="linear">Linear (1→n every round)</option>
              </select>
            </label>
          </div>
          <label className="field"><span>Seats (comma-separated; first is you)</span><input className="input" value={seats} onChange={(e) => setSeats(e.target.value)} /></label>
          <details className="pl-more">
            <summary>Rules &amp; restrictions (optional)</summary>
            {pool === "character" || pool === "mixed" ? (
              <label className="field"><span>Role</span>
                <select className="select" value={role} onChange={(e) => setRole(e.target.value)}>{ROLE_OPTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
              </label>
            ) : null}
            <fieldset className="pl-kinds"><legend className="label">Formats</legend>
              {MEDIA_TYPES.map((k) => (
                <label key={k} className="chip"><input type="checkbox" checked={kinds.includes(k)} onChange={(e) => setKinds((x) => (e.target.checked ? [...x, k] : x.filter((y) => y !== k)))} /> {TYPE_LABEL[k]}</label>
              ))}
            </fieldset>
            <label className="field"><span>Roster spots (comma-separated, at least one per round)</span><input className="input" value={slots} onChange={(e) => setSlots(e.target.value)} placeholder="Leader, Tank, Healer…" /></label>
            <label className="field"><span>Budget per seat (points)</span><input className="input" type="number" min={1} value={budget} onChange={(e) => setBudget(e.target.value)} placeholder="No budget" /></label>
            <label className="field"><span>House rules</span><textarea className="textarea pl-short" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} /></label>
          </details>
          <button className="btn primary" disabled={busy || !name.trim()}>Create draft</button>
        </form>
      </Sheet>
    </div>
  );
}
