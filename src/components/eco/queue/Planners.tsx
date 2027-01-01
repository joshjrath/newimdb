"use client";
import Link from "next/link";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { useToast } from "@/components/Toasts";
import { mediaHref } from "@/lib/domain/links";
import { TYPE_LABEL, MEDIA_TYPES, type MediaType } from "@/lib/domain/types";
import type { Suggestion } from "@/lib/repo/eco/queue";

function KindPicker({ value, onChange, idp }: { value: MediaType[]; onChange: (v: MediaType[]) => void; idp: string }) {
  return (
    <fieldset className="kind-picker">
      <legend className="label">Kinds (none = all)</legend>
      <div className="chips">
        {MEDIA_TYPES.map((k) => (
          <label key={k} className={`chip check-chip${value.includes(k) ? " on" : ""}`} htmlFor={`${idp}-${k}`}>
            <input id={`${idp}-${k}`} type="checkbox" className="visually-hidden" checked={value.includes(k)} onChange={(e) => onChange(e.target.checked ? [...value, k] : value.filter((x) => x !== k))} />
            {TYPE_LABEL[k]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** "What should I do tonight?": honest picks; only known lengths are claimed to fit. */
export function TonightPanel({ spaces }: { spaces: { id: number; name: string }[] }) {
  const toast = useToast();
  const [minutes, setMinutes] = useState(120);
  const [kinds, setKinds] = useState<MediaType[]>([]);
  const [space, setSpace] = useState<string>("");
  const [picks, setPicks] = useState<Suggestion[] | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      setPicks(await eco<Suggestion[]>("tonight", { minutes, kinds, spaceId: space ? Number(space) : null }));
    } catch (err) {
      toast.push("error", (err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="panel q-panel" aria-labelledby="tonight-h">
      <h2 id="tonight-h">What should I do tonight?</h2>
      <form className="stack tight" onSubmit={go}>
        <label className="field">
          <span>Time I have: {minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60 ? `${minutes % 60} min` : ""}` : `${minutes} min`}</span>
          <input type="range" min={15} max={360} step={15} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} aria-valuetext={`${minutes} minutes`} />
        </label>
        <KindPicker value={kinds} onChange={setKinds} idp="tn" />
        {spaces.length > 0 && (
          <label className="field">
            <span>With</span>
            <select className="select" value={space} onChange={(e) => setSpace(e.target.value)}>
              <option value="">Just me (my queue)</option>
              {spaces.map((s) => (
                <option key={s.id} value={s.id}>{s.name} (shared queue)</option>
              ))}
            </select>
          </label>
        )}
        <button className="btn primary self-start" disabled={busy}>{busy ? "Thinking…" : "Suggest"}</button>
      </form>
      {picks && (
        picks.length ? (
          <ol className="tn-picks">
            {picks.map((p) => (
              <li key={p.mediaId}>
                <Link href={mediaHref({ id: p.mediaId, type: p.type as MediaType, title: p.title })}><b>{p.title}</b></Link>
                <span className={`kind-tag t-${p.type}`}>{TYPE_LABEL[p.type as MediaType]}</span>
                <div className="tn-plan">{p.plan}</div>
                <div className="hint">{p.reasons.join(" · ")}{p.minutes == null && (p.type === "game" || ["book", "manga", "comic"].includes(p.type)) ? " · length isn't known, so nothing is promised to fit" : ""}</div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="hint">Nothing in your queue or in progress fits that. Try more time or other kinds.</p>
        )
      )}
    </section>
  );
}

interface Trip {
  screen: { mediaId: number; title: string; type: string; minutes: number; plan: string }[];
  untimed: { mediaId: number; title: string; type: string; left: string }[];
  minutesPlanned: number;
  minutesFree: number;
}

/** Travel planner: screen titles packed by known length; reading and games listed without a guessed time. */
export function TravelPanel() {
  const toast = useToast();
  const [hours, setHours] = useState(6);
  const [kinds, setKinds] = useState<MediaType[]>([]);
  const [trip, setTrip] = useState<Trip | null>(null);
  const go = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setTrip(await eco<Trip>("travel", { hours, kinds }));
    } catch (err) {
      toast.push("error", (err as Error).message);
    }
  };
  const href = (x: { mediaId: number; type: string; title: string }) => mediaHref({ id: x.mediaId, type: x.type as MediaType, title: x.title });
  return (
    <section className="panel q-panel" aria-labelledby="travel-h">
      <h2 id="travel-h">Travel planner</h2>
      <form className="stack tight" onSubmit={go}>
        <label className="field">
          <span>Trip length (hours)</span>
          <input className="input" type="number" min={0.5} max={240} step={0.5} value={hours} onChange={(e) => setHours(Number(e.target.value))} />
        </label>
        <KindPicker value={kinds} onChange={setKinds} idp="tr" />
        <button className="btn self-start">Plan from my queue</button>
      </form>
      {trip && (
        <div className="stack tight">
          <p className="hint">{Math.round(trip.minutesPlanned / 6) / 10} h of screen time planned, {Math.round(trip.minutesFree / 6) / 10} h free.</p>
          {trip.screen.length > 0 && (
            <ul className="plain-list">
              {trip.screen.map((s) => (
                <li key={s.mediaId}><Link href={href(s)}>{s.title}</Link> · {s.plan} · {s.minutes} min</li>
              ))}
            </ul>
          )}
          {trip.untimed.length > 0 && (
            <>
              <h3 className="label">Also take (time not estimated)</h3>
              <ul className="plain-list">
                {trip.untimed.map((s) => (
                  <li key={s.mediaId}><Link href={href(s)}>{s.title}</Link> · {TYPE_LABEL[s.type as MediaType]} · {s.left}</li>
                ))}
              </ul>
            </>
          )}
          {!trip.screen.length && !trip.untimed.length && <p className="hint">Nothing in your queue for those kinds.</p>}
        </div>
      )}
    </section>
  );
}
