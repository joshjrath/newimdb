"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { eco } from "@/lib/client/eco";
import { useToast } from "@/components/Toasts";
import { TYPE_LABEL, type MediaType } from "@/lib/domain/types";
import type { LifePlan, LifePlanStep } from "@/lib/intel/planner";
import type { ApproveResult } from "@/lib/intel/planner/approve";
import { LeisureHintCard } from "@/components/s4/bridge/LeisureHintCard";

const BASIS: Record<string, string> = { verified: "Runtime on record", user: "Your estimate", assumed: "Typical length (assumed)", unknown: "No length on record" };
export const fmtMin = (m: number) => {
  const h = Math.floor(m / 60);
  const r = Math.round(m % 60);
  return h ? `${h} h${r ? ` ${r} min` : ""}` : `${r} min`;
};
const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const PER_UNIT: Partial<Record<MediaType, string>> = { tv: "per episode", anime: "per episode", book: "per page", manga: "per chapter", comic: "per issue" };

/** Inline "add your own estimate" for a step with no length on record. */
function EstimateForm({ step, onSaved }: { step: LifePlanStep; onSaved: () => void }) {
  const toast = useToast();
  const type = step.card.type;
  const [open, setOpen] = useState(false);
  const [hours, setHours] = useState("");
  const [scope, setScope] = useState<"main" | "full" | "per_unit">(type === "manga" || type === "comic" ? "per_unit" : "main");
  if (!open)
    return (
      <button type="button" className="btn small ghost" onClick={() => setOpen(true)}>
        Add my estimate
      </button>
    );
  const minutes = scope === "per_unit" ? Number(hours) : Number(hours) * 60;
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const r = await eco<{ before: unknown }>("planner.estimate", { mediaId: step.card.mediaId, minutes, scope });
      toast.push("ok", `Saved your estimate for ${step.card.title}.`, {
        label: "Undo",
        run: async () => {
          await eco("planner.estimateRestore", { mediaId: step.card.mediaId, before: r.before });
          onSaved();
        },
      });
      setOpen(false);
      onSaved();
    } catch (err) {
      toast.push("error", (err as Error).message);
    }
  };
  const id = `est-${step.card.mediaId}`;
  return (
    <form className="lp-est" onSubmit={save}>
      <label htmlFor={`${id}-s`} className="visually-hidden">What the estimate covers</label>
      <select id={`${id}-s`} className="select small" value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}>
        <option value="main">Main story / whole thing (hours)</option>
        <option value="full">Everything (hours)</option>
        {type !== "game" && <option value="per_unit">Minutes {PER_UNIT[type] ?? "per unit"}</option>}
      </select>
      <label htmlFor={`${id}-v`} className="visually-hidden">{scope === "per_unit" ? "Minutes" : "Hours"}</label>
      <input id={`${id}-v`} className="input small" type="number" min={scope === "per_unit" ? 1 : 0.5} step={scope === "per_unit" ? 1 : 0.5} required value={hours} onChange={(e) => setHours(e.target.value)} placeholder={scope === "per_unit" ? "min" : "h"} />
      <button className="btn small" disabled={!(minutes > 0)}>Save</button>
      <button type="button" className="btn small ghost" onClick={() => setOpen(false)}>Cancel</button>
    </form>
  );
}

/**
 * A plan, grouped by day, with each length labelled by how it's known. Steps are only
 * suggestions: ticking and approving is the one way they reach the calendar (once).
 */
