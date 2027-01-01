"use client";
import { useCallback, useState } from "react";
import { eco } from "@/lib/client/eco";
import { useToast } from "@/components/Toasts";
import type { PlanMode } from "@/lib/intel/contracts";
import type { LifePlan } from "@/lib/intel/planner";
import { PlanResult } from "./PlanResult";
import { AvailabilityForm } from "./AvailabilityForm";

const MODES: { key: PlanMode; label: string; hint: string; budget: number | null; unit: "min" | "h" }[] = [
  { key: "tonight", label: "Tonight", hint: "One evening", budget: 180, unit: "min" },
  { key: "short-break", label: "Short break", hint: "A few minutes", budget: 30, unit: "min" },
  { key: "long-session", label: "Long session", hint: "A binge", budget: 300, unit: "min" },
  { key: "weekend", label: "Weekend", hint: "Saturday and Sunday", budget: 480, unit: "h" },
  { key: "week", label: "Week", hint: "Next 7 days", budget: 630, unit: "h" },
  { key: "month", label: "Month", hint: "Next 30 days", budget: 1800, unit: "h" },
  { key: "vacation", label: "Vacation", hint: "Pick the dates", budget: null, unit: "h" },
  { key: "backlog", label: "Backlog", hint: "Clear old plans", budget: 1260, unit: "h" },
  { key: "catch-up", label: "Catch up", hint: "Before a release", budget: null, unit: "min" },
  { key: "franchise", label: "Franchise", hint: "In order", budget: null, unit: "min" },
  { key: "together", label: "Together", hint: "With a space", budget: null, unit: "min" },
];

export interface PlannerChoices {
  spaces: { id: number; name: string }[];
  franchises: { id: number; name: string }[];
  releases: { id: number; label: string }[];
  today: string;
}

/** The planner on the Queue page: pick a mode and the time you have; approve what you like. */
export function PlannerPanel({ spaces, franchises, releases, today }: PlannerChoices) {
  const toast = useToast();
  const [mode, setMode] = useState<PlanMode>("tonight");
  const [amount, setAmount] = useState<string>("180");
  const [spaceId, setSpaceId] = useState<string>(spaces[0] ? String(spaces[0].id) : "");
  const [franchiseId, setFranchiseId] = useState<string>(franchises[0] ? String(franchises[0].id) : "");
  const [releaseId, setReleaseId] = useState<string>("");
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState("");
  const [result, setResult] = useState<{ plan: LifePlan; mode: PlanMode } | null>(null);
  const [busy, setBusy] = useState(false);
  const m = MODES.find((x) => x.key === mode)!;

  const pick = (k: PlanMode) => {
    setMode(k);
    const d = MODES.find((x) => x.key === k)!;
    setAmount(d.budget == null ? "" : d.unit === "h" ? String(d.budget / 60) : String(d.budget));
    setResult(null);
  };

  const args = useCallback(() => {
    const a: Record<string, unknown> = { mode };
    const n = Number(amount);
    if (amount !== "" && n > 0) a.budgetMin = Math.round(m.unit === "h" ? n * 60 : n);
    if (mode === "together" && spaceId) a.spaceId = Number(spaceId);
    if (mode === "franchise" && franchiseId) a.franchiseId = Number(franchiseId);
    if (mode === "catch-up" && releaseId) a.releaseEventId = Number(releaseId);
    if (mode === "vacation") {
      if (from) a.from = from;
      if (to) a.to = to;
    }
    return a;
  }, [mode, amount, m.unit, spaceId, franchiseId, releaseId, from, to]);

  const go = useCallback(
    async (e?: React.FormEvent) => {
      e?.preventDefault();
      setBusy(true);
      try {
        setResult({ plan: await eco<LifePlan>("planner.plan", args()), mode });
      } catch (err) {
        toast.push("error", (err as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [args, mode, toast],
  );

  const blocked = (mode === "together" && !spaceId) || (mode === "franchise" && !franchiseId);
  const budgetLabel = mode === "catch-up" ? "Minutes a day you can spare (optional)" : ["weekend", "week", "month", "vacation", "backlog", "franchise"].includes(mode) ? `Total hours you have${mode === "vacation" ? " (optional)" : ""}` : "Minutes you have";

  return (
    <section className="panel lp-panel" aria-labelledby="lp-h">
      <header className="lp-head">
        <div>
          <h2 id="lp-h">Planner</h2>
          <p className="hint">Realistic plans from your queue and what you&apos;re in the middle of. Lengths are labelled; games and reading are never given a made-up length.</p>
        </div>
      </header>
      <AvailabilityForm />
      <div className="lp-modes" role="radiogroup" aria-label="What to plan">
        {MODES.map((x) => (
          <button key={x.key} type="button" role="radio" aria-checked={mode === x.key} className={`chip lp-mode${mode === x.key ? " on" : ""}`} onClick={() => pick(x.key)}>
            <b>{x.label}</b>
            <small>{x.hint}</small>
          </button>
        ))}
      </div>
      <form className="lp-form" onSubmit={go}>
        {mode !== "together" && mode !== "franchise" && (
          <label className="field">
            <span>{budgetLabel}</span>
            <input className="input" type="number" min={m.unit === "h" ? 0.5 : 5} step={m.unit === "h" ? 0.5 : 5} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={m.budget == null ? "Any" : undefined} />
          </label>
        )}
        {(mode === "together" || mode === "franchise") && (
          <label className="field">
            <span>{mode === "franchise" ? "Minutes a day (optional)" : "Minutes (optional; your usual free time is used)"}</span>
            <input className="input" type="number" min={5} step={5} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Default" />
          </label>
        )}
        {mode === "together" && (
          spaces.length ? (
            <label className="field">
              <span>Space</span>
              <select className="select" value={spaceId} onChange={(e) => setSpaceId(e.target.value)}>
                {spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
          ) : <p className="hint">Create a space on the Together page first.</p>
        )}
        {mode === "franchise" && (
          franchises.length ? (
            <label className="field">
              <span>Franchise</span>
              <select className="select" value={franchiseId} onChange={(e) => setFranchiseId(e.target.value)}>
                {franchises.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
            </label>
          ) : <p className="hint">No franchises yet. Group titles into one on the Franchises page.</p>
        )}
        {mode === "catch-up" && (
          <label className="field">
            <span>Release</span>
            <select className="select" value={releaseId} onChange={(e) => setReleaseId(e.target.value)}>
              <option value="">The next one for something I&apos;m following</option>
              {releases.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
            </select>
          </label>
        )}
        {mode === "vacation" && (
          <>
            <label className="field">
              <span>From</span>
              <input className="input" type="date" min={today} value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label className="field">
              <span>To</span>
              <input className="input" type="date" min={from || today} value={to} onChange={(e) => setTo(e.target.value)} />
            </label>
          </>
        )}
        <button className="btn primary" disabled={busy || blocked}>{busy ? "Planning…" : "Suggest a plan"}</button>
      </form>
      <div aria-live="polite">{result && <PlanResult plan={result.plan} mode={result.mode} onChanged={() => go()} />}</div>
    </section>
  );
}
