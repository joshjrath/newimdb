import type { SyncOp, SyncOutcome, SyncResolution } from "../../contracts";
import { OFFLINE_ACTIONS } from "../../contracts";

/**
 * The offline queue's logic, independent of the browser: storage and network are injected, so
 * the same code runs in the app (IndexedDB + fetch, see queue.ts) and in tests (in-memory fakes).
 *
 * States of a queued op:
 *   pending   saved on this device, not yet on the server
 *   failed    saved on this device, the last attempt couldn't reach the server (retries with backoff)
 *   conflict  the server didn't apply it: something changed there; waiting for your choice
 *   rejected  the server refused it (it was never applied); kept until you export or discard it
 *   synced    confirmed applied on the server ("Saved to the server")
 *   resolved  conflict settled by keeping the server's version (nothing of it was applied)
 *
 * Rules:
 *   - Nothing unsynced or unresolved (pending, failed, conflict, rejected) is ever expired or
 *     discarded automatically. Only synced/resolved history is pruned (after 7 days).
 *   - A reply of "duplicate" means the server genuinely applied it before: synced. A repeated
 *     rejection stays rejected; a repeated conflict stays a conflict.
 *   - A 401 (session ended) keeps everything exactly as it is and asks you to sign in again.
 *   - Discarding is explicit (the caller must pass confirmed: true after asking you).
 */
export type OpState = "pending" | "synced" | "failed" | "conflict" | "rejected" | "resolved";
export interface QueuedOp extends SyncOp {
  state: OpState;
  label: string;
  attempts: number;
  nextAttemptAt: number;
  message?: string;
  server?: unknown;
  resolution?: SyncResolution | null;
  updatedAt: string;
}
export type OfflineAction = (typeof OFFLINE_ACTIONS)[number];

export interface QueueStore {
  all(): Promise<QueuedOp[]>;
  get(opId: string): Promise<QueuedOp | undefined>;
  put(op: QueuedOp): Promise<void>;
  del(opId: string): Promise<void>;
  clear(): Promise<void>;
}
/** A reply from the server; a thrown error means the request never completed (offline, interrupted). */
export interface Reply<T> { status: number; body?: T }
export interface Transport {
  send(ops: SyncOp[]): Promise<Reply<{ outcomes: SyncOutcome[] }>>;
  status(opIds: string[]): Promise<Reply<{ outcomes: SyncOutcome[] }>>;
  resolve(body: Record<string, unknown>): Promise<Reply<{ outcome: SyncOutcome }>>;
}
export interface QueueEnv {
  now(): number;
  online(): boolean;
  newId(): string;
  deviceId(): Promise<string>;
  emit(type: "change" | "auth"): void;
}

export const UNRESOLVED_STATES: readonly OpState[] = ["pending", "failed", "conflict", "rejected"];
export const isUnresolved = (op: Pick<QueuedOp, "state">) => UNRESOLVED_STATES.includes(op.state);

/** Plain-language state, so "saved on this device" is never confused with "saved to the server". */
export function stateText(op: Pick<QueuedOp, "state" | "resolution">): string {
  switch (op.state) {
    case "pending":
      return "Saved on this device (not yet on the server)";
    case "failed":
      return "Saved on this device (not yet on the server) — will retry";
    case "conflict":
      return "Not applied — needs your choice";
    case "rejected":
      return "Not saved — the server refused it";
    case "synced":
      return op.resolution === "mine" ? "Saved to the server (as your deliberate change)" : "Saved to the server";
    case "resolved":
      return op.resolution === "acknowledged" ? "Dismissed — it was never applied" : "Resolved — the server's version was kept";
  }
}

export const BACKOFF_MS = [5_000, 15_000, 60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000];
const HISTORY_MS = 7 * 86400_000;
const BATCH = 25;

export interface FlushResult { sent: number; applied: number; conflicts: number; rejected: number; failed: number; auth: boolean; offline: boolean }
export class QueueError extends Error {
  constructor(message: string, public code: "offline" | "auth" | "state" | "server") {
    super(message);
  }
}

