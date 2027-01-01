"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { eco } from "@/lib/client/eco";
import { ApiError } from "@/lib/client/api";
import { useToast } from "@/components/Toasts";
import { mediaHref } from "@/lib/domain/links";
import { TYPE_LABEL, type MediaType } from "@/lib/domain/types";
import type { Plan, ReleaseEvent } from "@/lib/repo/eco/plans";
import { addDays, certaintyOf, CERTAINTY_LABEL, describeReleaseDate, parseDay } from "./calendarModel";
import { layoutDay, lengthOf, nudge, snap, toHHMM, visibleHours } from "./slots";

type Entry = { key: string; day: string; title: string; type: string; line: string; together: boolean; mediaId: number };
export type Suggestion = { state: "ok" | "insufficient" | "empty" | "unavailable"; steps: { mediaId: number | null; title: string; type: string; what: string; minutes: number | null; basis: string; why: string[] }[]; note?: string };

const HOUR_PX = 40;
const dayShort = (d: string) => parseDay(d).toLocaleDateString(undefined, { weekday: "short", day: "numeric" });
const dayLong = (d: string) => parseDay(d).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });

/**
 * The week as time slots. Three layers stay apart: official releases (top strip, read-only),
 * your plans (the only thing you can move: drag, keyboard, or the buttons), and what you actually
 * did (bottom, read-only history). Overlapping plans sit side by side; the same title twice on one
 * day asks before it's scheduled.
 */
