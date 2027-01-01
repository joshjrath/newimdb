import crypto from "node:crypto";

/**
 * Per-event acknowledgement (owner audit §1.3). An HTTP 2xx, or a bare 409, is NOT proof of
 * delivery. The receiver must answer with a body naming the event and the hash of exactly what it
 * received, and an outcome:
 *
 *   { "eventId": "<event_id>", "payloadHash": "<hex sha256 of the event JSON>", "outcome": "accepted" | "rejected" | "conflict" | "already_applied", "reason"?: "…" }
 *
 * payloadHash = hex SHA-256 of JSON.stringify(event) — the envelope object with keys in the order
 * it was sent and no whitespace. For a single-event POST that is the raw request body.
 * Anything else (no body, other JSON, another event id, another hash) counts as NOT delivered and
 * is retried with backoff.
 */
export const ACK_OUTCOMES = ["accepted", "rejected", "conflict", "already_applied"] as const;
export type AckOutcome = (typeof ACK_OUTCOMES)[number];
export interface Ack { eventId: string; payloadHash: string; outcome: AckOutcome; reason?: string }

export const sha256 = (s: string) => crypto.createHash("sha256").update(s, "utf8").digest("hex");
export const eventHash = (event: unknown) => sha256(JSON.stringify(event));

export type AckCheck = { ok: true; ack: Ack } | { ok: false; error: string };

/** Validate a receiver's response against the event we sent. */
export function checkAck(status: number, body: string, eventId: string, payloadHash: string): AckCheck {
  if (!(status >= 200 && status < 300) && status !== 409) return { ok: false, error: `HTTP ${status}; no acknowledgement.` };
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { ok: false, error: `HTTP ${status} without a JSON acknowledgement; not counted as delivered.` };
  }
  // Accept a top-level ack, or { ack: {...} }, or { results: [{ ack }] } for a one-event batch.
  const o = parsed as Record<string, unknown> | null;
  const cand = (o && typeof o === "object" && "eventId" in o ? o : (o?.ack as Record<string, unknown> | undefined) ?? ((o?.results as { ack?: Record<string, unknown> }[] | undefined)?.[0]?.ack)) as Record<string, unknown> | undefined;
  if (!cand || typeof cand !== "object") return { ok: false, error: `HTTP ${status} without an acknowledgement body; not counted as delivered.` };
  if (cand.eventId !== eventId) return { ok: false, error: "Acknowledgement names a different event; not counted as delivered." };
  if (cand.payloadHash !== payloadHash) return { ok: false, error: "Acknowledgement hash doesn't match what was sent; not counted as delivered." };
  if (!ACK_OUTCOMES.includes(cand.outcome as AckOutcome)) return { ok: false, error: "Acknowledgement has no valid outcome; not counted as delivered." };
  const reason = typeof cand.reason === "string" ? cand.reason.slice(0, 200) : undefined;
  return { ok: true, ack: { eventId, payloadHash, outcome: cand.outcome as AckOutcome, ...(reason ? { reason } : {}) } };
}

/** bridge_event.status for each acknowledged outcome. */
export const STATUS_FOR: Record<AckOutcome, "acknowledged" | "rejected" | "conflict" | "already_applied"> = {
  accepted: "acknowledged",
  rejected: "rejected",
  conflict: "conflict",
  already_applied: "already_applied",
};
