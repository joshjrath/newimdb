"use client";
import Link from "next/link";
import { useState } from "react";
import { useEco } from "@/components/eco/hub/useEco";
import type { OwnedItem } from "@/lib/s4/track/collection";
import { CONDITIONS, CONDITION_LABEL, money } from "@/lib/s4/track/labels";
import type { MediaType } from "@/lib/domain/types";

const toCents = (v: string) => (v.trim() === "" ? null : Math.round(Number(v.replace(",", ".")) * 100));

/**
 * Your copies of this title: each physical or digital copy is its own record (condition, price
 * paid, shelf, collector's edition), and a wishlist entry can become an owned copy. There is still
 * one review and rating for the title, however many copies you keep.
 */
export function OwnershipPanel({ mediaId, type, copies, editions }: { mediaId: number; type: MediaType; copies: OwnedItem[]; editions: { id: number; label: string; format: string }[] }) {
  const { busy, run } = useEco();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ wishlist: false, editionId: "", platform: "", condition: "", price: "", currency: "EUR", acquiredOn: "", shelf: "", collector: false, note: "" });
  const owned = copies.filter((c) => !c.wishlist);
  const wish = copies.filter((c) => c.wishlist);
  const physical = type === "movie" || type === "tv" || type === "anime" ? "Blu-ray, DVD or digital" : type === "game" ? "disc, cartridge or digital" : "print, e-book or audio";

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const priceCents = toCents(f.price);
    if (priceCents != null && (Number.isNaN(priceCents) || priceCents < 0)) return;
    run(
      "collection.own",
      { mediaId, copy: { wishlist: f.wishlist, editionId: f.editionId ? Number(f.editionId) : null, platform: f.platform || null, condition: (f.condition || null) as never, priceCents, currency: priceCents != null ? f.currency.toUpperCase() : null, acquiredOn: f.acquiredOn || null, shelf: f.shelf || null, collector: f.collector, note: f.note } },
      { ok: f.wishlist ? "Added to your wishlist." : "Added to your collection." },
    ).then((r) => r && (setOpen(false), setF({ ...f, price: "", note: "", acquiredOn: "" })));
  };

  return (
    <section className="panel eco-panel trk-own" aria-labelledby={`own-h-${mediaId}`}>
      <header className="eco-head">
        <h2 id={`own-h-${mediaId}`}>In your collection</h2>
        <Link className="row-link push-left" href="/collection">Collection Room →</Link>
      </header>
      {owned.length === 0 && wish.length === 0 && <p className="hint">Track the copies you own ({physical}) or want. Subscriptions and loans stay under Editions &amp; access.</p>}
      {owned.length > 0 && (
        <ul className="trk-copies">
          {owned.map((c) => (
            <li key={c.id}>
              <span className="trk-copy-main">
                <b>{c.editionLabel ?? c.platform ?? "Copy"}</b>
                {c.collector && <span className="pill">Collector&apos;s</span>}
                <small>{[c.editionFormat, c.platform && c.editionLabel ? c.platform : null, c.condition ? CONDITION_LABEL[c.condition] : null, c.shelf ? `Shelf: ${c.shelf}` : null, money(c.priceCents, c.currency) ? `Paid ${money(c.priceCents, c.currency)}` : null, c.acquiredOn ? `since ${c.acquiredOn}` : null].filter(Boolean).join(" · ")}</small>
              </span>
              <button className="btn small ghost" aria-label={`Remove copy ${c.editionLabel ?? c.platform ?? ""}`} disabled={busy} onClick={() => run("collection.ownRemove", { id: c.id }, { ok: "Copy removed." })}>✕</button>
            </li>
          ))}
        </ul>
      )}
      {wish.length > 0 && (
        <>
          <h3 className="cmd-sub">Wishlist</h3>
          <ul className="trk-copies">
            {wish.map((c) => (
              <li key={c.id}>
                <span className="trk-copy-main"><b>{c.editionLabel ?? (c.note || "Any edition")}</b><small>{[c.platform, c.collector ? "collector's edition" : null].filter(Boolean).join(" · ")}</small></span>
                <button className="btn small" disabled={busy} onClick={() => run("collection.acquire", { id: c.id }, { ok: "Moved to your collection. Add the date and price if you like." })}>Got it</button>
                <button className="btn small ghost" aria-label="Remove from wishlist" disabled={busy} onClick={() => run("collection.ownRemove", { id: c.id }, { ok: "Removed from your wishlist." })}>✕</button>
              </li>
            ))}
          </ul>
        </>
      )}
      {!open ? (
        <div className="toolbar">
          <button className="btn small" onClick={() => (setF({ ...f, wishlist: false }), setOpen(true))}>Add a copy</button>
          <button className="btn small ghost" onClick={() => (setF({ ...f, wishlist: true }), setOpen(true))}>Add to wishlist</button>
        </div>
      ) : (
        <form className="trk-detail-grid" onSubmit={submit} aria-label={f.wishlist ? "Add to wishlist" : "Add a copy"}>
          {editions.length > 0 && (
            <label className="field"><span>Edition</span>
              <select className="select" value={f.editionId} onChange={(e) => setF({ ...f, editionId: e.target.value })}>
                <option value="">Not specified</option>{editions.map((e) => <option key={e.id} value={e.id}>{e.label} ({e.format})</option>)}
              </select>
            </label>
          )}
          <label className="field"><span>{type === "game" ? "Platform" : "Format / platform"}</span><input className="input" value={f.platform} maxLength={60} placeholder={type === "game" ? "e.g. Switch" : "e.g. 4K Blu-ray"} onChange={(e) => setF({ ...f, platform: e.target.value })} /></label>
          {!f.wishlist && (
            <>
              <label className="field"><span>Condition</span>
                <select className="select" value={f.condition} onChange={(e) => setF({ ...f, condition: e.target.value })}>
                  <option value="">—</option>{CONDITIONS.map((c) => <option key={c} value={c}>{CONDITION_LABEL[c]}</option>)}
                </select>
              </label>
              <label className="field"><span>Price paid</span><input className="input num" inputMode="decimal" value={f.price} placeholder="optional" onChange={(e) => setF({ ...f, price: e.target.value })} /></label>
              <label className="field"><span>Currency</span><input className="input" value={f.currency} maxLength={3} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} /></label>
              <label className="field"><span>Bought on</span><input className="input" type="date" value={f.acquiredOn} onChange={(e) => setF({ ...f, acquiredOn: e.target.value })} /></label>
              <label className="field"><span>Shelf</span><input className="input" value={f.shelf} maxLength={60} placeholder="e.g. Living room" onChange={(e) => setF({ ...f, shelf: e.target.value })} /></label>
            </>
          )}
          <label className="check"><input type="checkbox" checked={f.collector} onChange={(e) => setF({ ...f, collector: e.target.checked })} /> Collector&apos;s edition</label>
          <label className="field wide"><span>Note</span><input className="input" value={f.note} maxLength={2000} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
          <div className="toolbar wide">
            <button className="btn small primary" disabled={busy}>{f.wishlist ? "Add to wishlist" : "Add copy"}</button>
            <button type="button" className="btn small ghost" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </form>
      )}
    </section>
  );
}
