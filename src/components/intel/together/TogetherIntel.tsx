"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useEco } from "@/components/eco/hub/useEco";
import { TYPE_LABEL } from "@/lib/domain/types";
import type { TogetherInsight } from "@/lib/intel/together";
import { PlanResult } from "../planner/PlanResult";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

function Slots({ t }: { t: TogetherInsight }) {
  const { busy, run } = useEco();
  const [weekday, setWeekday] = useState("5");
  const [from, setFrom] = useState("19:00");
  const [to, setTo] = useState("21:00");
  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const end = to === "00:00" ? 1440 : toMin(to);
    run("together.slotAdd", { spaceId: t.spaceId, weekday: Number(weekday), startMin: toMin(from), endMin: end }, { ok: `Added ${DAYS[Number(weekday)]} ${from}–${to}.` });
  };
  return (
    <article className="panel ti-slots" aria-labelledby="ti-slots-h">
      <h3 id="ti-slots-h">When you&apos;re usually free together</h3>
      <p className="hint">Used only to suggest when. Nothing is scheduled until you add it.</p>
      {t.slots.length ? (
        <ul className="plain-list">
          {t.slots.map((s) => (
            <li key={s.id}>
              {s.label}
              <button type="button" className="btn small ghost" disabled={busy} onClick={() => run("together.slotRemove", { id: s.id }, { ok: `Removed ${s.label}.` })} aria-label={`Remove ${s.label}`}>Remove</button>
            </li>
          ))}
        </ul>
      ) : <p className="hint">No usual times yet.</p>}
      {t.nextSlot && <p className="hint">Next: {day(t.nextSlot.on)}, {t.nextSlot.from}–{t.nextSlot.to}.</p>}
      <form className="ti-slot-form" onSubmit={add}>
        <label className="field"><span>Day</span>
          <select className="select" value={weekday} onChange={(e) => setWeekday(e.target.value)}>{DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select>
        </label>
        <label className="field"><span>From</span><input className="input" type="time" value={from} onChange={(e) => setFrom(e.target.value)} required /></label>
        <label className="field"><span>To</span><input className="input" type="time" value={to} onChange={(e) => setTo(e.target.value)} required /></label>
        <button className="btn" disabled={busy}>Add</button>
      </form>
    </article>
  );
}

function MemberRating({ t }: { t: TogetherInsight }) {
  const { busy, run } = useEco();
  const titles = [...t.continueWatching, ...t.planned, ...t.retrospectives.map((r) => ({ mediaId: r.mediaId, title: r.title }))];
  const [mediaId, setMediaId] = useState(titles[0] ? String(titles[0].mediaId) : "");
  const [rater, setRater] = useState("together");
  const [rating, setRating] = useState("4");
  if (!titles.length) return null;
  return (
    <form
      className="ti-rate"
      onSubmit={(e) => {
        e.preventDefault();
        run("space.rating", { id: t.spaceId, mediaId: Number(mediaId), rating: Number(rating), rater }, { ok: rater === "together" ? "Saved the rating you gave together." : `Saved ${rater}'s rating (as you entered it).` });
      }}
    >
      <label className="field"><span>Title</span>
        <select className="select" value={mediaId} onChange={(e) => setMediaId(e.target.value)}>{titles.map((x) => <option key={x.mediaId} value={x.mediaId}>{x.title}</option>)}</select>
      </label>
      <label className="field"><span>Rated by</span>
        <select className="select" value={rater} onChange={(e) => setRater(e.target.value)}>
          <option value="together">All of us, together</option>
          {t.members.map((m) => <option key={m} value={m}>{m} (you enter it for them)</option>)}
        </select>
      </label>
      <label className="field"><span>Stars</span>
        <select className="select" value={rating} onChange={(e) => setRating(e.target.value)}>{[5, 4.5, 4, 3.5, 3, 2.5, 2, 1.5, 1, 0.5].map((r) => <option key={r} value={r}>{r}</option>)}</select>
      </label>
      <button className="btn" disabled={busy}>Save</button>
    </form>
  );
}

