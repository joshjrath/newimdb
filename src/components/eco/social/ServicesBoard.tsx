"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { eco } from "@/lib/client/eco";
import { useAction } from "@/components/useAction";
import { useToast } from "@/components/Toasts";
import { Sheet } from "@/components/ui/Sheet";
import type { Service } from "@/lib/repo/eco/services";

const CATEGORIES = [
  ["streaming", "Streaming"],
  ["gaming", "Gaming"],
  ["platform", "Store / platform"],
  ["reading", "Reading"],
  ["cinema", "Cinema"],
  ["music", "Music"],
  ["other", "Other"],
] as const;
const BILLING = [
  ["monthly", "Monthly"],
  ["yearly", "Yearly"],
  ["quarterly", "Quarterly"],
  ["weekly", "Weekly"],
  ["once", "One-off purchase"],
  ["free", "Free"],
] as const;
const STATUS = [
  ["active", "Active"],
  ["trial", "Trial"],
  ["paused", "Paused"],
  ["cancelled", "Cancelled"],
] as const;
const ACCESS = [
  ["subscription", "Subscription (access while paying)"],
  ["owned", "Owned (purchases stay yours)"],
  ["shared", "Shared by someone else"],
  ["free", "Free"],
] as const;
const ACCESS_SHORT: Record<Service["access"], string> = { subscription: "Subscription", owned: "Owned", shared: "Shared", free: "Free" };
const CAT_LABEL = Object.fromEntries(CATEGORIES) as Record<string, string>;

