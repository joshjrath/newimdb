"use client";
import type { SyncOp, SyncOutcome } from "../../contracts";
import { OFFLINE_ACTIONS } from "../../contracts";
import { deviceId, idb, idbAvailable, randomId } from "./idb";

/**
 * Offline Quick Capture queue (browser). Ops wait here until the server confirms them.
 * States: pending → synced | failed (retries with backoff) | conflict (you choose) | rejected.
 * Nothing destructive can be queued (OFFLINE_ACTIONS only). Resolved conflicts and synced ops are
 * kept for a while as history on this device, then pruned.
 */
export type OpState = "pending" | "synced" | "failed" | "conflict" | "rejected" | "resolved";
export interface QueuedOp extends SyncOp {
  state: OpState;
  label: string;
  attempts: number;
  nextAttemptAt: number;
  message?: string;
  server?: unknown;
  updatedAt: string;
}
export type OfflineAction = (typeof OFFLINE_ACTIONS)[number];

const events = typeof window !== "undefined" ? new EventTarget() : null;
/** Fired whenever the queue changes ("change") or sign-in is needed to sync ("auth"). */
export function onQueue(type: "change" | "auth", fn: () => void): () => void {
  if (!events) return () => {};
  events.addEventListener(type, fn);
  return () => events.removeEventListener(type, fn);
}
const emit = (type: "change" | "auth") => {
  events?.dispatchEvent(new Event(type));
  try {
    new BroadcastChannel("specular-sync").postMessage(type); // other tabs
  } catch {}
};
if (typeof window !== "undefined" && typeof BroadcastChannel !== "undefined") {
  new BroadcastChannel("specular-sync").onmessage = (e) => events?.dispatchEvent(new Event(String(e.data)));
}

export async function listOps(): Promise<QueuedOp[]> {
  if (!idbAvailable()) return [];
  return (await idb.all<QueuedOp>("queue")).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function pendingCount(): Promise<number> {
  return (await listOps()).filter((o) => o.state === "pending" || o.state === "failed" || o.state === "conflict").length;
}

/** Add a capture to the queue (and try to send it right away when online). */
export async function enqueue(action: OfflineAction, args: Record<string, unknown>, opts: { label: string; baseVersion?: string | null; opId?: string; deviceId?: string }): Promise<QueuedOp> {
  if (!(OFFLINE_ACTIONS as readonly string[]).includes(action)) throw new Error(`${action} can't be queued offline.`);
  const now = new Date().toISOString();
  // Keep the caller's operation id when it has one (Quick Capture's first online attempt may have
  // reached the server): the server then recognises the replay and applies it at most once.
  const op: QueuedOp = { opId: opts.opId && /^[\w:-]{8,80}$/.test(opts.opId) ? opts.opId : randomId(), deviceId: opts.deviceId ?? (await deviceId()), action, args, baseVersion: opts.baseVersion ?? null, createdAt: now, state: "pending", label: opts.label.slice(0, 120), attempts: 0, nextAttemptAt: 0, updatedAt: now };
  await idb.put("queue", op);
  emit("change");
  if (typeof navigator !== "undefined" && navigator.onLine) void flush();
  return op;
}

const BACKOFF = [5_000, 15_000, 60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000];
let flushing: Promise<FlushResult> | null = null;
export interface FlushResult { sent: number; applied: number; conflicts: number; rejected: number; failed: number; auth: boolean; offline: boolean }

/** Send everything that's due. One flush at a time per tab (and across tabs where Web Locks exist). */
export function flush(force = false): Promise<FlushResult> {
  if (flushing) return flushing;
  const run = async () => doFlush(force);
  const locks = typeof navigator !== "undefined" ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
  flushing = (locks ? (locks.request("specular-sync", run) as unknown as Promise<FlushResult>) : run()).finally(() => (flushing = null));
  return flushing;
}

async function doFlush(force: boolean): Promise<FlushResult> {
  const res: FlushResult = { sent: 0, applied: 0, conflicts: 0, rejected: 0, failed: 0, auth: false, offline: false };
  const now = Date.now();
  const due = (await listOps()).filter((o) => (o.state === "pending" || o.state === "failed") && (force || o.nextAttemptAt <= now));
  for (let i = 0; i < due.length; i += 25) {
    const batch = due.slice(i, i + 25);
    let outcomes: SyncOutcome[];
    try {
      const r = await fetch("/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ ops: batch.map(({ opId, deviceId, action, args, baseVersion, createdAt }) => ({ opId, deviceId, action, args, baseVersion, createdAt })) }),
      });
      if (r.status === 401) {
        // Signed out / session expired: keep everything, ask to sign in.
        res.auth = true;
        emit("auth");
        break;
      }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      outcomes = ((await r.json()) as { outcomes: SyncOutcome[] }).outcomes;
    } catch {
      // Offline or interrupted: nothing is lost. The server's receipts make a resend safe
      // even if the first request did reach it.
      res.offline = typeof navigator !== "undefined" && !navigator.onLine;
      for (const op of batch) await markRetry(op, "Couldn't reach the server. Will retry.");
      res.failed += batch.length;
      break;
    }
    res.sent += batch.length;
    for (const o of outcomes) {
      const op = batch.find((b) => b.opId === o.opId);
      if (!op) continue;
      const upd = { ...op, updatedAt: new Date().toISOString(), message: o.message, server: o.server };
      if (o.status === "applied" || o.status === "duplicate") {
        res.applied++;
        await idb.put("queue", { ...upd, state: "synced" as OpState });
      } else if (o.status === "conflict") {
        res.conflicts++;
        await idb.put("queue", { ...upd, state: "conflict" as OpState });
      } else {
        res.rejected++;
        await idb.put("queue", { ...upd, state: "rejected" as OpState });
      }
    }
  }
  await prune();
  emit("change");
  return res;
}