/** Together intelligence for one space: shared records only, never inferred preferences. */
export function TogetherIntel({ insight: t }: { insight: TogetherInsight }) {
  const router = useRouter();
  return (
    <section className="ti" aria-labelledby="ti-h">
      <header className="ti-head">
        <h2 id="ti-h">Together insights</h2>
        <ul className="ti-rules">{t.rules.map((r) => <li key={r}>{r}</li>)}</ul>
      </header>

      <article className="panel ti-next" aria-labelledby="ti-next-h">
        <h3 id="ti-next-h">What we watch next</h3>
        {t.next ? <PlanResult plan={t.next} mode="together" onChanged={() => router.refresh()} /> : <p className="hint">Add titles to this space&apos;s lists to get a suggestion.</p>}
      </article>

      <div className="ti-grid">
        <article className="panel" aria-labelledby="ti-cw-h">
          <h3 id="ti-cw-h">Continue together</h3>
          {t.continueWatching.length ? (
            <ul className="plain-list ti-list">
              {t.continueWatching.map((s) => (
                <li key={s.key}>
                  <Link href={s.href!}>{s.title}</Link> <span className={`kind-tag t-${s.type}`}>{TYPE_LABEL[s.type]}</span>
                  <div className="hint">{s.line}{s.lastTogether ? ` · last together ${s.lastTogether}` : ""}</div>
                  {s.shared.total > 1 && <progress max={s.shared.total} value={s.shared.done} aria-label={`${s.title}: ${s.shared.done} of ${s.shared.total} together`} />}
                </li>
              ))}
            </ul>
          ) : <p className="hint">Nothing in progress together.</p>}
        </article>

        <article className="panel" aria-labelledby="ti-cal-h">
          <h3 id="ti-cal-h">Shared calendar (30 days)</h3>
          {t.calendar.length ? (
            <ul className="plain-list">
              {t.calendar.map((c, i) => (
                <li key={i} className={c.done ? "is-muted" : ""}>
                  <b>{day(c.on)}{c.time ? ` ${c.time}` : ""}</b> · {c.href ? <Link href={c.href}>{c.title}</Link> : c.title} <span className="hint">{c.kind === "plan" ? "plan" : "release"}</span>
                </li>
              ))}
            </ul>
          ) : <p className="hint">No shared plans or releases coming up.</p>}
        </article>

        <article className="panel" aria-labelledby="ti-recent-h">
          <h3 id="ti-recent-h">Recent activity together</h3>
          {t.recent.length ? (
            <ul className="plain-list">{t.recent.map((r, i) => <li key={i}><b>{day(r.day)}</b> · <Link href={r.href}>{r.title}</Link> <span className="hint">{r.what}</span></li>)}</ul>
          ) : <p className="hint">No shared marks or sessions in the last 30 days.</p>}
        </article>

        <article className="panel" aria-labelledby="ti-mutual-h">
          <h3 id="ti-mutual-h">Mutual interest</h3>
          {t.mutual.length ? (
            <ul className="plain-list">{t.mutual.map((m) => <li key={m.mediaId}><Link href={m.href}>{m.title}</Link><div className="hint">{m.evidence.map((e) => e.text).join(" · ")}</div></li>)}</ul>
          ) : <p className="hint">Only explicit signals count here: ratings you entered for members, or planned titles also on your own queue.</p>}
        </article>
      </div>

      <article className="panel" aria-labelledby="ti-rank-h">
        <h3 id="ti-rank-h">Our rankings</h3>
        {t.rankings.length ? (
          <ol className="ti-rank">
            {t.rankings.map((r) => (
              <li key={r.mediaId}>
                <Link href={r.href}>{r.title}</Link> <b>{r.mean.toFixed(2)}★</b>
                <span className="hint"> {[r.together != null ? `together ${r.together}` : null, ...r.byRater.map((b) => `${b.rater} ${b.rating}`)].filter(Boolean).join(" · ")}</span>
              </li>
            ))}
          </ol>
        ) : <p className="hint">No shared ratings yet.</p>}
        {t.favourites.length > 0 && <p className="hint">Shared favourites: {t.favourites.map((f) => f.title).join(", ")}.</p>}
        <MemberRating t={t} />
      </article>

      {t.retrospectives.length > 0 && (
        <article className="panel" aria-labelledby="ti-retro-h">
          <h3 id="ti-retro-h">Finished together</h3>
          <ul className="plain-list ti-retro">
            {t.retrospectives.map((r) => (
              <li key={r.mediaId}>
                <Link href={r.href}>{r.title}</Link>
                <div className="hint">
                  {r.firstTogether ? `${r.firstTogether} → ${r.lastTogether} (${r.days} day${r.days === 1 ? "" : "s"})` : "No dated shared marks"}
                  {r.marks ? ` · ${r.marks} shared marks` : ""}
                  {r.sessions ? ` · ${r.sessions} sessions${r.sessionMin ? `, ${r.sessionMin} min recorded` : ""}` : ""}
                  {r.together != null ? ` · together ${r.together}★` : ""}
                  {r.mine != null ? ` · yours ${r.mine}★ (kept separate)` : ""}
                </div>
              </li>
            ))}
          </ul>
        </article>
      )}

      <Slots t={t} />
    </section>
  );
}
