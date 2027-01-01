"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useEco } from "@/components/eco/hub/useEco";
import { eco } from "@/lib/client/eco";
import { CATEGORY_LABEL, type NotifyCategory } from "@/lib/intel/notify/categories";
import type { InboxItem } from "@/lib/intel/notify";
import type { Briefing } from "@/lib/intel/contracts";

type View = "inbox" | "unread" | "snoozed" | "dismissed";
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
type Snap = { before: { id: number; readAt: string | null; dismissedAt: string | null; snoozedUntil: string | null }[] };

/** The notification inbox: read, snooze, dismiss (all undoable), each with where it came from. */
export function Inbox({ enabled, items, briefing, background }: { enabled: boolean; items: InboxItem[]; briefing: Briefing | null; background: "on" | "frozen" | "jobs-off" }) {
  const { busy, run } = useEco();
  const [view, setView] = useState<View>("inbox");
  const [cat, setCat] = useState<string>("");
  const now = Date.now();
  const snoozed = (i: InboxItem) => !!i.snoozedUntil && Date.parse(i.snoozedUntil) > now;
  const shown = useMemo(
    () =>
      items.filter((i) => {
        if (cat && i.category !== cat) return false;
        if (view === "dismissed") return i.dismissed;
        if (i.dismissed) return false;
        if (view === "snoozed") return snoozed(i);
        if (snoozed(i)) return false;
        return view === "unread" ? !i.read : true;
      }),
    [items, view, cat],
  );
  const counts = {
    inbox: items.filter((i) => !i.dismissed && !snoozed(i)).length,
    unread: items.filter((i) => !i.dismissed && !snoozed(i) && !i.read).length,
    snoozed: items.filter((i) => !i.dismissed && snoozed(i)).length,
    dismissed: items.filter((i) => i.dismissed).length,
  };
  const undo = (r: Snap) => ({ action: "notify.restore", args: { before: r.before } });
  const act = (ids: number[], change: Record<string, unknown>, ok: string) => run<Snap>("notify.update", { ids, ...change }, { ok, undo });
  const snoozeFor = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

  return (
    <div className="nb">
      {!enabled && (
        <p className="nb-off" role="note">
          Notifications are off, so nothing new is added. <Link href="/studio/settings#ns-h">Turn them on in Settings</Link>. Your briefing below is always available.
        </p>
      )}
      {briefing && (
        <section className="panel nb-brief" aria-labelledby="nb-brief-h">
          <h2 id="nb-brief-h">Today&apos;s briefing <span className="hint">{briefing.date}</span></h2>
          <ul className="plain-list">
            {briefing.lines.map((l, i) => (
              <li key={i}><span className={`nb-cat c-${l.category}`}>{CATEGORY_LABEL[l.category as NotifyCategory]?.split(" ")[0] ?? l.category}</span> {l.href ? <Link href={l.href}>{l.text}</Link> : l.text}</li>
            ))}
          </ul>
          <p className="hint">From: {briefing.sources.map((s) => s.text).join(" · ")}.</p>
        </section>
      )}
      <div className="nb-bar">
        <div className="chips" role="tablist" aria-label="Which notifications">
          {(["inbox", "unread", "snoozed", "dismissed"] as View[]).map((v) => (
            <button key={v} type="button" role="tab" aria-selected={view === v} className={`chip${view === v ? " on" : ""}`} onClick={() => setView(v)}>
              {v[0].toUpperCase() + v.slice(1)} <span className="hint">{counts[v]}</span>
            </button>
          ))}
        </div>
        <label className="visually-hidden" htmlFor="nb-cat">Category</label>
        <select id="nb-cat" className="select small" value={cat} onChange={(e) => setCat(e.target.value)}>
          <option value="">All kinds</option>
          {Object.entries(CATEGORY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <button type="button" className="btn small" disabled={busy || !enabled} onClick={() => run<{ message: string }>("notify.check", {}, { ok: (r) => r.message })}>Check now</button>
        <button type="button" className="btn small ghost" disabled={busy || !counts.unread} onClick={() => run<Snap>("notify.readAll", {}, { ok: "All marked read.", undo })}>Mark all read</button>
      </div>
      {enabled && background !== "on" && (
        <p className="hint">{background === "frozen" ? "The data freeze is on, so the background check doesn't add anything; Check now does." : "Background jobs are off on this server; use Check now."}</p>
      )}
      {shown.length ? (
        <ul className="nb-list">
          {shown.map((i) => (
            <li key={i.id} className={`nb-item${i.read ? " is-read" : ""}`}>
              <div className="nb-top">
                <span className={`nb-cat c-${i.category}`}>{i.categoryLabel}</span>
                <span className="hint">{when(i.createdAt)}</span>
              </div>
              <h3 className="nb-title">{i.href ? <Link href={i.href} onClick={() => { if (!i.read) void eco("notify.update", { ids: [i.id], read: true }).catch(() => {}); }}>{i.title}</Link> : i.title}</h3>
              {i.body && <p className="nb-body">{i.body}</p>}
              {i.sources.length > 0 && <p className="hint nb-src">Source: {i.sources.map((s, k) => (s.href ? <Link key={k} href={s.href}>{s.text}</Link> : <span key={k}>{s.text}</span>)).reduce<React.ReactNode[]>((a, b, k) => (k ? [...a, " · ", b] : [b]), [])}</p>}
              {i.snoozedUntil && snoozed(i) && <p className="hint">Snoozed until {when(i.snoozedUntil)}</p>}
              <div className="nb-actions">
                {!i.dismissed && <button type="button" className="btn small ghost" disabled={busy} onClick={() => act([i.id], { read: !i.read }, i.read ? "Marked unread." : "Marked read.")}>{i.read ? "Mark unread" : "Mark read"}</button>}
                {!i.dismissed && !snoozed(i) && (
                  <>
                    <button type="button" className="btn small ghost" disabled={busy} onClick={() => act([i.id], { snoozeUntil: snoozeFor(1) }, "Snoozed for a day.")}>Snooze 1 day</button>
                    <button type="button" className="btn small ghost" disabled={busy} onClick={() => act([i.id], { snoozeUntil: snoozeFor(7) }, "Snoozed for a week.")}>1 week</button>
                  </>
                )}
                {snoozed(i) && <button type="button" className="btn small ghost" disabled={busy} onClick={() => act([i.id], { snoozeUntil: null }, "Unsnoozed.")}>Unsnooze</button>}
                {i.dismissed ? (
                  <button type="button" className="btn small ghost" disabled={busy} onClick={() => act([i.id], { dismiss: false }, "Back in your inbox.")}>Restore</button>
                ) : (
                  <button type="button" className="btn small ghost" disabled={busy} onClick={() => act([i.id], { dismiss: true }, "Dismissed.")}>Dismiss</button>
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint nb-empty">{view === "inbox" ? (enabled ? "Nothing here. Press Check now to look for reminders from your calendar, releases, services and spaces." : "Nothing here yet.") : `No ${view} notifications.`}</p>
      )}
    </div>
  );
}
