type Env = Record<string, string | undefined>;
import crypto from "node:crypto";

/** 32 random bytes, URL-safe. Shown once; only its SHA-256 is stored. */
export const newToken = () => `eosb_${crypto.randomBytes(32).toString("base64url")}`;
export const hashToken = (t: string) => crypto.createHash("sha256").update(t, "utf8").digest("hex");
/** Constant-time comparison of two hex digests. */
export function sameHash(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

/** Webhook signature: HMAC-SHA256 keyed with SHA-256(token) over "<ts>.<nonce>.<body>". */
export function sign(tokenHash: string, ts: string, nonce: string, body: string): string {
  return "sha256=" + crypto.createHmac("sha256", tokenHash).update(`${ts}.${nonce}.${body}`).digest("hex");
}

/** Encryption at rest for tokens other apps issue to us (AES-256-GCM). Needs BRIDGE_SECRET_KEY. */
function key(env: Env): Buffer | null {
  const k = env.BRIDGE_SECRET_KEY;
  if (!k || k.length < 32) return null;
  return crypto.createHash("sha256").update(k).digest();
}
export const outboundConfigured = (env: Env = process.env) => key(env) != null;
export function encryptSecret(plain: string, env: Env = process.env): string {
  const k = key(env);
  if (!k) throw Object.assign(new Error("BRIDGE_SECRET_KEY (32+ characters) isn't set, so tokens from other apps can't be stored."), { status: 400 });
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", k, iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), ct.toString("base64url")].join(":");
}
export function decryptSecret(enc: string, env: Env = process.env): string {
  const k = key(env);
  if (!k) throw new Error("BRIDGE_SECRET_KEY isn't set.");
  const [v, iv, tag, ct] = enc.split(":");
  if (v !== "v1") throw new Error("Unknown secret format.");
  const d = crypto.createDecipheriv("aes-256-gcm", k, Buffer.from(iv, "base64url"));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
}