export function PlanResult({ plan, mode, onChanged }: { plan: LifePlan; mode: string; onChanged: () => void }) {
  const toast = useToast();
  const schedulable = useMemo(() => plan.steps.map((s, i) => ({ s, i })).filter(({ s }) => s.on), [plan]);
  const [picked, setPicked] = useState<Set<number>>(() => new Set(schedulable.map(({ i }) => i)));
  const [busy, setBusy] = useState(false);
  type Step = { mediaId: number; on: string; what: string; minutes: number | null; kind: LifePlanStep["kind"]; startTime: string | null; spaceId: number | null; force?: boolean };
  const [conflicts, setConflicts] = useState<{ step: Step; title: string; reason: string }[]>([]);
  useEffect(() => setPicked(new Set(schedulable.map(({ i }) => i))), [schedulable]);

  const groups = useMemo(() => {
    const m = new Map<string, { s: LifePlanStep; i: number }[]>();
    plan.steps.forEach((s, i) => (m.get(s.on ?? "") ?? m.set(s.on ?? "", []).get(s.on ?? "")!).push({ s, i }));
    return [...m];
  }, [plan]);

  const approve = async () => {
    const steps: Step[] = [...picked].sort((a, b) => a - b).map((i) => plan.steps[i]).map((s) => ({ mediaId: s.card.mediaId!, on: s.on!, what: s.what, minutes: s.duration.minutes, kind: s.kind, startTime: s.startTime, spaceId: s.spaceId }));
    if (!steps.length) return;
    await send(steps);
  };
  const send = async (steps: Step[]) => {
    setBusy(true);
    try {
      const r = await eco<ApproveResult>("planner.approve", { mode, steps });
      const clashes = r.skipped.filter((x) => x.conflict).map((x) => {
        const step = steps.find((st) => st.mediaId === x.mediaId && st.on === x.on)!;
        return { step, title: plan.steps.find((p) => p.card.mediaId === x.mediaId)?.card.title ?? "A step", reason: x.reason };
      });
      setConflicts(clashes);
      const already = r.skipped.filter((x) => !x.conflict).length;
      const text = r.created.length
        ? `Added ${r.created.length} plan${r.created.length === 1 ? "" : "s"} to your calendar${already ? ` (${already} skipped: already there or in the past)` : ""}${clashes.length ? `; ${clashes.length} clash${clashes.length === 1 ? "es" : ""} need your decision` : ""}.`
        : clashes.length
          ? `Nothing added yet: ${clashes.length} step${clashes.length === 1 ? "" : "s"} clash with your calendar or working hours.`
          : "All of these are already on your calendar (or in the past); nothing was added.";
      toast.push(
        "ok",
        text,
        r.created.length
          ? {
              label: "Undo",
              run: async () => {
                try {
                  const u = await eco<{ removed: number; keptEdited: number }>("planner.unapprove", { created: r.created });
                  toast.push("info", `Removed ${u.removed} plan${u.removed === 1 ? "" : "s"}${u.keptEdited ? `; kept ${u.keptEdited} you'd changed` : ""}.`);
                  onChanged();
                } catch (e) {
                  toast.push("error", `Couldn't undo: ${(e as Error).message}`);
                }
              },
            }
          : undefined,
      );
      onChanged();
    } catch (e) {
      toast.push("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (plan.state !== "ok")
    return (
      <div className="lp-empty" role="status">
        <p>{plan.note}</p>
        {plan.basis && <p className="hint">Looked at: {plan.basis}.</p>}
        <LeisureHintCard hint={plan.ecosystem} />
      </div>
    );

  return (
    <div className="lp-result">
      <p className="lp-note">{plan.note}</p>
      <LeisureHintCard hint={plan.ecosystem} />
      <p className="hint">
        {fmtMin(plan.totals.knownMin)} with a known length
        {plan.totals.unknownSteps ? ` · ${plan.totals.unknownSteps} open session${plan.totals.unknownSteps === 1 ? "" : "s"} with no length on record` : ""}
        {plan.budgetMin ? ` · of ${fmtMin(plan.budgetMin)} you have` : ""}. Based on {plan.basis.charAt(0).toLowerCase() + plan.basis.slice(1)}.
      </p>
      {groups.map(([day, rows]) => (
        <section key={day || "unscheduled"} className="lp-day" aria-label={day ? dayLabel(day) : "In order, not scheduled"}>
          <h3 className="label">{day ? dayLabel(day) : "In order (not put on specific days)"}{rows[0].s.startTime ? ` · ${rows[0].s.startTime}` : ""}</h3>
          <ol className="lp-steps">
            {rows.map(({ s, i }) => (
              <li key={i} className="lp-step">
                {s.on ? (
                  <input type="checkbox" aria-label={`Include ${s.card.title}: ${s.what}`} checked={picked.has(i)} onChange={(e) => setPicked((p) => { const n = new Set(p); if (e.target.checked) n.add(i); else n.delete(i); return n; })} />
                ) : (
                  <span aria-hidden="true" />
                )}
                <div className="lp-body">
                  <div className="lp-title">
                    <Link href={s.card.href ?? "#"}>{s.card.title}</Link>
                    <span className={`kind-tag t-${s.card.type}`}>{TYPE_LABEL[s.card.type]}</span>
                  </div>
                  <div className="lp-what">{s.what}</div>
                  <div className="lp-meta">
                    <span className={`dur dur-${s.duration.basis}`} title={BASIS[s.duration.basis]}>{s.duration.minutes != null ? fmtMin(s.duration.minutes) : "Length unknown"}</span>
                    <span className="hint">{BASIS[s.duration.basis]}</span>
                    {s.startTime && <span className="hint">· from {s.startTime}</span>}
                    {s.card.line && <span className="hint">· {s.card.line}</span>}
                  </div>
                  {s.why.length > 0 && <ul className="lp-why">{s.why.map((w, k) => <li key={k}>{w.href ? <Link href={w.href}>{w.text}</Link> : w.text}</li>)}</ul>}
                  {s.duration.basis === "unknown" && s.card.type !== "movie" && s.card.type !== "tv" && s.card.type !== "anime" && <EstimateForm step={s} onSaved={onChanged} />}
                </div>
              </li>
            ))}
          </ol>
        </section>
      ))}
      {conflicts.length > 0 && (
        <div className="lp-conflicts" role="alert">
          <h3 className="label">Needs your decision</h3>
          <ul>
            {conflicts.map((c) => (
              <li key={`${c.step.mediaId}-${c.step.on}`}>
                <b>{c.title}</b> on {dayLabel(c.step.on)}{c.step.startTime ? ` at ${c.step.startTime}` : ""}: {c.reason}.{" "}
                <button type="button" className="btn small" disabled={busy} onClick={() => send([{ ...c.step, force: true }])}>Add anyway</button>{" "}
                <button type="button" className="btn small ghost" disabled={busy} onClick={() => send([{ ...c.step, startTime: null }])}>Add without a time</button>{" "}
                <button type="button" className="btn small ghost" onClick={() => setConflicts((l) => l.filter((x) => x !== c))}>Skip</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {schedulable.length > 0 ? (
        <div className="lp-actions">
          <button type="button" className="btn primary" disabled={busy || !picked.size} onClick={approve}>
            {busy ? "Adding…" : `Add ${picked.size} to calendar`}
          </button>
          <span className="hint">Nothing is scheduled until you add it. Adding the same step twice never duplicates it.</span>
        </div>
      ) : (
        <p className="hint">These aren&apos;t on specific days, so there&apos;s nothing to add to the calendar yet.</p>
      )}
    </div>
  );
}
