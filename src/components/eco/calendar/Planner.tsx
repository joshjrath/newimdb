"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { eco } from "@/lib/client/eco";
import { useToast } from "@/components/Toasts";
import { Sheet } from "@/components/ui/Sheet";
import { mediaHref } from "@/lib/domain/links";
import { TYPE_LABEL, type MediaType } from "@/lib/domain/types";
import type { Plan, ReleaseEvent } from "@/lib/repo/eco/plans";
import { CERTAINTY_LABEL, RELEASE_STATUS_LABEL, addMonths, bucket, certaintyOf, describeReleaseDate, monthKey, monthName, parseDay, releaseSpan } from "./calendarModel";
import { WeekSlots, type Suggestion } from "./WeekSlots";
import { duplicateOf } from "./slots";

export type PlannerView = "month" | "week" | "agenda" | "timeline";
type Did = { day: string; kinds: Record<string, number>; total: number };
type Entry = { key: string; day: string; at: string; title: string; type: string; line: string; together: boolean; mediaId: number };
type QueueRef = { mediaId: number; title: string; type: string };

const VIEW_LABEL: Record<PlannerView, string> = { month: "Month", week: "Week", agenda: "Agenda", timeline: "Timeline" };
const PLAN_KINDS = ["watch", "play", "read", "listen", "together", "cinema", "other"] as const;
const PLAN_KIND_LABEL: Record<(typeof PLAN_KINDS)[number], string> = { watch: "Watch", play: "Play", read: "Read", listen: "Listen", together: "Together", cinema: "Cinema", other: "Other" };
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dayLabel = (d: string, long = false) => parseDay(d).toLocaleDateString(undefined, long ? { weekday: "long", day: "numeric", month: "long", year: "numeric" } : { weekday: "short", day: "numeric", month: "short" });
/** What you did on a day, one row per title (31 chapters read → one line). */
function groupDid(es: Entry[]) {
  const m = new Map<number, { e: Entry; n: number; lines: string[]; together: boolean }>();
  for (const e of [...es].reverse()) {
    const g = m.get(e.mediaId);
    if (g) {
      g.n++;
      g.lines.push(e.line);
      g.together ||= e.together;
    } else m.set(e.mediaId, { e, n: 1, lines: [e.line], together: e.together });
  }
  return [...m.values()].map((g) => ({ ...g, line: g.n === 1 ? g.lines[0] : `${g.n} entries · ${g.lines[0]} … ${g.lines[g.lines.length - 1]}` }));
}
const titleHref = (id: number | null, type: string | null, title: string | null) => (id && type && title ? mediaHref({ id, type: type as MediaType, title }) : null);