async function markRetry(op: QueuedOp, message: string) {
  const attempts = op.attempts + 1;
  await idb.put("queue", { ...op, state: "failed", attempts, message, nextAttemptAt: Date.now() + BACKOFF[Math.min(attempts - 1, BACKOFF.length - 1)], updatedAt: new Date().toISOString() });
}

/**
 * Resolve a conflict. "server": keep what the server has (your queued change is set aside, kept
 * in history). "mine": re-send your change as a NEW deliberate operation based on the server's
 * current version — you chose it, so it's not a silent overwrite.
 */
export async function resolveConflict(opId: string, choice: "server" | "mine"): Promise<void> {
  const op = await idb.get<QueuedOp>("queue", opId);
  if (!op || op.state !== "conflict") return;
  const now = new Date().toISOString();
  await idb.put("queue", { ...op, state: "resolved", message: choice === "server" ? "Kept the server's version." : "Re-sent as a new change.", updatedAt: now });
  if (choice === "mine") {
    const serverVersion = (op.server as { version?: string } | null)?.version ?? null;
    await enqueue(op.action as OfflineAction, op.args, { label: `${op.label} (re-applied)`, baseVersion: serverVersion });
  }
  emit("change");
}

/** Discard an op that hasn't been confirmed yet (asks first in the UI). */
export async function discard(opId: string): Promise<void> {
  const op = await idb.get<QueuedOp>("queue", opId);
  if (!op || op.state === "synced") return;
  await idb.del("queue", opId);
  emit("change");
}

export async function retryNow(opId: string): Promise<void> {
  const op = await idb.get<QueuedOp>("queue", opId);
  if (op && op.state === "failed") await idb.put("queue", { ...op, nextAttemptAt: 0 });
  await flush(true);
}

/** Keep confirmed/resolved history for 7 days on the device. */
async function prune() {
  const cutoff = new Date(Date.now() - 7 * 86400_000).toISOString();
  for (const op of await listOps()) if ((op.state === "synced" || op.state === "resolved" || op.state === "rejected") && op.updatedAt < cutoff) await idb.del("queue", op.opId);
}
