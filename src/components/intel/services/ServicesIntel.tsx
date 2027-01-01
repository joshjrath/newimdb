"use client";
import Link from "next/link";
import { useState } from "react";
import { useEco } from "@/components/eco/hub/useEco";
import { TYPE_LABEL } from "@/lib/domain/types";
import type { LifeServicesInsight, Rate } from "@/lib/intel/services";

const money = (cents: number | null, cur: string | null) => (cents == null ? "—" : `${(cents / 100).toFixed(2)} ${cur ?? ""}`.trim());
const hours = (min: number) => (min < 60 ? `${min} min` : `${Math.round(min / 6) / 10} h`);

function Rates({ rates, missing, spendCurrencies }: { rates: Rate[]; missing: string[]; spendCurrencies: string[] }) {
  const { busy, run } = useEco();
  const base0 = rates[0]?.base ?? spendCurrencies.find((c) => c !== "—") ?? "USD";
  const [currency, setCurrency] = useState(missing.find((c) => c !== base0 && c !== "—") ?? "");
  const [base, setBase] = useState(base0);
  const [rate, setRate] = useState("");
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const cur = currency.trim().toUpperCase();
    const r = await run<{ before: Rate | null }>("services.rate", { currency: cur, base: base.trim().toUpperCase(), rate: Number(rate) }, {
      ok: `Saved: 1 ${cur} = ${rate} ${base.toUpperCase()}.`,
      undo: (res) => ({ action: "services.rateRestore", args: { currency: cur, before: res.before } }),
    });
    if (r) (setCurrency(""), setRate(""));
  };
  return (
    <section className="panel si-rates" aria-labelledby="si-rates-h">
      <h3 id="si-rates-h">Exchange rates you set</h3>
      <p className="hint">Totals across currencies appear only when every currency has a rate. Rates are yours: nothing is fetched or updated automatically.</p>
      {rates.length > 0 && (
        <ul className="plain-list si-rate-list">
          {rates.map((r) => (
            <li key={r.currency}>
              <span>1 {r.currency} = {r.rate} {r.base}</span>
              <span className="hint">set {r.updatedAt.slice(0, 10)}</span>
              <button type="button" className="btn small ghost" disabled={busy} onClick={() => run("services.rateRemove", { currency: r.currency }, { ok: `Removed the ${r.currency} rate.` })} aria-label={`Remove the ${r.currency} rate`}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="si-rate-form" onSubmit={save}>
        <label className="field"><span>1 of</span><input className="input" value={currency} onChange={(e) => setCurrency(e.target.value)} maxLength={3} placeholder="EUR" required pattern="[A-Za-z]{3}" /></label>
        <label className="field"><span>equals</span><input className="input" type="number" min={0.000001} step="any" value={rate} onChange={(e) => setRate(e.target.value)} required placeholder="1.08" /></label>
        <label className="field"><span>of</span><input className="input" value={base} onChange={(e) => setBase(e.target.value)} maxLength={3} required pattern="[A-Za-z]{3}" disabled={rates.length > 0} title={rates.length ? "All rates share one base" : undefined} /></label>
        <button className="btn" disabled={busy}>Save rate</button>
      </form>
    </section>
  );
}

/** Services intelligence: spend, renewals, usage from recorded time, and plain suggestions (never actions). */
export function ServicesIntel({ insight }: { insight: LifeServicesInsight }) {
  if (insight.state === "empty") return null;
  const spendCurrencies = insight.monthly.map((m) => m.currency);
  return (
    <section className="si" aria-labelledby="si-h">
      <header className="si-head">
        <h2 id="si-h">Insights</h2>
        <p className="hint">From what you&apos;ve recorded. Specular never signs up, cancels, renews or buys anything.</p>
      </header>

      <div className="si-grid">
        <article className="panel si-spend" aria-labelledby="si-spend-h">
          <h3 id="si-spend-h">Spend (active and trial)</h3>
          {insight.monthly.length ? (
            <table className="si-table">
              <thead><tr><th scope="col">Currency</th><th scope="col">Per month</th><th scope="col">Per year</th></tr></thead>
              <tbody>
                {insight.monthly.map((m) => (
                  <tr key={m.currency}>
                    <th scope="row">{m.currency === "—" ? "No currency entered" : m.currency}</th>
                    <td>{money(m.cents, m.currency === "—" ? null : m.currency)}</td>
                    <td>{money(insight.annual.find((a) => a.currency === m.currency)?.cents ?? null, m.currency === "—" ? null : m.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="hint">No recurring costs recorded.</p>}
          {insight.combined ? (
            <p className="si-combined">Combined: <b>{money(insight.combined.monthlyCents, insight.combined.currency)}</b> a month, <b>{money(insight.combined.annualCents, insight.combined.currency)}</b> a year, using your rates.</p>
          ) : insight.monthly.length > 1 ? (
            <p className="hint">No combined total: {insight.missingRates.length ? `no rate set for ${insight.missingRates.join(", ")}` : "set exchange rates to combine"}. Amounts in different currencies are never added together.</p>
          ) : null}
          <p className="hint">Subscriptions: {insight.access.subscription} · Owned/stores: {insight.access.owned} · Shared: {insight.access.shared} · Free: {insight.access.free}. Titles you own: {insight.ownedTitles}.</p>
        </article>

        <article className="panel si-renew" aria-labelledby="si-renew-h">
          <h3 id="si-renew-h">Renewals (next 30 days)</h3>
          {insight.renewals.length ? (
            <ul className="plain-list">
              {insight.renewals.map((r) => <li key={r.serviceId}><b>{r.name}</b> · {r.on} · {money(r.cents, r.currency)}</li>)}
            </ul>
          ) : <p className="hint">None coming up.</p>}
          {insight.staleRenewals.length > 0 && <p className="hint">Renewal date passed, worth updating: {insight.staleRenewals.map((s) => `${s.name} (${s.on})`).join(", ")}.</p>}
        </article>
      </div>

      {insight.suggestions.length > 0 && (
        <article className="panel si-sugg" aria-labelledby="si-sugg-h">
          <h3 id="si-sugg-h">Worth a look</h3>
          <ul className="plain-list">{insight.suggestions.map((s, i) => <li key={i}>{s.text}</li>)}</ul>
          <p className="hint">Suggestions only. Nothing here changes a subscription.</p>
        </article>
      )}

      <article className="panel si-usage" aria-labelledby="si-usage-h">
        <h3 id="si-usage-h">Usage from recorded time (last {insight.windowDays} days)</h3>
        <p className="hint">Only timed or logged sessions count, and only for titles linked to exactly one service (within the access dates you entered). Missing records ≠ unused.</p>
        <div className="si-table-wrap">
          <table className="si-table">
            <thead><tr><th scope="col">Service</th><th scope="col">Recorded</th><th scope="col">Cost per recorded hour</th><th scope="col">Queued or started on it</th></tr></thead>
            <tbody>
              {insight.details.map((d) => (
                <tr key={d.serviceId} className={d.status === "cancelled" ? "is-muted" : ""}>
                  <th scope="row">{d.name}<span className="hint"> · {d.status}</span></th>
                  <td>{d.recordedMin ? `${hours(d.recordedMin)} · ${d.sessions} session${d.sessions === 1 ? "" : "s"}` : <span className="hint">None recorded</span>}{d.ambiguousTitles ? <div className="hint">{d.ambiguousTitles} title{d.ambiguousTitles === 1 ? "" : "s"} linked to several services not counted</div> : null}</td>
                  <td>{d.costPerHourCents != null ? money(d.costPerHourCents, d.currency) : <span className="hint">—</span>}</td>
                  <td>
                    {d.queuedTitles.length ? (
                      <ul className="si-titles">
                        {d.queuedTitles.slice(0, 6).map((q) => (
                          <li key={q.mediaId}>
                            <Link href={q.href}>{q.title}</Link> <span className="hint">{TYPE_LABEL[q.type]} · {q.via === "access" ? "your access record" : `listed, checked ${q.verifiedAt?.slice(0, 10)}`}</span>
                          </li>
                        ))}
                        {d.queuedTitles.length > 6 && <li className="hint">+{d.queuedTitles.length - 6} more</li>}
                      </ul>
                    ) : <span className="hint">—</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </article>

      <Rates rates={insight.rates} missing={insight.missingRates} spendCurrencies={spendCurrencies} />
    </section>
  );
}