export function Planner(props: {
  view: PlannerView;
  anchor: string;
  today: string;
  from: string;
  to: string;
  days: string[];
  prevHref: string;
  nextHref: string;
  releases: ReleaseEvent[];
  plans: Plan[];
  did: Did[];
  entries: Entry[];
  undated: ReleaseEvent[];
  queue: QueueRef[];
  approved?: Record<number, string>;
  suggest?: Suggestion | null;
}) {
  const { view, anchor, today, days } = props;
  const router = useRouter();
  const toast = useToast();
  const [plans, setPlans] = useState(props.plans);
  useEffect(() => setPlans(props.plans), [props.plans]);
  const [layers, setLayers] = useState({ releases: true, plans: true, did: true });
  const [editing, setEditing] = useState<Plan | "new" | null>(null);
  const [newDay, setNewDay] = useState(today);
  const [newTime, setNewTime] = useState<string | null>(null);
  const [dragId, setDragId] = useState<number | null>(null);
  const [overDay, setOverDay] = useState<string | null>(null);

  const { days: byDay, fuzzy } = useMemo(() => bucket(props.releases, plans), [props.releases, plans]);
  const didBy = useMemo(() => new Map(props.did.map((d) => [d.day, d])), [props.did]);
  const entriesBy = useMemo(() => {
    const m = new Map<string, Entry[]>();
    for (const e of props.entries) m.set(e.day, [...(m.get(e.day) ?? []), e]);
    return m;
  }, [props.entries]);

  const update = async (p: Plan, patch: Record<string, unknown>, message: string) => {
    try {
      const { before, after } = await eco<{ before: Plan; after: Plan }>("plan.update", { id: p.id, patch });
      setPlans((xs) => xs.map((x) => (x.id === p.id ? after : x)).filter((x) => x.startsOn >= props.from && x.startsOn <= props.to));
      toast.push("ok", message, {
        label: "Undo",
        run: async () => {
          await eco("plan.restore", { plan: before });
          router.refresh();
        },
      });
      router.refresh();
    } catch (e) {
      toast.push("error", (e as Error).message);
    }
  };
  const movePlan = (p: Plan, to: string) => (to === p.startsOn ? undefined : update(p, { startsOn: to }, `“${p.title}” moved to ${dayLabel(to)}.`));
  const remove = async (p: Plan) => {
    try {
      const gone = await eco<Plan | null>("plan.delete", { id: p.id });
      setPlans((xs) => xs.filter((x) => x.id !== p.id));
      setEditing(null);
      toast.push("ok", `Plan “${p.title}” deleted.`, gone ? { label: "Undo", run: async () => (await eco("plan.restore", { plan: gone }), router.refresh()) } : undefined);
      router.refresh();
    } catch (e) {
      toast.push("error", (e as Error).message);
    }
  };

  // Pointer drag for plans (mouse, pen, touch). Cells carry data-day; the editor has "Move to date" too.
  const startDrag = (e: React.PointerEvent, p: Plan) => {
    if (e.button !== 0 || e.pointerType === "touch") return; // touch uses long-press below
    begin(e, p);
  };
  const begin = (e: React.PointerEvent, p: Plan) => {
    const x0 = e.clientX, y0 = e.clientY;
    let moved = false;
    const dayAt = (x: number, y: number) => (document.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLElement>("[data-day]")?.dataset.day ?? null;
    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
      moved = true;
      ev.preventDefault();
      setDragId(p.id);
      setOverDay(dayAt(ev.clientX, ev.clientY));
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      setDragId(null);
      setOverDay(null);
      if (moved) {
        const d = dayAt(ev.clientX, ev.clientY);
        if (d) void movePlan(p, d);
        // swallow the click that follows a drag
        const swallow = (c: MouseEvent) => c.stopPropagation();
        window.addEventListener("click", swallow, { capture: true, once: true });
        window.setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
      }
    };
    const onCancel = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDragId(null);
      setOverDay(null);
    };
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };
  const touchStart = (e: React.PointerEvent, p: Plan) => {
    if (e.pointerType !== "touch") return;
    const t = window.setTimeout(() => begin(e, p), 350);
    const clear = () => (window.clearTimeout(t), window.removeEventListener("pointerup", clear), window.removeEventListener("pointermove", far));
    const far = (ev: PointerEvent) => Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) > 10 && clear();
    window.addEventListener("pointerup", clear);
    window.addEventListener("pointermove", far);
  };

  const PlanChip = ({ p, compact }: { p: Plan; compact?: boolean }) => (
    <button
      className={`pl-plan k-${p.kind}${p.doneAt ? " done" : ""}${dragId === p.id ? " dragging" : ""}`}
      onClick={() => setEditing(p)}
      onPointerDown={(e) => (startDrag(e, p), touchStart(e, p))}
      title={`Your plan: ${p.title}${p.startTime ? ` at ${p.startTime}` : ""}. Drag to another day, or open to move.`}
      aria-label={`Your plan: ${p.title}${p.startTime ? ` at ${p.startTime}` : ""}${p.doneAt ? ", done" : ""}. Open to edit or move.`}
    >
      {p.doneAt && <span aria-hidden="true">✓ </span>}
      {p.startTime && <span className="t">{p.startTime}</span>} {p.title}
      {!compact && p.target && <span className="pl-target"> · {p.target}</span>}
    </button>
  );
  const ReleaseChip = ({ r }: { r: ReleaseEvent }) => {
    const href = titleHref(r.mediaId, r.mediaType, r.mediaTitle);
    const label = `${r.mediaTitle}${r.title ? `: ${r.title}` : ""}`;
    const inner = (
      <>
        <span className={`kind-dot t-${r.mediaType}`} aria-hidden="true" />
        {label}
        {r.status !== "scheduled" && <span className={`pl-status s-${r.status}`}>{RELEASE_STATUS_LABEL[r.status]}</span>}
      </>
    );
    const c = certaintyOf(r);
    const t = `Official release (${CERTAINTY_LABEL[c].toLowerCase()}): ${label}, ${describeReleaseDate(r.date, r.precision)}${r.previousDate ? ` (was ${r.previousDate})` : ""}`;
    return href ? <Link className={`pl-release c-${c}`} href={href} title={t} aria-label={t}>{inner}</Link> : <span className={`pl-release c-${c}`} title={t}>{inner}</span>;
  };
  const DidMark = ({ d }: { d: Did }) => (
    <span className="pl-did" title={`You did: ${Object.entries(d.kinds).map(([k, n]) => `${n} ${TYPE_LABEL[k as MediaType] ?? k}`).join(", ")}`}>
      <span aria-hidden="true">●</span> {d.total} logged
    </span>
  );

  const dayCell = (d: string, inMonth = true) => {
    const L = byDay.get(d);
    const did = didBy.get(d);
    return (
      <div key={d} data-day={d} className={`pl-cell${inMonth ? "" : " out"}${d === props.today ? " today" : ""}${overDay === d ? " over" : ""}`}>
        <div className="pl-cell-head">
          <span className="pl-date">{Number(d.slice(8))}</span>
          <button
            className="pl-add"
            aria-label={`Add a plan on ${dayLabel(d, true)}`}
            onClick={() => {
              setNewDay(d);
              setNewTime(null);
              setEditing("new");
            }}
          >
            +
          </button>
        </div>
        {layers.releases && L?.releases.map((r) => <ReleaseChip key={`r${r.id}`} r={r} />)}
        {layers.plans && L?.plans.map((p) => <PlanChip key={`p${p.id}`} p={p} compact />)}
        {layers.did && did && <DidMark d={did} />}
      </div>
    );
  };

  const fuzzyBands = layers.releases && fuzzy.length > 0 && (
    <div className="pl-bands" aria-label="Releases without an exact day">
      {fuzzy.map((r) => (
        <div key={r.id} className={`pl-band p-${r.precision}`}>
          <ReleaseChip r={r} /> <span className="pl-when">{describeReleaseDate(r.date, r.precision)}</span>
          {r.previousDate && <span className="pl-prev">was {r.previousDate}</span>}
        </div>
      ))}
    </div>
  );

  let body: React.ReactNode;
  if (view === "month") {
    const mk = anchor.slice(0, 7);
    const heads = days.slice(0, 7).map((d) => WD[parseDay(d).getDay()]);
    body = (
      <>
        {fuzzyBands}
        <div className="pl-month" role="grid" aria-label={monthName(mk)}>
          {heads.map((h) => (
            <div key={h} className="pl-wd" role="columnheader">{h}</div>
          ))}
          {days.map((d) => dayCell(d, monthKey(d) === mk))}
        </div>
      </>
    );
  } else if (view === "week") {
    body = (
      <>
        {fuzzyBands}
        <WeekSlots
          days={days}
          today={props.today}
          plans={plans}
          releases={props.releases}
          entries={props.entries}
          layers={layers}
          approved={props.approved ?? {}}
          suggest={props.suggest ?? null}
          onOpen={(p) => setEditing(p)}
          onNew={(d, t) => {
            setNewDay(d);
            setNewTime(t);
            setEditing("new");
          }}
        />
      </>
    );
  } else if (view === "agenda") {
    const all = new Set<string>([...byDay.keys(), ...(layers.did ? entriesBy.keys() : [])]);
    const list = [...all].filter((d) => d >= props.from && d <= props.to).sort();
    body = (
      <>
        {fuzzyBands}
        {list.length === 0 && <p className="empty-state">Nothing in these 60 days. Add a plan with the button above.</p>}
        <ol className="pl-agenda">
          {list.map((d) => {
            const L = byDay.get(d);
            const es = entriesBy.get(d) ?? [];
            return (
              <li key={d} data-day={d} className={overDay === d ? "over" : ""}>
                <h3 className={d === props.today ? "today" : ""}>{dayLabel(d, true)}</h3>
                <div className="pl-agenda-layers">
                  {layers.releases && L?.releases.map((r) => <ReleaseChip key={`r${r.id}`} r={r} />)}
                  {layers.plans && L?.plans.map((p) => <PlanChip key={`p${p.id}`} p={p} />)}
                  {layers.did && groupDid(es).map((g) => (
                    <div key={g.e.key} className="pl-did-row">
                      <span className="pl-did-tag">Did</span> <Link href={mediaHref({ id: g.e.mediaId, type: g.e.type as MediaType, title: g.e.title })}>{g.e.title}</Link> <span className="hint">{g.line}{g.together ? " · Together" : ""}</span>
                    </div>
                  ))}
                </div>
              </li>
            );
          })}
        </ol>
      </>
    );
  } else {
    const months = Array.from({ length: 12 }, (_, i) => addMonths(anchor.slice(0, 7), i));
    const col = (m: string) => months.indexOf(m);
    const rows = props.releases
      .map((r) => {
        const s = releaseSpan(r);
        if (!s) return null;
        const a = Math.max(0, col(monthKey(s[0])) === -1 ? (monthKey(s[0]) < months[0] ? 0 : 12) : col(monthKey(s[0])));
        const b = Math.min(11, col(monthKey(s[1])) === -1 ? (monthKey(s[1]) > months[11] ? 11 : -1) : col(monthKey(s[1])));
        return b < a ? null : { r, a, b };
      })
      .filter(Boolean) as { r: ReleaseEvent; a: number; b: number }[];
    const planCount = (m: string) => plans.filter((p) => monthKey(p.startsOn) === m).length;
    const didCount = (m: string) => props.did.filter((d) => monthKey(d.day) === m).reduce((n, d) => n + d.total, 0);
    body = (
      <div className="pl-timeline-scroll" tabIndex={0} role="region" aria-label="Twelve-month timeline (scrolls sideways)"><div className="pl-timeline" style={{ ["--cols" as string]: 12 }}>
        {months.map((m) => (
          <Link key={m} className="pl-tl-head" style={{ gridRow: 1 }} href={`/calendar?view=month&d=${m}-01`} aria-label={monthName(m)}>{monthName(m).slice(0, 3)} <span>{m.slice(0, 4)}</span></Link>
        ))}
        {layers.releases && rows.map(({ r, a, b }, i) => (
          <div key={r.id} className={`pl-tl-bar p-${r.precision} s-${r.status}`} style={{ gridColumn: `${a + 1} / ${b + 2}`, gridRow: i + 2 }}>
            <ReleaseChip r={r} /> <span className="pl-when">{describeReleaseDate(r.date, r.precision)}</span>
          </div>
        ))}
        {layers.plans && months.map((m, i) => <div key={`p${m}`} className="pl-tl-plans" style={{ gridColumn: i + 1, gridRow: (layers.releases ? rows.length : 0) + 2 }}>{planCount(m) ? `${planCount(m)} plan${planCount(m) === 1 ? "" : "s"}` : ""}</div>)}
        {layers.did && months.map((m, i) => <div key={`d${m}`} className="pl-tl-did" style={{ gridColumn: i + 1, gridRow: (layers.releases ? rows.length : 0) + 3 }}>{didCount(m) ? `${didCount(m)} logged` : ""}</div>)}
      </div></div>
    );
  }

  const rangeTitle = view === "month" ? monthName(anchor.slice(0, 7)) : view === "week" ? `Week of ${dayLabel(days[0])}` : view === "agenda" ? `From ${dayLabel(props.from)}` : `${monthName(anchor.slice(0, 7))} – ${monthName(addMonths(anchor.slice(0, 7), 11))}`;

  return (
    <section className="planner" aria-labelledby="planner-h">
      <div className="pl-bar">
        <nav className="seg" aria-label="Calendar view">
          {(Object.keys(VIEW_LABEL) as PlannerView[]).map((v) => (
            <Link key={v} href={`/calendar?view=${v}&d=${anchor}`} aria-current={v === view ? "page" : undefined}>{VIEW_LABEL[v]}</Link>
          ))}
        </nav>
        <div className="pl-nav">
          <Link className="btn small ghost" href={props.prevHref} aria-label="Previous">‹</Link>
          <h2 id="planner-h">{rangeTitle}</h2>
          <Link className="btn small ghost" href={props.nextHref} aria-label="Next">›</Link>
          <Link className="btn small ghost" href={`/calendar?view=${view}`}>Today</Link>
        </div>
        <button
          className="btn small primary"
          onClick={() => {
            setNewDay(props.today >= props.from && props.today <= props.to ? props.today : props.from);
            setNewTime(null);
            setEditing("new");
          }}
        >
          New plan
        </button>
      </div>
      <fieldset className="pl-layers">
        <legend className="visually-hidden">Layers</legend>
        <label className="pl-layer l-releases"><input type="checkbox" checked={layers.releases} onChange={(e) => setLayers({ ...layers, releases: e.target.checked })} /> Official releases</label>
        <label className="pl-layer l-plans"><input type="checkbox" checked={layers.plans} onChange={(e) => setLayers({ ...layers, plans: e.target.checked })} /> Your plans</label>
        <label className="pl-layer l-did"><input type="checkbox" checked={layers.did} onChange={(e) => setLayers({ ...layers, did: e.target.checked })} /> What you actually did</label>
      </fieldset>
      {layers.releases && (
        <ul className="pl-certainty" aria-label="How sure a release date is">
          <li><span className="pl-release c-confirmed" aria-hidden="true">Aa</span> Confirmed day</li>
          <li><span className="pl-release c-range" aria-hidden="true">Aa</span> Range (month, quarter, year)</li>
          <li><span className="pl-release c-uncertain" aria-hidden="true">Aa</span> Uncertain (TBA, delayed, no date)</li>
        </ul>
      )}
      {body}
      {layers.releases && props.undated.length > 0 && (
        <details className="pl-undated">
          <summary>Announced, no date yet ({props.undated.length})</summary>
          <ul className="plain-list">
            {props.undated.map((r) => (
              <li key={r.id}><ReleaseChip r={r} /> <span className="hint">{describeReleaseDate(r.date, r.precision)}{r.previousDate ? ` · was ${r.previousDate}` : ""}</span></li>
            ))}
          </ul>
        </details>
      )}
      <PlanEditor
        key={editing === "new" ? `new-${newDay}-${newTime}` : editing ? `e-${editing.id}` : "none"}
        plan={editing === "new" ? null : editing}
        open={editing !== null}
        defaultDay={newDay}
        defaultTime={newTime}
        queue={props.queue}
        onClose={() => setEditing(null)}
        onMove={(p, d) => (setEditing(null), movePlan(p, d))}
        onSave={async (p, patch) => {
          setEditing(null);
          if (p) return update(p, patch, `Plan “${(patch.title as string) ?? p.title}” saved.`);
          const dup = duplicateOf(plans.map((x) => ({ ...x })), { startsOn: String(patch.startsOn), startTime: (patch.startTime as string | null) ?? null, durationMin: (patch.durationMin as number | null) ?? null, mediaId: (patch.mediaId as number | null) ?? null, title: String(patch.title ?? props.queue.find((q) => q.mediaId === patch.mediaId)?.title ?? "") });
          if (dup && !window.confirm(`“${dup.title}” is already planned that day${dup.startTime ? ` at ${dup.startTime}` : ""}. Add it again anyway?`)) return;
          try {
            const made = await eco<Plan>("plan.create", patch);
            toast.push("ok", `Planned “${made.title}” for ${dayLabel(made.startsOn)}.`, { label: "Undo", run: async () => (await eco("plan.delete", { id: made.id }), router.refresh()) });
            router.refresh();
          } catch (e) {
            toast.push("error", (e as Error).message);
          }
        }}
        onDelete={remove}
        onDone={(p) => (setEditing(null), update(p, { done: !p.doneAt }, p.doneAt ? `“${p.title}” marked not done.` : `“${p.title}” marked done.`))}
      />
    </section>
  );
}

