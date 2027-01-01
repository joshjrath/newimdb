"use client";
import type { SyncOp } from "../../contracts";
import { deviceId, idb, idbAvailable, randomId } from "./idb";
import { createQueue, type FlushResult, type OfflineAction, type QueuedOp, type QueueStore, type Transport } from "./queueCore";

export type { FlushResult, OfflineAction, OpState, QueuedOp } from "./queueCore";
export { isUnresolved, stateText, QueueError } from "./queueCore";

/**
 * Offline Quick Capture queue in the browser: IndexedDB storage + fetch transport around the
 * queue logic in queueCore.ts (which is where the rules live and are tested).
 */
const events = typeof window !== "undefined" ? new EventTarget() : null;
/** Fired whenever the queue changes ("change") or sign-in is needed to sync ("auth"). */
export function onQueue(type: "change" | "auth", fn: () => void): () => void {
  if (!events) return () => {};
  events.addEventListener(type, fn);
  return () => events.removeEventListener(type, fn);
}
let channel: BroadcastChannel | null = null;
if (typeof window !== "undefined" && typeof BroadcastChannel !== "undefined") {
  channel = new BroadcastChannel("specular-sync");
  channel.onmessage = (e) => events?.dispatchEvent(new Event(String(e.data)));
}
const emit = (type: "change" | "auth") => {
  events?.dispatchEvent(new Event(type));
  try {
    channel?.postMessage(type); // other tabs
  } catch {}
};

const memory = new Map<string, QueuedOp>(); // only when IndexedDB is unavailable (private modes)
const store: QueueStore = {
  all: async () => (idbAvailable() ? idb.all<QueuedOp>("queue") : [...memory.values()]),
  get: async (id) => (idbAvailable() ? idb.get<QueuedOp>("queue", id) : memory.get(id)),
  put: async (op) => (idbAvailable() ? idb.put("queue", op) : void memory.set(op.opId, op)),
  del: async (id) => (idbAvailable() ? idb.del("queue", id) : void memory.delete(id)),
  clear: async () => (idbAvailable() ? idb.clear("queue") : memory.clear()),
};

async function post<T>(url: string, body: unknown) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", cache: "no-store", body: JSON.stringify(body) });
  let json: T | undefined;
  try {
    json = r.ok ? ((await r.json()) as T) : undefined;
  } catch {
    json = undefined; // a cut-off body counts as no answer
    if (r.ok) throw new Error("interrupted");
  }
  return { status: r.status, body: json };
}
const transport: Transport = {
  send: (ops: SyncOp[]) => post("/api/sync", { ops }),
  status: (opIds) => post("/api/sync/status", { opIds }),
  resolve: (body) => post("/api/sync/resolve", body),
};

const q = createQueue(store, transport, {
  now: () => Date.now(),
  online: () => typeof navigator === "undefined" || navigator.onLine,
  newId: () => randomId(),
  deviceId: () => (idbAvailable() ? deviceId() : Promise.resolve("nodb-device")),
  emit,
});

export const listOps = () => q.list();
export const unresolvedOps = () => q.unresolved();
/** Changes on this device that are not (yet) saved on the server: pending, failed, conflict, rejected. */
export async function pendingCount(): Promise<number> {
  return (await q.unresolved()).length;
}
export const enqueue = (action: OfflineAction, args: Record<string, unknown>, opts: { label: string; baseVersion?: string | null; opId?: string; deviceId?: string }) => q.enqueue(action, args, opts);

/** Send everything that's due: one flush per tab, and across tabs where Web Locks exist. */
export function flush(force = false): Promise<FlushResult> {
  const locks = typeof navigator !== "undefined" ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
  return locks ? (locks.request("specular-sync", () => q.flush(force)) as unknown as Promise<FlushResult>) : q.flush(force);
}
export const resolveConflict = (opId: string, choice: "server" | "mine", target?: Record<string, number>) => q.resolve(opId, choice, target);
export const discard = (opId: string, opts: { confirmed?: boolean } = {}) => q.discard(opId, opts);
export const retryNow = (opId: string) => q.retry(opId);
export const clearQueue = () => q.clearAll();
export const exportUnresolved = () => q.exportUnresolved();

/** Save every unsynced change as a JSON file (nothing leaves the device otherwise). */
export async function downloadUnresolved(): Promise<number> {
  const data = await q.exportUnresolved();
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `specular-unsynced-changes-${data.exportedAt.slice(0, 19).replace(/[:T]/g, "-")}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return data.ops.length;
}