export function WeekSlots({ days, today, plans: initial, releases, entries, layers, approved, suggest, onOpen, onNew }: {
  days: string[];
  today: string;
  plans: Plan[];
  releases: ReleaseEvent[];
  entries: Entry[];
  layers: { releases: boolean; plans: boolean; did: boolean };
  approved: Record<number, string>;
  suggest: Suggestion | null;
  onOpen: (p: Plan) => void;
  onNew: (day: string, time: string | null) => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const [plans, setPlans] = useState(initial);
  useEffect(() => setPlans(initial), [initial]);
  const [active, setActive] = useState(days.includes(today) ? today : days[0]);
  const [ghost, setGhost] = useState<{ day: string; start: number | null; len: number; id: number } | null>(null);
  const [live, setLive] = useState("");
  const gridRef = useRef<HTMLDivElement>(null);
  const pending = useRef<{ p: Plan; t: number } | null>(null);

  const [h0, h1] = useMemo(() => visibleHours(plans), [plans]);
  const hours = Array.from({ length: h1 - h0 }, (_, i) => h0 + i);
  const byDay = useMemo(() => {
    const m = new Map<string, Plan[]>();
    for (const p of plans) m.set(p.startsOn, [...(m.get(p.startsOn) ?? []), p]);
    return m;
  }, [plans]);
  const relBy = useMemo(() => {
    const m = new Map<string, ReleaseEvent[]>();
    for (const r of releases) if (r.precision === "day" && r.date && days.includes(r.date)) m.set(r.date, [...(m.get(r.date) ?? []), r]);
    return m;
  }, [releases, days]);
  const didBy = useMemo(() => {
    const m = new Map<string, Map<number, { e: Entry; n: number }>>();
    for (const e of entries) {
      const d = m.get(e.day) ?? new Map();
      const g = d.get(e.mediaId);
      if (g) g.n++;
      else d.set(e.mediaId, { e, n: 1 });
      m.set(e.day, d);
    }
    return m;
  }, [entries]);

  /** Save a slot change through the server (duplicate check, overlap report), with Undo. */
  const commit = async (p: Plan | null, to: { startsOn: string; startTime: string | null }, extra: Record<string, unknown> = {}, force = false): Promise<void> => {
    try {
      const r = await eco<{ plan: Plan; before: Plan | null; overlaps: Plan[] }>("visual.plan.schedule", { ...(p ? { id: p.id } : {}), ...extra, ...to, ...(force ? { force: true } : {}) });
      setPlans((xs) => (p ? xs.map((x) => (x.id === r.plan.id ? r.plan : x)) : [...xs, r.plan]));
      const where = `${dayLong(r.plan.startsOn)}${r.plan.startTime ? ` at ${r.plan.startTime}` : ", any time"}`;
      const bits = [
        p ? `“${r.plan.title}” moved to ${where}.` : `Planned “${r.plan.title}” for ${where}.`,
        r.overlaps.length ? `Overlaps ${r.overlaps.map((o) => `“${o.title}”`).join(", ")}.` : "",
        r.plan.startsOn < today ? "That day has passed: this is still only a plan, your history is unchanged." : "",
      ].filter(Boolean);
      setLive(bits.join(" "));
      toast.push(r.overlaps.length ? "info" : "ok", bits.join(" "), {
        label: "Undo",
        run: async () => {
          if (r.before) await eco("plan.restore", { plan: r.before });
          else await eco("plan.delete", { id: r.plan.id });
          router.refresh();
        },
      });
      router.refresh();
    } catch (e) {
      if (e instanceof ApiError && e.body.code === "needs_confirmation" && !force) {
        if (window.confirm(`${e.message} Schedule it again anyway?`)) return commit(p, to, extra, true);
        setPlans(initial);
        return;
      }
      setPlans(initial);
      toast.push("error", (e as Error).message);
    }
  };

  // Where a pointer is, in slot terms: a day column and (inside the grid) a snapped minute.
  const slotAt = (x: number, y: number, len: number): { day: string; start: number | null } | null => {
    const el = (document.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLElement>("[data-slot-day]");
    if (!el) return null;
    const d = el.dataset.slotDay!;
    if (el.dataset.anytime != null) return { day: d, start: null };
    const top = el.getBoundingClientRect().top;
    const min = h0 * 60 + ((y - top) / HOUR_PX) * 60 - len / 2 + 15;
    return { day: d, start: Math.min(snap(min), 24 * 60 - Math.min(len, 24 * 60 - 15)) };
  };

  const drag = (e: React.PointerEvent, p: Plan) => {
    if (e.button !== 0) return;
    const x0 = e.clientX, y0 = e.clientY;
    const len = lengthOf(p);
    let moved = false;
    let armed = e.pointerType !== "touch"; // touch: long-press first, so scrolling still works
    const timer = e.pointerType === "touch" ? window.setTimeout(() => (armed = true), 350) : 0;
    const onMove = (ev: PointerEvent) => {
      if (!armed) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > 10) cleanup();
        return;
      }
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
      moved = true;
      ev.preventDefault();
      const s = slotAt(ev.clientX, ev.clientY, len);
      setGhost(s ? { ...s, len, id: p.id } : null);
    };
    const onUp = (ev: PointerEvent) => {
      const s = moved ? slotAt(ev.clientX, ev.clientY, len) : null;
      cleanup();
      if (moved) {
        const swallow = (c: MouseEvent) => c.stopPropagation();
        window.addEventListener("click", swallow, { capture: true, once: true });
        window.setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
      }
      if (s) {
        const startTime = s.start == null ? null : toHHMM(s.start);
        if (s.day !== p.startsOn || startTime !== p.startTime) {
          setPlans((xs) => xs.map((x) => (x.id === p.id ? { ...x, startsOn: s.day, startTime } : x)));
          void commit(p, { startsOn: s.day, startTime });
        }
      }
    };
    const cleanup = () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", cleanup);
      setGhost(null);
    };
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", cleanup);
  };

  // Keyboard: arrows move the focused plan (saved once you pause), Enter opens it.
  const onKey = (e: React.KeyboardEvent, p: Plan) => {
    const cur = plans.find((x) => x.id === p.id) ?? p;
    const to = nudge(cur, e.key, e.shiftKey, addDays);
    if (!to) return;
    e.preventDefault();
    if (!days.includes(to.startsOn)) return;
    setPlans((xs) => xs.map((x) => (x.id === p.id ? { ...x, ...to } : x)));
    setActive(to.startsOn);
    setLive(`${cur.title}: ${dayLong(to.startsOn)}${to.startTime ? ` at ${to.startTime}` : ""}. Pause to save.`);
    const orig = pending.current?.p.id === p.id ? pending.current.p : p;
    if (pending.current) window.clearTimeout(pending.current.t);
    pending.current = {
      p: orig,
      t: window.setTimeout(() => {
        pending.current = null;
        void commit(orig, to);
      }, 700),
    };
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-plan-id="${p.id}"]`)?.focus());
  };

  const Block = ({ p, style, anytime }: { p: Plan; style?: React.CSSProperties; anytime?: boolean }) => {
    const len = lengthOf(p);
    const label = `Your plan: ${p.title}, ${dayLong(p.startsOn)}${p.startTime ? ` at ${p.startTime} for ${len} minutes${p.durationMin ? "" : " (length not set)"}` : ", any time"}${p.doneAt ? ", done" : ""}${approved[p.id] ? ", from a suggestion you approved" : ""}. Arrow keys move it, Enter opens it.`;
    return (
      <button
        type="button"
        data-plan-id={p.id}
        className={`ws-plan k-${p.kind}${p.doneAt ? " done" : ""}${anytime ? " anytime" : ""}${ghost?.id === p.id ? " dragging" : ""}${p.durationMin ? "" : " nolen"}`}
        style={style}
        onPointerDown={(e) => drag(e, p)}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " " ? (e.preventDefault(), onOpen(p)) : onKey(e, p))}
        onClick={() => onOpen(p)}
        aria-label={label}
        title={label}
      >
        {p.startTime && <span className="t">{p.startTime}</span>}
        <span className="n">{p.doneAt ? "✓ " : ""}{p.title}</span>
        {approved[p.id] && <span className="ws-approved">Approved suggestion</span>}
      </button>
    );
  };

  return (
    <div className="ws" style={{ ["--hour" as string]: `${HOUR_PX}px` }}>
      <p className="visually-hidden" aria-live="polite">{live}</p>
      <div className="ws-daypick" role="tablist" aria-label="Day">
        {days.map((d) => (
          <button key={d} role="tab" aria-selected={active === d} className={d === today ? "today" : ""} onClick={() => setActive(d)}>
            {dayShort(d)}
          </button>
        ))}
      </div>

      <div className="ws-grid" ref={gridRef}>
        <div className="ws-corner" aria-hidden="true" />
        {days.map((d) => (
          <div key={d} className={`ws-head${d === today ? " today" : ""}${active === d ? " active" : ""}`}>
            <b>{parseDay(d).toLocaleDateString(undefined, { weekday: "short" })}</b> <span>{Number(d.slice(8))}</span>
          </div>
        ))}

        {layers.releases && relBy.size > 0 && (
          <>
            <div className="ws-rowlabel">Releases</div>
            {days.map((d) => (
              <div key={d} className={`ws-rel${active === d ? " active" : ""}`}>
                {(relBy.get(d) ?? []).map((r) => {
                  const c = certaintyOf(r);
                  const href = r.mediaId && r.mediaType ? mediaHref({ id: r.mediaId, type: r.mediaType as MediaType, title: r.mediaTitle }) : null;
                  const t = `Official release (${CERTAINTY_LABEL[c].toLowerCase()}): ${r.mediaTitle}${r.title ? `: ${r.title}` : ""}, ${describeReleaseDate(r.date, r.precision)}`;
                  const inner = <><span className={`kind-dot t-${r.mediaType}`} aria-hidden="true" />{r.mediaTitle}{r.title ? `: ${r.title}` : ""}{c !== "confirmed" && <span className="ws-cert">{CERTAINTY_LABEL[c]}</span>}</>;
                  return href ? <Link key={r.id} href={href} className={`ws-relchip c-${c}`} title={t} aria-label={t}>{inner}</Link> : <span key={r.id} className={`ws-relchip c-${c}`} title={t}>{inner}</span>;
                })}
              </div>
            ))}
          </>
        )}

        {layers.plans && (
          <>
            <div className="ws-rowlabel">Any time</div>
            {days.map((d) => (
              <div key={d} className={`ws-any${active === d ? " active" : ""}${ghost && ghost.day === d && ghost.start == null ? " over" : ""}`} data-slot-day={d} data-anytime="">
                {(byDay.get(d) ?? []).filter((p) => !p.startTime).map((p) => <Block key={p.id} p={p} anytime />)}
                <button type="button" className="ws-add" onClick={() => onNew(d, null)} aria-label={`Add a plan on ${dayLong(d)}, any time`}>+</button>
              </div>
            ))}
          </>
        )}

        <div className="ws-hours" aria-hidden="true">
          {hours.map((h) => <span key={h} style={{ height: HOUR_PX }}>{String(h).padStart(2, "0")}:00</span>)}
        </div>
        {days.map((d) => {
          const lay = layoutDay(byDay.get(d) ?? []);
          return (
            <div
              key={d}
              className={`ws-col${d === today ? " today" : ""}${d < today ? " past" : ""}${active === d ? " active" : ""}`}
              data-slot-day={d}
              style={{ height: hours.length * HOUR_PX }}
              onClick={(e) => {
                if (e.target !== e.currentTarget) return;
                const top = e.currentTarget.getBoundingClientRect().top;
                onNew(d, toHHMM(snap(h0 * 60 + ((e.clientY - top) / HOUR_PX) * 60 - 15, 30)));
              }}
            >
              {layers.plans &&
                lay.map(({ item, start, end, lane, lanes }) => (
                  <Block
                    key={item.id}
                    p={item}
                    style={{ top: ((start - h0 * 60) / 60) * HOUR_PX, height: Math.max(22, ((end - start) / 60) * HOUR_PX - 2), left: `calc(${(lane / lanes) * 100}% + 2px)`, width: `calc(${100 / lanes}% - 4px)` }}
                  />
                ))}
              {ghost && ghost.day === d && ghost.start != null && (
                <div className="ws-ghost" style={{ top: ((ghost.start - h0 * 60) / 60) * HOUR_PX, height: (Math.min(ghost.len, 24 * 60 - ghost.start) / 60) * HOUR_PX }}>{toHHMM(ghost.start)}</div>
              )}
              {d === today && <NowLine h0={h0} />}
            </div>
          );
        })}

        {layers.did && (
          <>
            <div className="ws-rowlabel did">You did<small>history, read-only</small></div>
            {days.map((d) => (
              <div key={d} className={`ws-did${active === d ? " active" : ""}`}>
                {[...(didBy.get(d)?.values() ?? [])].map(({ e, n }) => (
                  <Link key={e.key} href={mediaHref({ id: e.mediaId, type: e.type as MediaType, title: e.title })} title={`${e.title}: ${n > 1 ? `${n} entries` : e.line}`}>
                    <span className={`kind-dot t-${e.type}`} aria-hidden="true" />
                    {e.title}
                    <small>{n > 1 ? `${n} entries` : e.line}{e.together ? " · Together" : ""}</small>
                  </Link>
                ))}
              </div>
            ))}
          </>
        )}
      </div>

      <p className="hint ws-help">
        Drag a plan to a time or to “Any time” (long-press on touch). With the keyboard: focus a plan, use the arrow keys (Shift for an hour), pause to save; Enter opens it. Plans without a length are drawn an hour long. Nothing here changes your history.
      </p>

      {suggest && days.some((d) => d >= today) && <Suggestions s={suggest} days={days.filter((d) => d >= today)} onSchedule={(step, day, time) => commit(null, { startsOn: day, startTime: time }, { mediaId: step.mediaId, title: step.title, durationMin: step.minutes && step.basis !== "unknown" ? Math.min(1440, Math.round(step.minutes)) : null })} />}
    </div>
  );
}

function NowLine({ h0 }: { h0: number }) {
  const [min, setMin] = useState<number | null>(null);
  useEffect(() => {
    const f = () => setMin(new Date().getHours() * 60 + new Date().getMinutes());
    f();
    const t = setInterval(f, 60_000);
    return () => clearInterval(t);
  }, []);
  if (min == null || min < h0 * 60) return null;
  return <div className="ws-now" style={{ top: ((min - h0 * 60) / 60) * HOUR_PX }} aria-hidden="true" />;
}

/** Planner suggestions for the week: shown only when the planner has real ones; scheduling is always your click. */
function Suggestions({ s, days, onSchedule }: { s: Suggestion; days: string[]; onSchedule: (step: Suggestion["steps"][number], day: string, time: string | null) => void }) {
  const [when, setWhen] = useState<Record<number, { day: string; time: string }>>({});
  return (
    <section className="ws-suggest" aria-labelledby="ws-suggest-h">
      <h3 id="ws-suggest-h">Suggested for the rest of this week</h3>
      {s.state !== "ok" || !s.steps.length ? (
        <p className="hint">
          {s.state === "unavailable" ? "The planner isn't available right now." : "No suggestions yet: the planner needs more of your history and queue to suggest anything real."} Plans you approve from the Assistant or the planner show up in the grid marked “Approved suggestion”.
        </p>
      ) : (
        <ul className="ws-suggest-list">
          {s.steps.map((st, i) => {
            const w = when[i] ?? { day: days[0], time: "" };
            return (
              <li key={i}>
                <div>
                  <b>{st.title}</b> <span className="hint">{TYPE_LABEL[st.type as MediaType] ?? st.type} · {st.what}{st.minutes ? ` · ${st.basis === "verified" || st.basis === "user" ? "" : "about "}${Math.round(st.minutes)} min` : ""}</span>
                  {st.why.length > 0 && <small className="ws-why">{st.why.join(" · ")}</small>}
                </div>
                <form
                  className="ws-suggest-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    onSchedule(st, w.day, w.time || null);
                  }}
                >
                  <label>
                    <span className="visually-hidden">Day</span>
                    <select className="select" value={w.day} onChange={(e) => setWhen({ ...when, [i]: { ...w, day: e.target.value } })}>
                      {days.map((d) => <option key={d} value={d}>{dayShort(d)}</option>)}
                    </select>
                  </label>
                  <label>
                    <span className="visually-hidden">Time (optional)</span>
                    <input className="input" type="time" value={w.time} onChange={(e) => setWhen({ ...when, [i]: { ...w, time: e.target.value } })} />
                  </label>
                  <button className="btn small">Schedule</button>
                </form>
              </li>
            );
          })}
        </ul>
      )}
      {s.note && <p className="hint">{s.note}</p>}
    </section>
  );
}

