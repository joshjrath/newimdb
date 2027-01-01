"use client";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { useAction } from "@/components/useAction";
import { useToast } from "@/components/Toasts";
import type { Goal } from "@/lib/repo/eco/prefs";
import { GOAL_LABEL, GOAL_METRICS } from "./labels";

/** Goals for the year or a month, measured only from what you recorded (nothing is estimated). */
export function GoalsPanel({ initial, year, month }: { initial: Goal[]; year: string; month: string }) {
  const [goals, setGoals] = useState(initial);
  const [metric, setMetric] = useState<string>("books");
  const [period, setPeriod] = useState<"year" | "month">("year");
  const [target, setTarget] = useState("");
  const { busy, run } = useAction();
  const toast = useToast();
  const current = goals.filter((g) => (g.period === "year" ? g.periodKey === year : g.periodKey === month));
  const set = async (g: { metric: string; period: "year" | "month"; periodKey: string; target: number | null }, msg: string) => {
    const prev = goals.find((x) => x.metric === g.metric && x.period === g.period && x.periodKey === g.periodKey)?.target ?? null;
    const r = await run(() => eco<Goal[]>("goal.set", g));
    if (!r) return;
    setGoals(r);
    toast.push("ok", msg, { label: "Undo", run: async () => setGoals(await eco<Goal[]>("goal.set", { ...g, target: prev })) });
  };
  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const n = Number(target);
    if (!(n > 0)) return toast.push("error", "Pick a target above zero.");
    set({ metric, period, periodKey: period === "year" ? year : month, target: n }, "Goal saved.");
    setTarget("");
  };
  return (
    <section id="goals" className="goals panel stack" aria-labelledby="goals-h">
      <h2 id="goals-h" className="panel-title">Goals</h2>
      {current.length === 0 ? (
        <p className="hint">No goals for this year or month. Set one below: it counts only what you record.</p>
      ) : (
        <ul className="goal-list">
          {current.map((g) => {
            const pct = Math.min(100, Math.round((g.current / g.target) * 100));
            return (
              <li key={g.id}>
                <span className="goal-top">
                  <b>{GOAL_LABEL[g.metric] ?? g.metric}</b>
                  <small>{g.period === "year" ? g.periodKey : new Date(`${g.periodKey}-15`).toLocaleDateString(undefined, { month: "long", year: "numeric" })}</small>
                </span>
                <span className="goal-track" role="progressbar" aria-valuemin={0} aria-valuemax={g.target} aria-valuenow={g.current} aria-label={`${GOAL_LABEL[g.metric]}: ${g.current} of ${g.target}`}>
                  <span style={{ width: `${pct}%` }} />
                </span>
                <span className="goal-num">
                  {g.current.toLocaleString()} / {g.target.toLocaleString()} {pct >= 100 ? "✓" : ""}
                </span>
                <button className="btn small ghost" disabled={busy} onClick={() => set({ metric: g.metric, period: g.period, periodKey: g.periodKey, target: null }, "Goal removed.")} aria-label={`Remove goal ${GOAL_LABEL[g.metric]}`}>
                  ✕
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <form className="toolbar" onSubmit={add}>
        <label>
          <span className="visually-hidden">Goal</span>
          <select className="select" value={metric} onChange={(e) => setMetric(e.target.value)}>
            {GOAL_METRICS.map((m) => <option key={m} value={m}>{GOAL_LABEL[m]}</option>)}
          </select>
        </label>
        <label>
          <span className="visually-hidden">Period</span>
          <select className="select" value={period} onChange={(e) => setPeriod(e.target.value as "year" | "month")}>
            <option value="year">This year</option>
            <option value="month">This month</option>
          </select>
        </label>
        <label>
          <span className="visually-hidden">Target</span>
          <input className="input goal-target" inputMode="numeric" value={target} placeholder="Target" onChange={(e) => setTarget(e.target.value)} />
        </label>
        <button className="btn" disabled={busy || !target}>Set goal</button>
      </form>
    </section>
  );
}
