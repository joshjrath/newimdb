"use client";
import { eco } from "@/lib/client/eco";
import { ApiError } from "@/lib/client/api";
import type { SyncOp } from "@/lib/s4/contracts";

export type CaptureReply = { status: "applied" | "duplicate" | "conflict" | "rejected" | "queued"; message: string; result?: unknown; server?: unknown; opId?: string };

const DEVICE_KEY = "specular.deviceId";
/** A stable, random id for this browser (no personal data). */
export function deviceId(): string {
  try {
    let d = localStorage.getItem(DEVICE_KEY);
    if (!d) localStorage.setItem(DEVICE_KEY, (d = `web-${crypto.randomUUID().slice(0, 12)}`));
    return d;
  } catch {
    return "web";
  }
}

/**
 * The offline queue is owned by the device area; it registers itself here when available.
 * Contract: enqueue(op) stores the op durably and replays it later through POST /api/eco with the
 * same opId, so the server applies it at most once.
 */
type Queue = { enqueue: (op: SyncOp) => Promise<void> | void };
const queue = () => (globalThis as { __specularQueue?: Queue }).__specularQueue;

/**
 * Send a capture action with an idempotency key. If the network is unreachable and an offline
 * queue is installed, the action is queued (never silently dropped); otherwise the error surfaces.
 */
export async function sendCapture(action: string, args: Record<string, unknown>): Promise<CaptureReply> {
  const op: SyncOp = { opId: `cap-${crypto.randomUUID()}`, deviceId: deviceId(), action, args, createdAt: new Date().toISOString() };
  try {
    return await eco<CaptureReply>(action, { ...args, opId: op.opId, deviceId: op.deviceId, at: op.createdAt });
  } catch (e) {
    const q = queue();
    if (e instanceof ApiError && e.status === 0 && q) {
      await q.enqueue({ ...op, args: { ...args, opId: op.opId, deviceId: op.deviceId, at: op.createdAt } });
      return { status: "queued", message: "You're offline: saved on this device and it will sync when you're back.", opId: op.opId };
    }
    throw e;
  }
}