function PlanEditor({ plan, open, defaultDay, defaultTime, queue, onClose, onSave, onDelete, onDone, onMove }: {
  plan: Plan | null;
  open: boolean;
  defaultDay: string;
  defaultTime?: string | null;
  queue: QueueRef[];
  onClose: () => void;
  onSave: (p: Plan | null, patch: Record<string, unknown>) => void;
  onDelete: (p: Plan) => void;
  onDone: (p: Plan) => void;
  onMove: (p: Plan, day: string) => void;
}) {
  const [f, setF] = useState({
    mediaId: plan?.mediaId ?? null,
    title: plan?.title ?? "",
    kind: plan?.kind ?? "watch",
    startsOn: plan?.startsOn ?? defaultDay,
    startTime: plan?.startTime ?? defaultTime ?? "",
    durationMin: plan?.durationMin ? String(plan.durationMin) : "",
    target: plan?.target ?? "",
    note: plan?.note ?? "",
  });
  const [moveTo, setMoveTo] = useState(plan?.startsOn ?? defaultDay);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const patch: Record<string, unknown> = {
      title: f.title.trim() || undefined,
      kind: f.kind,
      startsOn: f.startsOn,
      startTime: f.startTime || null,
      durationMin: f.durationMin ? Math.max(1, Math.min(1440, Number(f.durationMin))) : null,
      target: f.target.trim() || null,
      note: f.note,
    };
    if (!plan) {
      patch.mediaId = f.mediaId;
      if (!patch.title) delete patch.title;
    } else if (!patch.title) delete patch.title;
    onSave(plan, patch);
  };
  return (
    <Sheet open={open} onClose={onClose} title={plan ? "Edit plan" : "New plan"}>
      <form className="stack" onSubmit={submit}>
        {!plan && queue.length > 0 && (
          <label className="field">
            <span>For a title in your queue (optional)</span>
            <select
              className="select"
              value={f.mediaId ?? ""}
              onChange={(e) => {
                const q = queue.find((x) => x.mediaId === Number(e.target.value));
                setF({ ...f, mediaId: q?.mediaId ?? null, title: q && !f.title ? q.title : f.title, kind: q ? ({ game: "play", book: "read", manga: "read", comic: "read" } as Record<string, typeof f.kind>)[q.type] ?? "watch" : f.kind });
              }}
            >
              <option value="">None (free plan)</option>
              {queue.map((q) => (
                <option key={q.mediaId} value={q.mediaId}>{q.title} · {TYPE_LABEL[q.type as MediaType]}</option>
              ))}
            </select>
          </label>
        )}
        <label className="field">
          <span>Title</span>
          <input className="input" value={f.title} maxLength={200} onChange={(e) => setF({ ...f, title: e.target.value })} required={!f.mediaId} placeholder={f.mediaId ? "Uses the title's name" : "Movie night, reading hour…"} />
        </label>
        <div className="grid-2">
          <label className="field">
            <span>Date</span>
            <input className="input" type="date" value={f.startsOn} onChange={(e) => setF({ ...f, startsOn: e.target.value })} required />
          </label>
          <label className="field">
            <span>Time (optional)</span>
            <input className="input" type="time" value={f.startTime} onChange={(e) => setF({ ...f, startTime: e.target.value })} />
          </label>
          <label className="field">
            <span>Length in minutes (optional)</span>
            <input className="input" type="number" min={1} max={1440} value={f.durationMin} onChange={(e) => setF({ ...f, durationMin: e.target.value })} />
          </label>
          <label className="field">
            <span>Kind</span>
            <select className="select" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as typeof f.kind })}>
              {PLAN_KINDS.map((k) => <option key={k} value={k}>{PLAN_KIND_LABEL[k]}</option>)}
            </select>
          </label>
        </div>
        <label className="field">
          <span>Target (optional)</span>
          <input className="input" value={f.target} maxLength={200} onChange={(e) => setF({ ...f, target: e.target.value })} placeholder="Finish chapter 12, episodes 4–6…" />
        </label>
        <label className="field">
          <span>Private note</span>
          <textarea className="textarea" rows={3} value={f.note} maxLength={2000} onChange={(e) => setF({ ...f, note: e.target.value })} />
        </label>
        <div className="toolbar">
          <button className="btn primary">{plan ? "Save" : "Add plan"}</button>
          {plan && <button type="button" className="btn" onClick={() => onDone(plan)}>{plan.doneAt ? "Mark not done" : "Mark done"}</button>}
          {plan && <button type="button" className="btn danger" onClick={() => onDelete(plan)}>Delete</button>}
        </div>
      </form>
      {plan && (
        <form
          className="toolbar pl-moveto"
          onSubmit={(e) => {
            e.preventDefault();
            onMove(plan, moveTo);
          }}
        >
          <label className="field">
            <span>Move to date</span>
            <input className="input" type="date" value={moveTo} onChange={(e) => setMoveTo(e.target.value)} required />
          </label>
          <button className="btn">Move</button>
        </form>
      )}
    </Sheet>
  );
}
