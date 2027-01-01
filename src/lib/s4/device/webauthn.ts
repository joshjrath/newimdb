import crypto from "node:crypto";
import { decodeCbor, type CborValue } from "./cbor";

/**
 * WebAuthn (passkey) verification with node:crypto only. Supports ES256 (-7) and RS256 (-257),
 * attestation "none" (we never rely on attestation statements: the owner is already signed in
 * with the password when a passkey is registered).
 *
 * Checks, per the WebAuthn Level 2 "Registering a New Credential" / "Verifying an Authentication
 * Assertion" procedures: clientDataJSON type, challenge (exact, single-use, enforced by the caller),
 * origin, rpIdHash, User Present, User Verified, attested credential data, signature, signCount.
 */

export const b64u = {
  enc: (b: Uint8Array | Buffer) => Buffer.from(b).toString("base64url"),
  dec: (s: string) => {
    if (typeof s !== "string" || !/^[A-Za-z0-9_-]*$/.test(s) || s.length > 200_000) throw new WebAuthnError("Malformed base64url value.");
    return new Uint8Array(Buffer.from(s, "base64url"));
  },
};

export class WebAuthnError extends Error {}

export interface RpInfo { rpId: string; origin: string }

export type StoredKey = { kty: "EC"; crv: "P-256"; x: string; y: string; alg: "ES256" } | { kty: "RSA"; n: string; e: string; alg: "RS256" };

interface ClientData { type: string; challenge: string; origin: string; crossOrigin?: boolean }

function parseClientData(json: Uint8Array): ClientData {
  let cd: unknown;
  try {
    cd = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(json));
  } catch {
    throw new WebAuthnError("clientDataJSON isn't valid JSON.");
  }
  const c = cd as Partial<ClientData>;
  if (!c || typeof c.type !== "string" || typeof c.challenge !== "string" || typeof c.origin !== "string") throw new WebAuthnError("clientDataJSON is missing fields.");
  return c as ClientData;
}

function checkClientData(cd: ClientData, type: string, challenge: string, rp: RpInfo) {
  if (cd.type !== type) throw new WebAuthnError(`Unexpected ceremony type (${cd.type}).`);
  const a = Buffer.from(cd.challenge);
  const b = Buffer.from(challenge);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new WebAuthnError("Challenge doesn't match.");
  if (cd.origin !== rp.origin) throw new WebAuthnError("Origin doesn't match this site.");
  if (cd.crossOrigin === true) throw new WebAuthnError("Cross-origin ceremonies are not allowed.");
}

export interface AuthData {
  rpIdHash: Buffer;
  up: boolean;
  uv: boolean;
  at: boolean;
  signCount: number;
  credentialId?: Uint8Array;
  publicKey?: StoredKey;
}

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_AT = 0x40;
const FLAG_ED = 0x80;

export function parseAuthData(ad: Uint8Array): AuthData {
  if (ad.length < 37) throw new WebAuthnError("authenticatorData is too short.");
  const flags = ad[32];
  const signCount = ((ad[33] << 24) >>> 0) + (ad[34] << 16) + (ad[35] << 8) + ad[36];
  const out: AuthData = { rpIdHash: Buffer.from(ad.subarray(0, 32)), up: !!(flags & FLAG_UP), uv: !!(flags & FLAG_UV), at: !!(flags & FLAG_AT), signCount };
  let p = 37;
  if (out.at) {
    if (ad.length < p + 18) throw new WebAuthnError("Attested credential data is truncated.");
    p += 16; // AAGUID
    const len = (ad[p] << 8) | ad[p + 1];
    p += 2;
    if (len < 16 || len > 1023 || ad.length < p + len) throw new WebAuthnError("Credential id length is invalid.");
    out.credentialId = ad.slice(p, p + len);
    p += len;
    const { value, end } = decodeCbor(ad, p);
    out.publicKey = coseToKey(value);
    p = end;
  }
  if (flags & FLAG_ED) {
    const { end } = decodeCbor(ad, p); // extensions: parsed (to validate) and ignored
    p = end;
  }
  if (p !== ad.length) throw new WebAuthnError("authenticatorData has trailing bytes.");
  return out;
}

/** COSE_Key → a JWK-like stored key. Only ES256 (P-256) and RS256 are accepted. */
export function coseToKey(v: CborValue): StoredKey {
  if (!(v instanceof Map)) throw new WebAuthnError("Public key isn't a COSE map.");
  const kty = v.get(1);
  const alg = v.get(3);
  const bytes = (k: number) => {
    const b = v.get(k);
    if (!(b instanceof Uint8Array)) throw new WebAuthnError("COSE key field missing.");
    return b;
  };
  if (kty === 2 && alg === -7) {
    if (v.get(-1) !== 1) throw new WebAuthnError("Only the P-256 curve is supported.");
    const x = bytes(-2), y = bytes(-3);
    if (x.length !== 32 || y.length !== 32) throw new WebAuthnError("EC key coordinates have the wrong length.");
    const key: StoredKey = { kty: "EC", crv: "P-256", x: b64u.enc(x), y: b64u.enc(y), alg: "ES256" };
    toKeyObject(key); // validates the point is on the curve
    return key;
  }
  if (kty === 3 && alg === -257) {
    const n = bytes(-1), e = bytes(-2);
    if (n.length < 256) throw new WebAuthnError("RSA keys must be at least 2048 bits.");
    const key: StoredKey = { kty: "RSA", n: b64u.enc(n), e: b64u.enc(e), alg: "RS256" };
    toKeyObject(key);
    return key;
  }
  throw new WebAuthnError("Unsupported key type (only ES256 and RS256 passkeys are accepted).");
}

