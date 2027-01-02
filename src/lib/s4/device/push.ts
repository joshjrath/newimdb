import crypto from "node:crypto";
import { getDb, nowIso, type DB } from "../../db.ts";

/**
 * Web Push (RFC 8030) with message encryption (RFC 8291, aes128gcm / RFC 8188) and VAPID
 * (RFC 8292), using node:crypto only.
 *
 * On iPhone/iPad, Web Push works only for a web app added to the Home Screen, on iOS/iPadOS 16.4
 * or later, after the user taps a button that asks for permission (WebKit blog, "Web Push for Web
 * Apps on iOS and iPadOS", 2023). Nothing is sent unless VAPID keys are configured in the host's
 * environment: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY (base64url, raw P-256) and VAPID_SUBJECT
 * (mailto: or https: contact for the push service). Without them the feature reports
 * "unconfigured" and no subscription can be created.
 */

export interface VapidConfig { publicKey: string; privateKey: string; subject: string }

export function vapidConfig(): VapidConfig | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim();
  if (!publicKey || !privateKey || !subject) return null;
  if (!/^(mailto:|https:\/\/)/.test(subject)) return null;
  try {
    if (Buffer.from(publicKey, "base64url").length !== 65 || Buffer.from(privateKey, "base64url").length !== 32) return null;
  } catch {
    return null;
  }
  return { publicKey, privateKey, subject };
}

export function pushStatus() {
  const cfg = vapidConfig();
  return { configured: !!cfg, publicKey: cfg?.publicKey ?? null };
}

/** Push services browsers actually use. Anything else is refused (no requests to arbitrary hosts). */
const PUSH_HOSTS = [/(^|\.)push\.apple\.com$/, /^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/];
export function allowedEndpoint(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    return u.protocol === "https:" && !u.port && PUSH_HOSTS.some((r) => r.test(u.hostname)) && endpoint.length <= 1000;
  } catch {
    return false;
  }
}

export interface SubscriptionInput { endpoint: string; keys: { p256dh: string; auth: string }; label?: string }

export function saveSubscription(s: SubscriptionInput, db: DB = getDb()) {
  if (!vapidConfig()) throw Object.assign(new Error("Push isn't configured on this server."), { status: 409 });
  if (!allowedEndpoint(s.endpoint)) throw Object.assign(new Error("That push service isn't one this app sends to."), { status: 400 });
  const p = Buffer.from(s.keys.p256dh, "base64url"), a = Buffer.from(s.keys.auth, "base64url");
  if (p.length !== 65 || p[0] !== 4 || a.length !== 16) throw Object.assign(new Error("Subscription keys are malformed."), { status: 400 });
  db.prepare(
    `INSERT INTO push_subscription (endpoint, keys, label, created_at) VALUES (?,?,?,?)
     ON CONFLICT(endpoint) DO UPDATE SET keys = excluded.keys, label = excluded.label, revoked_at = NULL`,
  ).run(s.endpoint, JSON.stringify({ p256dh: s.keys.p256dh, auth: s.keys.auth }), (s.label ?? "").slice(0, 60), nowIso());
}

export function listSubscriptions(db: DB = getDb()) {
  return (db.prepare(`SELECT id, endpoint, label, created_at, revoked_at FROM push_subscription ORDER BY created_at DESC`).all() as { id: number; endpoint: string; label: string; created_at: string; revoked_at: string | null }[]).map((r) => ({
    id: r.id, service: new URL(r.endpoint).hostname, label: r.label, createdAt: r.created_at, revokedAt: r.revoked_at,
  }));
}

export function revokeSubscription(where: { id?: number; endpoint?: string }, db: DB = getDb()) {
  if (where.id) return db.prepare(`UPDATE push_subscription SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`).run(nowIso(), where.id).changes;
  if (where.endpoint) return db.prepare(`UPDATE push_subscription SET revoked_at = ? WHERE endpoint = ? AND revoked_at IS NULL`).run(nowIso(), where.endpoint).changes;
  return 0;
}

// ---- encryption (RFC 8291) ------------------------------------------------------------------

export function encryptPayload(plaintext: Buffer, uaPublic: Buffer, authSecret: Buffer, opts: { salt?: Buffer; asKeys?: crypto.ECDH } = {}): Buffer {
  const ecdh = opts.asKeys ?? crypto.createECDH("prime256v1");
  if (!opts.asKeys) ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync("sha256", shared, authSecret, keyInfo, 32));
  const salt = opts.salt ?? crypto.randomBytes(16);
  const cek = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

/** Inverse of encryptPayload for one record (used by tests to prove the format). */
export function decryptPayload(msg: Buffer, uaKeys: crypto.ECDH, authSecret: Buffer): Buffer {
  const salt = msg.subarray(0, 16);
  const idLen = msg[20];
  const asPublic = msg.subarray(21, 21 + idLen);
  const ct = msg.subarray(21 + idLen);
  const shared = uaKeys.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaKeys.getPublicKey(), asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync("sha256", shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const d = crypto.createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  const end = pt.lastIndexOf(2);
  return pt.subarray(0, end);
}

export function vapidHeader(endpoint: string, cfg: VapidConfig, now = Date.now()): string {
  const pub = Buffer.from(cfg.publicKey, "base64url");
  const jwk = { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33, 65).toString("base64url"), d: cfg.privateKey };
  const key = crypto.createPrivateKey({ key: jwk, format: "jwk" });
  const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${enc({ typ: "JWT", alg: "ES256" })}.${enc({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: cfg.subject })}`;
  const sig = crypto.sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" }).toString("base64url");
  return `vapid t=${unsigned}.${sig}, k=${cfg.publicKey}`;
}

/** Minimal payload: a title, a short line and a same-origin path. No private record details. */
export interface PushMessage { title: string; body?: string; href?: string; tag?: string }

export async function sendToAll(msg: PushMessage, db: DB = getDb(), fetchImpl: typeof fetch = fetch): Promise<{ sent: number; failed: number; removed: number; configured: boolean }> {
  const cfg = vapidConfig();
  if (!cfg) return { sent: 0, failed: 0, removed: 0, configured: false };
  const href = msg.href && msg.href.startsWith("/") && !msg.href.startsWith("//") ? msg.href : "/";
  const payload = Buffer.from(JSON.stringify({ title: msg.title.slice(0, 80), body: (msg.body ?? "").slice(0, 200), href, tag: msg.tag?.slice(0, 40) }));
  const subs = db.prepare(`SELECT id, endpoint, keys FROM push_subscription WHERE revoked_at IS NULL`).all() as { id: number; endpoint: string; keys: string }[];
  let sent = 0, failed = 0, removed = 0;
  for (const s of subs) {
    if (!allowedEndpoint(s.endpoint)) { failed++; continue; }
    const k = JSON.parse(s.keys) as { p256dh: string; auth: string };
    try {
      const res = await fetchImpl(s.endpoint, {
        method: "POST",
        redirect: "error",
        headers: { Authorization: vapidHeader(s.endpoint, cfg), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "86400", Urgency: "normal" },
        body: new Uint8Array(encryptPayload(payload, Buffer.from(k.p256dh, "base64url"), Buffer.from(k.auth, "base64url"))),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 404 || res.status === 410) {
        revokeSubscription({ id: s.id }, db); // the browser unsubscribed; stop sending
        removed++;
      } else if (res.ok) sent++;
      else failed++;
    } catch {
      failed++;
    }
  }
  return { sent, failed, removed, configured: true };
}
