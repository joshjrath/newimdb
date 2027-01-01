"use client";
import type { OfflineItem } from "../sync";
import { idb, idbAvailable } from "./idb";

/**
 * Titles you explicitly chose to keep on this device. Only minimal fields (title, artwork,
 * rating, progress, next episode/chapter). Removed on sign-out or when the server says you're
 * signed out. Nothing else of your library is stored offline.
 */
const MAX_POSTER_BYTES = 300_000;

export async function offlineItems(): Promise<OfflineItem[]> {
  if (!idbAvailable()) return [];
  return (await idb.all<OfflineItem>("library")).sort((a, b) => a.title.localeCompare(b.title));
}

/** Download (or refresh) these titles for offline use. */
export async function keepOffline(ids: number[]): Promise<{ saved: number }> {
  if (!ids.length) return { saved: 0 };
  const r = await fetch(`/api/sync/library?ids=${ids.join(",")}`, { credentials: "same-origin", cache: "no-store" });
  if (r.status === 401) throw Object.assign(new Error("Sign in to download titles."), { status: 401 });
  if (!r.ok) throw new Error("Couldn't download those titles.");
  const { items } = (await r.json()) as { items: OfflineItem[] };
  for (const it of items) {
    await idb.put("library", it);
    if (it.poster) {
      try {
        const p = await fetch(it.poster, { credentials: "same-origin" });
        const b = p.ok ? await p.blob() : null;
        if (b && b.size <= MAX_POSTER_BYTES && b.type.startsWith("image/")) await idb.put("posters", b, it.id);
      } catch {}
    }
  }
  return { saved: items.length };
}

export async function refreshOffline(): Promise<void> {
  const ids = (await offlineItems()).map((i) => i.id);
  if (ids.length) await keepOffline(ids);
}

export async function removeOffline(id: number) {
  await idb.del("library", id);
  await idb.del("posters", id);
}

export async function posterBlob(id: number): Promise<Blob | undefined> {
  return idbAvailable() ? idb.get<Blob>("posters", id) : undefined;
}

/** Update one stored item after a capture (so the next "next episode" is right while offline). */
export async function patchOffline(id: number, patch: Partial<OfflineItem>) {
  const cur = await idb.get<OfflineItem>("library", id);
  if (cur) await idb.put("library", { ...cur, ...patch });
}

/** Approximate bytes used by offline titles on this device. */
export async function offlineBytes(): Promise<number> {
  if (!idbAvailable()) return 0;
  const items = await idb.all<OfflineItem>("library");
  const posters = await idb.all<Blob>("posters");
  return new Blob([JSON.stringify(items)]).size + posters.reduce((n, b) => n + (b?.size ?? 0), 0);
}

/** Remove every offline title and its artwork (the queue of unsent captures is kept). */
export async function clearOfflineLibrary() {
  if (!idbAvailable()) return;
  await idb.clear("library");
  await idb.clear("posters");
}

/**
 * Sign-out cleanup: offline titles, artwork, cached app files and (when you confirmed it, after
 * being warned about anything not yet on the server) the change queue. The random device id is
 * kept: it isn't personal and lets the server recognise this device's earlier changes.
 */
export async function clearDeviceData(opts: { discardQueue?: boolean } = {}) {
  await clearOfflineLibrary();
  if (opts.discardQueue && idbAvailable()) {
    await idb.clear("queue");
    await idb.del("meta", "lastSync").catch(() => {});
  }
  // Service-worker caches: asked of every registration, and cleared directly from the page too.
  try {
    const regs = (await navigator.serviceWorker?.getRegistrations?.()) ?? [];
    for (const reg of regs) for (const w of [reg.active, reg.waiting, reg.installing]) w?.postMessage({ type: "clear-caches" });
  } catch {}
  try {
    if (typeof caches !== "undefined") for (const k of await caches.keys()) if (k.startsWith("specular-")) await caches.delete(k);
  } catch {}
}