export function toKeyObject(k: StoredKey): crypto.KeyObject {
  try {
    if (k.kty === "EC") return crypto.createPublicKey({ key: { kty: "EC", crv: "P-256", x: k.x, y: k.y }, format: "jwk" });
    return crypto.createPublicKey({ key: { kty: "RSA", n: k.n, e: k.e }, format: "jwk" });
  } catch {
    throw new WebAuthnError("Public key is invalid.");
  }
}

const rpHash = (rpId: string) => crypto.createHash("sha256").update(rpId).digest();

function checkAuthData(a: AuthData, rp: RpInfo) {
  if (!crypto.timingSafeEqual(a.rpIdHash, rpHash(rp.rpId))) throw new WebAuthnError("Relying party id doesn't match.");
  if (!a.up) throw new WebAuthnError("User presence wasn't confirmed.");
  if (!a.uv) throw new WebAuthnError("User verification (device unlock) wasn't performed.");
}

export interface RegistrationInput { clientDataJSON: string; attestationObject: string }
export function verifyRegistration(input: RegistrationInput, expectedChallenge: string, rp: RpInfo): { credentialId: string; publicKey: StoredKey; signCount: number } {
  const cdRaw = b64u.dec(input.clientDataJSON);
  checkClientData(parseClientData(cdRaw), "webauthn.create", expectedChallenge, rp);
  const { value } = decodeCbor(b64u.dec(input.attestationObject));
  if (!(value instanceof Map)) throw new WebAuthnError("attestationObject isn't a map.");
  const authData = value.get("authData");
  if (!(authData instanceof Uint8Array)) throw new WebAuthnError("attestationObject has no authData.");
  const fmt = value.get("fmt");
  if (typeof fmt !== "string") throw new WebAuthnError("attestationObject has no format.");
  const a = parseAuthData(authData);
  checkAuthData(a, rp);
  if (!a.at || !a.credentialId || !a.publicKey) throw new WebAuthnError("No credential was created.");
  return { credentialId: b64u.enc(a.credentialId), publicKey: a.publicKey, signCount: a.signCount };
}

export interface AssertionInput { clientDataJSON: string; authenticatorData: string; signature: string }
export function verifyAssertion(input: AssertionInput, expectedChallenge: string, rp: RpInfo, stored: { publicKey: StoredKey; counter: number }): { signCount: number } {
  const cdRaw = b64u.dec(input.clientDataJSON);
  checkClientData(parseClientData(cdRaw), "webauthn.get", expectedChallenge, rp);
  const adRaw = b64u.dec(input.authenticatorData);
  const a = parseAuthData(adRaw);
  checkAuthData(a, rp);
  const signed = Buffer.concat([Buffer.from(adRaw), crypto.createHash("sha256").update(cdRaw).digest()]);
  const sig = b64u.dec(input.signature);
  const ok = crypto.verify("sha256", signed, toKeyObject(stored.publicKey), Buffer.from(sig));
  if (!ok) throw new WebAuthnError("Signature is not valid.");
  // A counter that doesn't increase (when either side is non-zero) may mean a cloned authenticator.
  if ((a.signCount !== 0 || stored.counter !== 0) && a.signCount <= stored.counter) throw new WebAuthnError("Signature counter went backwards; this passkey may have been copied.");
  return { signCount: a.signCount };
}

/** The relying party for a request: env override, else the request's own host (HTTPS, or localhost). */
export function rpFor(req: Request): RpInfo {
  const envId = process.env.WEBAUTHN_RP_ID?.trim();
  const envOrigin = process.env.WEBAUTHN_ORIGIN?.trim();
  if (envId && envOrigin) return { rpId: envId, origin: envOrigin };
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "";
  const proto = (req.headers.get("x-forwarded-proto") ?? new URL(req.url).protocol.replace(":", "")).split(",")[0].trim();
  const hostname = host.replace(/:\d+$/, "");
  if (!hostname) throw new WebAuthnError("Can't tell which site this is.");
  if (proto !== "https" && hostname !== "localhost") throw new WebAuthnError("Passkeys need HTTPS (or localhost for local testing).");
  return { rpId: hostname, origin: `${proto}://${host}` };
}