export function money(cents: number | null, currency: string | null) {
  if (cents == null) return "—";
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: currency ?? "USD" }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency ?? ""}`.trim();
  }
}
const fmtDay = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
function daysUntil(d: string) {
  const t = new Date();
  t.setHours(12, 0, 0, 0);
  return Math.round((Date.parse(`${d}T12:00:00`) - t.getTime()) / 86_400_000);
}

type Draft = { id?: number; name: string; category: Service["category"]; cost: string; currency: string; billing: string; renewsOn: string; status: Service["status"]; access: Service["access"]; sharedWith: string; region: string; note: string };
const blank = (): Draft => ({ name: "", category: "streaming", cost: "", currency: "USD", billing: "monthly", renewsOn: "", status: "active", access: "subscription", sharedWith: "", region: "", note: "" });
const toDraft = (s: Service): Draft => ({ id: s.id, name: s.name, category: s.category, cost: s.costCents != null ? (s.costCents / 100).toFixed(2) : "", currency: s.currency ?? "", billing: s.billing ?? "", renewsOn: s.renewsOn ?? "", status: s.status, access: s.access, sharedWith: s.sharedWith ?? "", region: s.region ?? "", note: s.note });
const fromDraft = (d: Draft) => ({
  ...(d.id ? { id: d.id } : {}),
  name: d.name.trim(),
  category: d.category,
  costCents: d.cost.trim() === "" ? null : Math.round(Number(d.cost) * 100),
  currency: d.currency.trim() ? d.currency.trim().toUpperCase() : null,
  billing: d.billing || null,
  renewsOn: d.renewsOn || null,
  status: d.status,
  access: d.access,
  sharedWith: d.sharedWith.trim() || null,
  region: d.region.trim() || null,
  note: d.note,
});

/** Services: costs per currency (never added across currencies), renewal reminders, ownership vs access. */
export function ServicesBoard({ initial, monthly, renewals }: { initial: Service[]; monthly: { currency: string; cents: number; services: number }[]; renewals: { id: number; name: string; renewsOn: string; costCents: number | null; currency: string | null }[] }) {
  const [services, setServices] = useState(initial);
  const [draft, setDraft] = useState<Draft | null>(null);
  const { busy, run } = useAction();
  const toast = useToast();
  const router = useRouter();
  useEffect(() => setServices(initial), [initial]);

  const save = async (d: Draft) => {
    const input = fromDraft(d);
    if (input.costCents != null && !(input.costCents >= 0)) return toast.push("error", "Cost must be a number, e.g. 9.99.");
    const prev = d.id ? services.find((s) => s.id === d.id) : null;
    const r = await run(() => eco<Service>("service.save", input));
    if (!r) return;
    setDraft(null);
    router.refresh();
    toast.push("ok", prev ? `Saved ${r.name}.` : `Added ${r.name}.`, prev ? { label: "Undo", run: async () => { await eco("service.save", fromDraft(toDraft(prev))); router.refresh(); } } : undefined);
  };
  const remove = async (s: Service) => {
    const r = await run(() => eco<{ undoToken: string | null }>("service.delete", { id: s.id }));
    if (r === undefined) return;
    setDraft(null);
    router.refresh();
    // Removing the record never cancels anything with the provider. Undo restores it and re-links its titles.
    toast.push("ok", `Removed ${s.name} from your records (nothing was cancelled with the provider).`, r?.undoToken ? { label: "Undo", run: async () => { try { await eco("undo", { token: r.undoToken }); toast.push("info", "Undone."); router.refresh(); } catch (e) { toast.push("error", `Couldn't undo: ${(e as Error).message}`); } } } : undefined);
  };

  const groups: { label: string; items: Service[] }[] = [
    { label: "Subscriptions", items: services.filter((s) => s.status !== "cancelled" && s.access === "subscription") },
    { label: "Owned and platforms", items: services.filter((s) => s.status !== "cancelled" && s.access === "owned") },
    { label: "Shared and free", items: services.filter((s) => s.status !== "cancelled" && (s.access === "shared" || s.access === "free")) },
    { label: "Cancelled", items: services.filter((s) => s.status === "cancelled") },
  ];
  return (
    <div className="stack loose">
      <p className="notice">Reminders only. Nothing here renews, cancels, buys or signs up for anything, and no details are sent to any provider.</p>
      <dl className="svc-summary">
        {monthly.length === 0 ? (
          <div>
            <dt>Per month</dt>
            <dd>—</dd>
          </div>
        ) : (
          monthly.map((m) => (
            <div key={m.currency}>
              <dt>Per month{monthly.length > 1 ? ` (${m.currency})` : ""}</dt>
              <dd>{money(m.cents, m.currency === "—" ? null : m.currency)}</dd>
              <small>{m.services} paid service{m.services === 1 ? "" : "s"}</small>
            </div>
          ))
        )}
        <div>
          <dt>Active</dt>
          <dd>{services.filter((s) => s.status === "active" || s.status === "trial").length}</dd>
        </div>
        <div>
          <dt>Renewing in 30 days</dt>
          <dd>{renewals.length}</dd>
        </div>
      </dl>
      {monthly.length > 1 && <p className="hint">Costs in different currencies are shown separately, never added together.</p>}

      {renewals.length > 0 && (
        <section className="panel stack tight" aria-labelledby="renewals">
          <h2 id="renewals" className="panel-title">Coming up</h2>
          <ul className="svc-renewals">
            {renewals.map((r) => {
              const n = daysUntil(r.renewsOn);
              return (
                <li key={r.id}>
                  <b>{r.name}</b>
                  <span>{n === 0 ? "renews today" : n === 1 ? "renews tomorrow" : `renews in ${n} days`} · {fmtDay(r.renewsOn)}</span>
                  <span className="num">{money(r.costCents, r.currency)}</span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <div className="toolbar">
        <button className="btn primary" onClick={() => setDraft(blank())}>Add a service</button>
      </div>

      {services.length === 0 && <p className="hint">No services recorded yet. Add the streaming services, game subscriptions, stores and libraries you use to see costs and renewals in one place.</p>}

      {groups.filter((g) => g.items.length).map((g) => (
        <section key={g.label} className="stack tight" aria-label={g.label}>
          <h2 className="panel-title">
            {g.label} <span className="row-count">{g.items.length}</span>
          </h2>
          <ul className="svc-grid">
            {g.items.map((s) => (
              <li key={s.id}>
                <button type="button" className={`svc-card status-${s.status}`} onClick={() => setDraft(toDraft(s))} aria-label={`Edit ${s.name}`}>
                  <span className="svc-top">
                    <b>{s.name}</b>
                    <small>{CAT_LABEL[s.category]}</small>
                  </span>
                  <span className="svc-cost">
                    {s.billing === "free" || s.access === "free" ? "Free" : s.costCents != null ? `${money(s.costCents, s.currency)}${s.billing && s.billing !== "once" ? ` / ${s.billing.replace("ly", "")}` : ""}` : "Cost not set"}
                  </span>
                  <span className="svc-tags">
                    <span className={`tag access-${s.access}`}>{ACCESS_SHORT[s.access]}</span>
                    {s.status !== "active" && <span className="tag">{STATUS.find((x) => x[0] === s.status)![1]}</span>}
                    {s.sharedWith && <span className="tag">with {s.sharedWith}</span>}
                    {s.region && <span className="tag">{s.region}</span>}
                  </span>
                  {s.renewsOn && s.status !== "cancelled" && <span className="hint">Renews {fmtDay(s.renewsOn)}</span>}
                  <span className="hint">
                    {s.titles > 0 ? `${s.titles} title${s.titles === 1 ? "" : "s"} you have through it` : "No titles linked"}
                    {s.availableQueued > 0 ? ` · ${s.availableQueued} planned title${s.availableQueued === 1 ? "" : "s"} listed there (as last verified)` : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}

      <Sheet open={draft != null} onClose={() => setDraft(null)} title={draft?.id ? "Edit service" : "Add a service"}>
        {draft && (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              save(draft);
            }}
          >
            <h2 className="panel-title">{draft.id ? `Edit ${draft.name}` : "Add a service"}</h2>
            <label className="field">
              <span>Name</span>
              <input className="input" value={draft.name} maxLength={100} required onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. a streaming service" />
            </label>
            <div className="form-grid">
              <label className="field">
                <span>Kind</span>
                <select className="select" value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value as Service["category"] })}>
                  {CATEGORIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </label>
              <label className="field">
                <span>Access</span>
                <select className="select" value={draft.access} onChange={(e) => setDraft({ ...draft, access: e.target.value as Service["access"] })}>
                  {ACCESS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </label>
              <label className="field">
                <span>Cost</span>
                <input className="input" inputMode="decimal" value={draft.cost} placeholder="9.99" onChange={(e) => setDraft({ ...draft, cost: e.target.value })} />
              </label>
              <label className="field">
                <span>Currency</span>
                <input className="input" value={draft.currency} maxLength={3} placeholder="USD" onChange={(e) => setDraft({ ...draft, currency: e.target.value.toUpperCase() })} />
              </label>
              <label className="field">
                <span>Billing</span>
                <select className="select" value={draft.billing} onChange={(e) => setDraft({ ...draft, billing: e.target.value })}>
                  <option value="">Not set</option>
                  {BILLING.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </label>
              <label className="field">
                <span>Next renewal</span>
                <input className="input" type="date" value={draft.renewsOn} onChange={(e) => setDraft({ ...draft, renewsOn: e.target.value })} />
              </label>
              <label className="field">
                <span>Status</span>
                <select className="select" value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value as Service["status"] })}>
                  {STATUS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </label>
              <label className="field">
                <span>Region</span>
                <input className="input" value={draft.region} maxLength={10} placeholder="US" onChange={(e) => setDraft({ ...draft, region: e.target.value })} />
              </label>
            </div>
            {draft.access === "shared" && (
              <label className="field">
                <span>Shared by</span>
                <input className="input" value={draft.sharedWith} maxLength={200} onChange={(e) => setDraft({ ...draft, sharedWith: e.target.value })} />
              </label>
            )}
            <label className="field">
              <span>Note</span>
              <textarea className="textarea" rows={2} value={draft.note} maxLength={2000} onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
            </label>
            <div className="toolbar">
              <button className="btn primary" disabled={busy || !draft.name.trim()}>{draft.id ? "Save" : "Add service"}</button>
              {draft.id && (
                <button type="button" className="btn danger" disabled={busy} onClick={() => remove(services.find((s) => s.id === draft.id)!)}>
                  Remove
                </button>
              )}
              <button type="button" className="btn ghost" onClick={() => setDraft(null)}>Cancel</button>
            </div>
          </form>
        )}
      </Sheet>
    </div>
  );
}
