"use client";
import Link from "next/link";
import { useState } from "react";
import { useEco } from "@/components/eco/hub/useEco";
import { CATEGORY_LABEL, NOTIFY_CATEGORIES, type NotifyCategory, type NotifyPrefs } from "@/lib/intel/notify/categories";

/** Opt-in notification settings: categories, briefing frequency, quiet hours. In-app only. */
export function NotificationSettingsForm({ initial, timeZone, frozen, jobsOff }: { initial: NotifyPrefs; timeZone: string; frozen: boolean; jobsOff: boolean }) {
  const { busy, run } = useEco();
  const [p, setP] = useState(initial);
  const save = async (patch: Partial<NotifyPrefs>, ok: string) => {
    const next = { ...p, ...patch };
    setP(next);
    const r = await run<{ before: NotifyPrefs }>("notify.prefs", patch, { ok, undo: (res) => ({ action: "notify.prefs", args: res.before }) });
    if (!r) setP(p);
  };
  const toggleCat = (c: NotifyCategory, on: boolean) => save({ categories: on ? [...p.categories, c] : p.categories.filter((x) => x !== c) }, "Saved.");
  return (
    <section className="panel ns" aria-labelledby="ns-h">
      <h2 id="ns-h">Notifications &amp; briefing</h2>
      <p className="hint">Off unless you turn them on. Shown only inside Specular (the inbox and its top-bar button): no email, SMS or push, and nothing leaves your library.</p>
      <label className="ns-switch">
        <input type="checkbox" checked={p.enabled} disabled={busy} onChange={(e) => save({ enabled: e.target.checked }, e.target.checked ? "Notifications on." : "Notifications off.")} />
        <span>Turn on notifications</span>
      </label>
      <fieldset className="ns-cats" disabled={!p.enabled || busy}>
        <legend className="label">What to tell me about</legend>
        {NOTIFY_CATEGORIES.map((c) => (
          <label key={c} className="ns-cat">
            <input type="checkbox" checked={p.categories.includes(c)} onChange={(e) => toggleCat(c, e.target.checked)} />
            <span>{CATEGORY_LABEL[c]}</span>
          </label>
        ))}
      </fieldset>
      <div className="ns-row">
        <label className="field">
          <span>Briefing</span>
          <select className="select" value={p.frequency} disabled={!p.enabled || busy} onChange={(e) => save({ frequency: e.target.value as NotifyPrefs["frequency"] }, "Saved.")}>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly (first day of your week)</option>
          </select>
        </label>
        <label className="field">
          <span>Renewal reminders</span>
          <select className="select" value={p.renewalDays} disabled={!p.enabled || busy} onChange={(e) => save({ renewalDays: Number(e.target.value) }, "Saved.")}>
            {[1, 3, 7, 14, 30].map((d) => <option key={d} value={d}>{d} day{d === 1 ? "" : "s"} ahead</option>)}
          </select>
        </label>
        <label className="field">
          <span>Quiet from</span>
          <input className="input" type="time" value={p.quietStart} disabled={!p.enabled || busy} onChange={(e) => e.target.value && save({ quietStart: e.target.value }, "Saved.")} />
        </label>
        <label className="field">
          <span>until</span>
          <input className="input" type="time" value={p.quietEnd} disabled={!p.enabled || busy} onChange={(e) => e.target.value && save({ quietEnd: e.target.value }, "Saved.")} />
        </label>
      </div>
      <p className="hint">Times are in your time zone ({timeZone}). Same start and end means no quiet hours.</p>
      {frozen && !jobsOff && (
        <label className="ns-switch">
          <input type="checkbox" checked={p.duringFreeze} disabled={!p.enabled || busy} onChange={(e) => save({ duringFreeze: e.target.checked }, e.target.checked ? "Inbox notifications allowed during the data freeze." : "Paused during the data freeze again.")} />
          <span>Allow the background check during the data freeze (it only adds to your inbox; maintenance that edits records stays frozen)</span>
        </label>
      )}
      {p.enabled && (jobsOff || (frozen && !p.duringFreeze)) && (
        <p className="ns-warn blocked-note" role="note">
          {jobsOff ? "Background jobs are off on this server (BACKGROUND_JOBS=off), so new notifications only appear when you press Check now in the inbox." : "The data freeze is on, so the background check writes nothing. Press Check now in the inbox, or allow it above."}
        </p>
      )}
      <p><Link href="/notifications">Open the inbox</Link></p>
    </section>
  );
}
