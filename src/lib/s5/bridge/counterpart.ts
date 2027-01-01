import { hashToken, sameHash, sign } from "../../s4/bridge/tokens";
import { sha256 } from "./ack";
import type { PinnedTarget, Transport, TransportRequest, TransportResponse } from "./net";

/**
 * SYNTHETIC counterparts for contract tests (MOCK — fictional, in-process or on localhost only).
 * They implement the receiving and pulling side of the provisional protocol the way a real Ash HQ
 * or Specular HQ is expected to, so Entertainment OS's sender and feeds are tested against an
 * independent implementation. Nothing here ever contacts a real app.
 */
export type ReceiverBehaviour = "ack" | "bare200" | "bare409" | "wrong-hash" | "wrong-id" | "reject" | "conflict" | "error500";

export class SyntheticReceiver {
  /** event_id → hash of what was received (for idempotency and id-reuse detection). */
  seen = new Map<string, string>();
  /** Events actually processed (each event id at most once). */
  applied: Record<string, unknown>[] = [];
  requests = 0;
  behaviour: ReceiverBehaviour = "ack";
  nonces = new Set<string>();
  constructor(public app: "ash_hq" | "specular_hq", private issuedToken: string) {}

  /** Handle one POST /bridge/v1/events exactly like a counterpart would. */
  handle(headers: Record<string, string>, body: string): TransportResponse {
    this.requests++;
    const h = (k: string) => headers[k] ?? headers[k.toLowerCase()] ?? "";
    if (h("authorization") !== `Bearer ${this.issuedToken}`) return this.res(401, { error: "bad token" });
    const ts = h("x-bridge-timestamp"), nonce = h("x-bridge-nonce");
    if (!sameHash(sign(hashToken(this.issuedToken), ts, nonce, body), h("x-bridge-signature"))) return this.res(401, { error: "bad signature" });
    if (Math.abs(Date.now() - Number(ts) * 1000) > 5 * 60_000) return this.res(401, { error: "stale" });
    if (this.nonces.has(nonce)) return this.res(409, { error: "replay" });
    this.nonces.add(nonce);
    const ev = JSON.parse(body) as { event_id: string; lineage: string[] };
    const hash = sha256(body);
    if (this.behaviour === "bare200") return this.res(200, {});
    if (this.behaviour === "bare409") return this.res(409, { error: "conflict" });
    if (this.behaviour === "error500") return this.res(500, { error: "down" });
    if (this.behaviour === "wrong-hash") return this.res(200, { eventId: ev.event_id, payloadHash: "0".repeat(64), outcome: "accepted" });
    if (this.behaviour === "wrong-id") return this.res(200, { eventId: "someone-else", payloadHash: hash, outcome: "accepted" });
    if (this.behaviour === "reject") return this.res(200, { eventId: ev.event_id, payloadHash: hash, outcome: "rejected", reason: "synthetic rejection" });
    if (this.behaviour === "conflict") return this.res(409, { eventId: ev.event_id, payloadHash: hash, outcome: "conflict", reason: "synthetic conflict" });
    const prior = this.seen.get(ev.event_id);
    if (prior && prior !== hash) return this.res(409, { eventId: ev.event_id, payloadHash: hash, outcome: "rejected", reason: "event_id reused with different content" });
    if (prior) return this.res(200, { eventId: ev.event_id, payloadHash: hash, outcome: "already_applied" });
    if (ev.lineage?.includes(this.app)) return this.res(200, { eventId: ev.event_id, payloadHash: hash, outcome: "rejected", reason: "loop" });
    this.seen.set(ev.event_id, hash);
    this.applied.push(JSON.parse(body));
    return this.res(200, { eventId: ev.event_id, payloadHash: hash, outcome: "accepted" });
  }
  private res(status: number, body: unknown): TransportResponse {
    return { status, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  }
  /** An in-process transport (no network at all). */
  transport(): Transport {
    return async (_t: PinnedTarget, req: TransportRequest) => this.handle(req.headers, req.body ?? "");
  }
}

export interface FeedItemLike { id: string; version: string; data: unknown }
export interface FeedPageLike { items: FeedItemLike[]; tombstones: { id: string }[]; next_cursor: string | null; end_of_feed: boolean; checkpoint: string | null }

/**
 * The pulling side: mirrors one feed with snapshot → checkpoint → changes, processing every
 * (id, version) at most once, persisting only the acknowledged checkpoint (never a page cursor).
 */
export class SyntheticMirror {
  items = new Map<string, FeedItemLike>();
  /** Every change actually processed, in order: "upsert id@version" or "delete id". */
  processed: string[] = [];
  checkpoint: string | null = null;
  snapshotComplete = false;
  constructor(private fetchPage: (q: Record<string, string>) => Promise<FeedPageLike>, private ack: (checkpoint: string) => Promise<void>) {}

  private apply(p: FeedPageLike, snapshot: boolean, seen: Set<string>) {
    for (const i of p.items) {
      seen.add(i.id);
      const cur = this.items.get(i.id);
      if (cur && cur.version === i.version) continue; // idempotent: nothing new
      this.items.set(i.id, i);
      this.processed.push(`upsert ${i.id}@${i.version}`);
    }
    if (!snapshot)
      for (const t of p.tombstones) {
        if (!this.items.has(t.id)) continue;
        this.items.delete(t.id);
        this.processed.push(`delete ${t.id}`);
      }
  }

  /** One sync round. `interruptAfterPages` simulates a dropped connection (throws after that many pages). */
  async sync(opts: { limit?: number; interruptAfterPages?: number } = {}) {
    const mode = this.snapshotComplete && this.checkpoint ? "changes" : "snapshot";
    const seen = new Set<string>();
    let cursor: string | null = null;
    let pages = 0;
    for (;;) {
      const q: Record<string, string> = { mode, limit: String(opts.limit ?? 50) };
      if (cursor) q.cursor = cursor;
      else if (mode === "changes") q.since = this.checkpoint!;
      const p = await this.fetchPage(q);
      this.apply(p, mode === "snapshot", seen);
      pages++;
      if (p.end_of_feed) {
        if (mode === "snapshot") {
          // A complete snapshot is authoritative: anything not in it is gone.
          for (const id of [...this.items.keys()]) if (!seen.has(id)) (this.items.delete(id), this.processed.push(`delete ${id}`));
          this.snapshotComplete = true;
        }
        await this.ack(p.checkpoint!);
        this.checkpoint = p.checkpoint;
        return { mode, pages };
      }
      cursor = p.next_cursor;
      if (opts.interruptAfterPages && pages >= opts.interruptAfterPages) throw new Error("synthetic interruption");
    }
  }
}