export function createQueue(store: QueueStore, transport: Transport, env: QueueEnv) {
  const iso = () => new Date(env.now()).toISOString();
  let flushing: Promise<FlushResult> | null = null;

  async function list(): Promise<QueuedOp[]> {
    return (await store.all()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /** Apply the server's verdict on an op to the local copy. */
  function withOutcome(op: QueuedOp, o: SyncOutcome): QueuedOp {
    const base = { ...op, updatedAt: iso(), message: o.message, resolution: o.resolution ?? op.resolution ?? null };
    switch (o.status) {
      case "applied":
      case "duplicate":
        return { ...base, state: "synced", server: undefined, message: o.resolution === "mine" ? "Applied when you resolved the conflict." : "Saved to the server." };
      case "conflict":
        return { ...base, state: "conflict", server: o.server };
      case "rejected":
        return o.resolution === "acknowledged" ? { ...base, state: "resolved" } : { ...base, state: "rejected" };
      case "resolved":
        return { ...base, state: "resolved", server: undefined };
      case "unknown":
        // The server holds no receipt (e.g. it was restored from a backup older than this op). The op
        // was never applied there, so sending it again is safe: it gets checked afresh.
        return { ...base, state: "pending", attempts: 0, nextAttemptAt: 0, message: "The server has no record of this yet; it will be sent again." };
    }
  }

  async function enqueue(action: OfflineAction, args: Record<string, unknown>, opts: { label: string; baseVersion?: string | null; opId?: string; deviceId?: string }): Promise<QueuedOp> {
    if (!(OFFLINE_ACTIONS as readonly string[]).includes(action)) throw new QueueError(`${action} can't be queued offline.`, "state");
    const now = iso();
    const opId = opts.opId && /^[A-Za-z0-9_-]{8,80}$/.test(opts.opId) ? opts.opId : env.newId();
    if (await store.get(opId)) throw new QueueError("That change is already queued.", "state");
    const op: QueuedOp = { opId, deviceId: opts.deviceId ?? (await env.deviceId()), action, args, baseVersion: opts.baseVersion ?? null, createdAt: now, state: "pending", label: opts.label.slice(0, 120), attempts: 0, nextAttemptAt: 0, updatedAt: now };
    await store.put(op);
    env.emit("change");
    if (env.online()) void flush().catch(() => {});
    return op;
  }

  async function markRetry(op: QueuedOp, message: string) {
    const attempts = op.attempts + 1;
    await store.put({ ...op, state: "failed", attempts, message, nextAttemptAt: env.now() + BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)], updatedAt: iso() });
  }

  async function doFlush(force: boolean): Promise<FlushResult> {
    const res: FlushResult = { sent: 0, applied: 0, conflicts: 0, rejected: 0, failed: 0, auth: false, offline: false };
    const now = env.now();
    const due = (await list()).filter((o) => (o.state === "pending" || o.state === "failed") && (force || o.nextAttemptAt <= now));
    for (let i = 0; i < due.length; i += BATCH) {
      const batch = due.slice(i, i + BATCH);
      let reply: Reply<{ outcomes: SyncOutcome[] }>;
      try {
        reply = await transport.send(batch.map(({ opId, deviceId, action, args, baseVersion, createdAt }) => ({ opId, deviceId, action, args, baseVersion, createdAt })));
      } catch {
        // Offline or interrupted (the server may even have applied it): nothing is lost, and the
        // server's receipts make the resend safe.
        res.offline = !env.online();
        for (const op of batch) await markRetry(op, "Couldn't reach the server. Will retry.");
        res.failed += batch.length;
        break;
      }
      if (reply.status === 401) {
        // Session ended: keep everything as it is; ask to sign in, then carry on.
        res.auth = true;
        env.emit("auth");
        break;
      }
      if (reply.status < 200 || reply.status >= 300 || !reply.body) {
        for (const op of batch) await markRetry(op, `The server couldn't take this right now (HTTP ${reply.status}). Will retry.`);
        res.failed += batch.length;
        break;
      }
      res.sent += batch.length;
      const byId = new Map(reply.body.outcomes.map((o) => [o.opId, o]));
      for (const op of batch) {
        const o = byId.get(op.opId);
        if (!o) {
          await markRetry(op, "No answer for this one. Will retry.");
          res.failed++;
          continue;
        }
        const next = withOutcome(op, o);
        await store.put(next);
        if (next.state === "synced") res.applied++;
        else if (next.state === "conflict") res.conflicts++;
        else if (next.state === "rejected") res.rejected++;
      }
    }
    if (!res.auth && !res.offline) await refresh().catch(() => {});
    await prune();
    env.emit("change");
    return res;
  }

  /** One flush at a time. */
  function flush(force = false): Promise<FlushResult> {
    if (flushing) return flushing;
    flushing = doFlush(force).finally(() => (flushing = null));
    return flushing;
  }

  /** Ask the server for the current outcome of conflicts/rejections held here (settled elsewhere?). */
  async function refresh(): Promise<void> {
    const held = (await list()).filter((o) => o.state === "conflict" || o.state === "rejected");
    for (let i = 0; i < held.length; i += 200) {
      const chunk = held.slice(i, i + 200);
      const reply = await transport.status(chunk.map((o) => o.opId));
      if (reply.status === 401) {
        env.emit("auth");
        return;
      }
      if (reply.status !== 200 || !reply.body) return;
      for (const o of reply.body.outcomes) {
        const op = chunk.find((c) => c.opId === o.opId);
        if (op) await store.put(withOutcome(op, o));
      }
    }
  }

  /**
   * Settle a conflict. "server": keep what the server has (nothing of yours is applied). "mine":
   * apply your change as a new, deliberate change, only if the server is still as you saw it.
   * Needs a connection; the server does it in one transaction and it's safe to repeat.
   */
  async function resolve(opId: string, choice: "server" | "mine", target?: Record<string, number>): Promise<QueuedOp> {
    const op = await store.get(opId);
    if (!op || op.state !== "conflict") throw new QueueError("This change isn't waiting for a choice any more.", "state");
    const seenVersion = (op.server as { version?: string } | null)?.version ?? null;
    let reply: Reply<{ outcome: SyncOutcome }>;
    try {
      reply = await transport.resolve(choice === "server" ? { opId, choice } : { opId, choice, op: { action: op.action, args: op.args }, seenVersion, ...(target ? { target } : {}) });
    } catch {
      throw new QueueError("You're offline. Your change is still saved on this device; choose again when you're connected.", "offline");
    }
    if (reply.status === 401) {
      env.emit("auth");
      throw new QueueError("Your session has ended. Sign in again, then choose — nothing has been lost.", "auth");
    }
    if (reply.status !== 200 || !reply.body) throw new QueueError(`The server couldn't settle this (HTTP ${reply.status}). Nothing changed.`, "server");
    const next = withOutcome(op, reply.body.outcome);
    await store.put(next);
    env.emit("change");
    return next;
  }

  /** Remove an op from this device. Anything not yet saved to the server needs your explicit confirmation. */
  async function discard(opId: string, opts: { confirmed?: boolean } = {}): Promise<boolean> {
    const op = await store.get(opId);
    if (!op) return false;
    if (isUnresolved(op) && !opts.confirmed) throw new QueueError("Confirm first: this change isn't saved on the server.", "state");
    // Tell the server you've let it go (best effort), so its open list matches.
    if (env.online() && (op.state === "conflict" || op.state === "rejected")) {
      try {
        await transport.resolve({ opId, choice: op.state === "conflict" ? "server" : "acknowledge" });
      } catch {}
    }
    await store.del(opId);
    env.emit("change");
    return true;
  }

  async function retry(opId: string): Promise<FlushResult> {
    const op = await store.get(opId);
    if (op && op.state === "failed") await store.put({ ...op, nextAttemptAt: 0 });
    return flush(true);
  }

  /** Only confirmed history (synced/resolved) leaves on its own, after 7 days. Never unsynced work. */
  async function prune(): Promise<number> {
    const cutoff = new Date(env.now() - HISTORY_MS).toISOString();
    let n = 0;
    for (const op of await list())
      if ((op.state === "synced" || op.state === "resolved") && op.updatedAt < cutoff) {
        await store.del(op.opId);
        n++;
      }
    return n;
  }

  async function unresolved(): Promise<QueuedOp[]> {
    return (await list()).filter(isUnresolved);
  }

  /** A file you can keep: every change not yet saved on the server, exactly as queued. */
  async function exportUnresolved(): Promise<{ format: string; version: 1; exportedAt: string; note: string; ops: QueuedOp[] }> {
    return {
      format: "specular-unsynced-changes",
      version: 1,
      exportedAt: iso(),
      note: "Changes saved on one device that were not (yet) saved to the server. Nothing here was applied unless its state says synced.",
      ops: await unresolved(),
    };
  }

  /** Everything on this device's queue goes (sign-out). The caller warns and offers export first. */
  async function clearAll(): Promise<void> {
    await store.clear();
    env.emit("change");
  }

  return { list, enqueue, flush, refresh, resolve, discard, retry, prune, unresolved, exportUnresolved, clearAll, withOutcome };
}
export type Queue = ReturnType<typeof createQueue>;
