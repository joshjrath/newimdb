"use client";
import { useEffect, useState } from "react";
import { eco } from "@/lib/client/eco";
import { useToast } from "@/components/Toasts";
import type { Availability, Window } from "@/lib/intel/planner/availability";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * Your free time, for the planner: working hours (never planned over), one leisure window per
 * weekday, and an optional daily limit. Saved only when you press Save; Undo puts the old one back.
 */
export function AvailabilityForm({ onSaved }: { onSaved?: () => void }) {
  const toast = useToast();
  const [a, setA] = useState<Availability | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open && !a) eco<Availability>("planner.availability", {}).then(setA, () => setA({ workDays: [1, 2, 3, 4, 5], work: null, leisure: {}, dailyCapMin: null, configured: false }));
  }, [open, a]);

  const leisureOf = (d: number): Window | null => a?.leisure[String(d)]?.[0] ?? null;
  const setLeisure = (d: number, w: Window | null) => setA((x) => (x ? { ...x, leisure: { ...x.leisure, [String(d)]: w ? [w] : [] } } : x));
  const save = async () => {
    if (!a) return;
    setBusy(true);
    try {
      const leisure = Object.fromEntries(Object.entries(a.leisure).filter(([, v]) => v.length && v[0].start < v[0].end));
      const r = await eco<{ before: Availability; after: Availability }>("planner.setAvailability", { workDays: a.workDays, work: a.work, leisure, dailyCapMin: a.dailyCapMin });
      setA(r.after);
      toast.push("ok", "Free time saved. New plans use it.", { label: "Undo", run: () => eco("planner.restoreAvailability", { before: r.before.configured ? r.before : null }).then(() => { setA(null); toast.push("info", "Undone."); onSaved?.(); }) });
      onSaved?.();
    } catch (e) {
      toast.push("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="lp-avail" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>Your free time{a?.configured ? "" : " (not set: plans use the time you enter)"}</summary>
      {!a ? (
        <p className="hint">Loading…</p>
      ) : (
        <div className="planner-hours">
          <fieldset>
            <legend className="label">Working days</legend>
            {DAYS.map((d, i) => (
              <label key={d} className="check">
                <input type="checkbox" checked={a.workDays.includes(i)} onChange={(e) => setA({ ...a, workDays: e.target.checked ? [...a.workDays, i].sort() : a.workDays.filter((x) => x !== i) })} /> {d}
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend className="label">Working hours</legend>
            <label>From <input className="input small" type="time" value={a.work?.start ?? ""} onChange={(e) => setA({ ...a, work: e.target.value ? { start: e.target.value, end: a.work?.end ?? "17:00" } : null })} /></label>
            <label>to <input className="input small" type="time" value={a.work?.end ?? ""} onChange={(e) => setA({ ...a, work: a.work ? { ...a.work, end: e.target.value } : { start: "09:00", end: e.target.value } })} /></label>
          </fieldset>
          <fieldset>
            <legend className="label">Leisure time (plans go here)</legend>
            {DAYS.map((d, i) => {
              const w = leisureOf(i);
              return (
                <span key={d} className="lp-leisure">
                  <b>{d}</b>
                  <input aria-label={`${d} leisure from`} className="input small" type="time" value={w?.start ?? ""} onChange={(e) => setLeisure(i, e.target.value ? { start: e.target.value, end: w?.end ?? "23:00" } : null)} />
                  –
                  <input aria-label={`${d} leisure until`} className="input small" type="time" value={w?.end ?? ""} onChange={(e) => setLeisure(i, w ? { ...w, end: e.target.value } : { start: "19:00", end: e.target.value })} />
                </span>
              );
            })}
          </fieldset>
          <label>
            At most <input className="input small" type="number" min={15} max={1440} step={15} value={a.dailyCapMin ?? ""} placeholder="—" onChange={(e) => setA({ ...a, dailyCapMin: e.target.value ? Number(e.target.value) : null })} /> minutes of plans a day
          </label>
          <div>
            <button type="button" className="btn small primary" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save free time"}</button>
          </div>
        </div>
      )}
    </details>
  );
}
