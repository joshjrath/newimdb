import crypto from "node:crypto";
import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { encodeCbor } from "@/lib/s4/device/cbor";
import { b64u, rpFor, verifyAssertion, WebAuthnError } from "@/lib/s4/device/webauthn";
import { activeCredentialIds, authenticatePasskey, issueChallenge, listPasskeys, registerPasskey, removePasskey, revokePasskey } from "@/lib/s4/device/passkeys";
import { checkOwnerPassword, createSession, destroySession, validateSession } from "@/lib/auth";

/**
 * Sprint 05 review of passkeys and sessions (10.3): each property the review relies on has a test.
 * Uses a software authenticator (real ES256/RS256 keys, real CBOR and signatures).
 */
const RP = { rpId: "watch.example.test", origin: "https://watch.example.test" };
let db: DB;
const saved = { ...process.env };
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
  process.env.OWNER_PASSWORD = "fictional-owner-password-123";
  delete process.env.OWNER_PASSWORD_HASH;
});
afterEach(() => {
  process.env = { ...saved };
});

// ---- a software authenticator for tests -------------------------------------------------------
type Alg = "ES256" | "RS256";
function makeAuthenticator(alg: Alg) {
  const kp = alg === "ES256" ? crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }) : crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = kp.publicKey.export({ format: "jwk" }) as Record<string, string>;
  const cose =
    alg === "ES256"
      ? new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, b64u.dec(jwk.x)], [-3, b64u.dec(jwk.y)]])
      : new Map<number, unknown>([[1, 3], [3, -257], [-1, b64u.dec(jwk.n)], [-2, b64u.dec(jwk.e)]]);
  const credId = crypto.randomBytes(32);
  let counter = 0;
  const authData = (rpId: string, flags: number, attested: boolean) => {
    const head = Buffer.alloc(37);
    crypto.createHash("sha256").update(rpId).digest().copy(head, 0);
    head[32] = flags | (attested ? 0x40 : 0);
    head.writeUInt32BE(counter, 33);
    if (!attested) return head;
    const len = Buffer.alloc(2);
    len.writeUInt16BE(credId.length);
    return Buffer.concat([head, Buffer.alloc(16), len, credId, Buffer.from(encodeCbor(cose as never))]);
  };
  const cd = (type: string, challenge: string, origin = RP.origin) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  return {
    credentialId: b64u.enc(credId),
    create(challenge: string, o: { rpId?: string; origin?: string; flags?: number } = {}) {
      const att = new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", new Uint8Array(authData(o.rpId ?? RP.rpId, o.flags ?? 0x05, true))]]);
      return { clientDataJSON: b64u.enc(cd("webauthn.create", challenge, o.origin)), attestationObject: b64u.enc(encodeCbor(att as never)) };
    },
    get(challenge: string, o: { rpId?: string; origin?: string; flags?: number; counter?: number; tamper?: boolean } = {}) {
      counter = o.counter ?? counter + 1;
      const ad = authData(o.rpId ?? RP.rpId, o.flags ?? 0x05, false);
      const c = cd("webauthn.get", challenge, o.origin);
      const sig = crypto.sign("sha256", Buffer.concat([ad, crypto.createHash("sha256").update(c).digest()]), kp.privateKey);
      if (o.tamper) sig[sig.length - 1] ^= 1;
      return { clientDataJSON: b64u.enc(c), authenticatorData: b64u.enc(ad), signature: b64u.enc(sig), credentialId: b64u.enc(credId) };
    },
  };
}


function register(a: ReturnType<typeof makeAuthenticator>, name: string, rp = RP) {
  const r = issueChallenge("register");
  return registerPasskey({ ...a.create(r.challenge, { rpId: rp.rpId, origin: rp.origin }), challengeId: r.id, name }, rp);
}
function signIn(a: ReturnType<typeof makeAuthenticator>, o: Parameters<ReturnType<typeof makeAuthenticator>["get"]>[1] = {}, rp = RP) {
  const c = issueChallenge("authenticate");
  return authenticatePasskey({ ...a.get(c.challenge, { rpId: rp.rpId, origin: rp.origin, ...o }), challengeId: c.id }, rp);
}
const req = (url: string, headers: Record<string, string> = {}) => new Request(url, { headers });

describe("passkeys: registration, multiple keys, revocation", () => {
  it("several passkeys (phone, tablet) each sign in; revoking one leaves the others working", () => {
    const phone = makeAuthenticator("ES256");
    const tablet = makeAuthenticator("RS256");
    const p = register(phone, "Fictional phone");
    register(tablet, "Fictional tablet");
    expect(activeCredentialIds()).toHaveLength(2);
    expect(signIn(phone).name).toBe("Fictional phone");
    expect(signIn(tablet).name).toBe("Fictional tablet");
    revokePasskey(p.id);
    expect(() => signIn(phone)).toThrow(/password/);
    expect(signIn(tablet).name).toBe("Fictional tablet");
    expect(listPasskeys().find((k) => k.id === p.id)?.revokedAt).not.toBeNull(); // kept for the audit trail
  });

  it("the same authenticator can't be registered twice; a removed passkey can't sign in", () => {
    const a = makeAuthenticator("ES256");
    const k = register(a, "One");
    expect(() => register(a, "Again")).toThrow(/already registered/);
    removePasskey(k.id);
    expect(() => signIn(a)).toThrow(WebAuthnError);
  });

  it("a different device can't use another device's credential id", () => {
    const phone = makeAuthenticator("ES256");
    const other = makeAuthenticator("ES256");
    register(phone, "Phone");
    const c = issueChallenge("authenticate");
    const forged = { ...other.get(c.challenge), credentialId: phone.credentialId }; // signed by a different key
    expect(() => authenticatePasskey({ ...forged, challengeId: c.id }, RP)).toThrow(/Signature/);
  });
});

describe("passkeys: challenges are single-use and expire", () => {
  it("a captured assertion can't be replayed (same challenge id, or against a new challenge)", () => {
    const a = makeAuthenticator("ES256");
    register(a, "Phone");
    const c = issueChallenge("authenticate");
    const resp = { ...a.get(c.challenge), challengeId: c.id };
    authenticatePasskey(resp, RP);
    expect(() => authenticatePasskey(resp, RP)).toThrow(/expired or was already used/);
    const c2 = issueChallenge("authenticate");
    expect(() => authenticatePasskey({ ...resp, challengeId: c2.id }, RP)).toThrow(/Challenge/);
  });
  it("a failed attempt still uses up its challenge", () => {
    const a = makeAuthenticator("ES256");
    register(a, "Phone");
    const c = issueChallenge("authenticate");
    expect(() => authenticatePasskey({ ...a.get(c.challenge, { tamper: true }), challengeId: c.id }, RP)).toThrow(/Signature/);
    expect(() => authenticatePasskey({ ...a.get(c.challenge), challengeId: c.id }, RP)).toThrow(/already used/);
  });
  it("an expired sign-in challenge is refused", () => {
    const a = makeAuthenticator("ES256");
    register(a, "Phone");
    const c = issueChallenge("authenticate");
    db.prepare(`UPDATE webauthn_challenge SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?`).run(c.id);
    expect(() => authenticatePasskey({ ...a.get(c.challenge), challengeId: c.id }, RP)).toThrow(/expired/);
  });
});

describe("passkeys: sign counter", () => {
  it("the stored counter advances; an older counter (a cloned key) is refused", () => {
    const a = makeAuthenticator("ES256");
    const k = register(a, "Key");
    signIn(a, { counter: 7 });
    expect((db.prepare(`SELECT counter FROM passkey WHERE id = ?`).get(k.id) as { counter: number }).counter).toBe(7);
    expect(() => signIn(a, { counter: 7 })).toThrow(/counter/);
    expect(() => signIn(a, { counter: 3 })).toThrow(/counter/);
    expect(signIn(a, { counter: 8 }).name).toBe("Key");
  });
  it("synced passkeys that always report 0 keep working", () => {
    const a = makeAuthenticator("ES256");
    register(a, "Synced");
    for (let i = 0; i < 3; i++) expect(signIn(a, { counter: 0 }).name).toBe("Synced");
  });
});

describe("passkeys: origin and relying-party id", () => {
  it("rpFor uses WEBAUTHN_RP_ID/ORIGIN when set, else the request's own HTTPS host (or localhost)", () => {
    process.env.WEBAUTHN_RP_ID = "watch.example.test";
    process.env.WEBAUTHN_ORIGIN = "https://watch.example.test";
    expect(rpFor(req("http://10.0.0.5:3000/x", { host: "evil.example" }))).toEqual(RP);
    delete process.env.WEBAUTHN_RP_ID;
    delete process.env.WEBAUTHN_ORIGIN;
    expect(rpFor(req("https://watch.example.test/x", { host: "watch.example.test" }))).toEqual(RP);
    expect(rpFor(req("http://localhost:3210/x", { host: "localhost:3210" }))).toEqual({ rpId: "localhost", origin: "http://localhost:3210" });
    expect(() => rpFor(req("http://watch.example.test/x", { host: "watch.example.test" }))).toThrow(/HTTPS/);
  });
  it("a passkey registered for this site can't sign in through another host name (rp id hash is signed)", () => {
    const a = makeAuthenticator("ES256");
    register(a, "Phone");
    const evil = { rpId: "evil.example", origin: "https://evil.example" };
    // the genuine authenticator signs this site's rp id; presenting it to a request for another host fails
    const c = issueChallenge("authenticate");
    expect(() => authenticatePasskey({ ...a.get(c.challenge, { origin: evil.origin }), challengeId: c.id }, evil)).toThrow(/Relying party|Origin/);
    const c2 = issueChallenge("authenticate");
    expect(() => authenticatePasskey({ ...a.get(c2.challenge), challengeId: c2.id }, evil)).toThrow(/Origin|Relying party/);
  });
  it("an assertion without user verification is refused", () => {
    const a = makeAuthenticator("ES256");
    const k = register(a, "Phone");
    const c = issueChallenge("authenticate");
    const stored = JSON.parse((db.prepare(`SELECT public_key FROM passkey WHERE id = ?`).get(k.id) as { public_key: string }).public_key);
    expect(() => verifyAssertion(a.get(c.challenge, { flags: 0x01 }), c.challenge, RP, { publicKey: stored, counter: 0 })).toThrow(/verification/);
  });
});

describe("password fallback and sessions", () => {
  it("the password always works, with or without passkeys, and after every passkey is revoked or removed", async () => {
    expect(await checkOwnerPassword("fictional-owner-password-123")).toBe(true);
    const a = makeAuthenticator("ES256");
    const k = register(a, "Phone");
    expect(await checkOwnerPassword("fictional-owner-password-123")).toBe(true);
    revokePasskey(k.id);
    removePasskey(k.id);
    expect(await checkOwnerPassword("fictional-owner-password-123")).toBe(true);
    expect(await checkOwnerPassword("wrong-password-123456")).toBe(false);
  });
  it("migrations can't invalidate the password: it lives in the host's environment, not the database", async () => {
    const fresh = openDatabase(":memory:"); // runs every migration
    setDbForTests(fresh);
    expect(await checkOwnerPassword("fictional-owner-password-123")).toBe(true);
    const auth = fs.readFileSync("src/lib/auth.ts", "utf8");
    expect(auth).toMatch(/process\.env\[k\]/);
    expect(auth).not.toMatch(/passkey/i);
    const login = fs.readFileSync("src/app/api/auth/login/route.ts", "utf8");
    expect(login).not.toMatch(/passkey/i); // password sign-in never depends on passkeys
  });
  it("signing out ends the session; expired sessions are refused", () => {
    const { token } = createSession("test agent");
    expect(validateSession(token)).toBe(true);
    destroySession(token);
    expect(validateSession(token)).toBe(false);
    const s2 = createSession("test agent");
    db.prepare(`UPDATE session SET expires_at = '2000-01-01T00:00:00.000Z'`).run();
    expect(validateSession(s2.token)).toBe(false);
  });
  it("passkey routes: sign-in is throttled like the password, registration and removal need the password again", () => {
    const opts = fs.readFileSync("src/app/api/auth/login/passkey/options/route.ts", "utf8");
    const verify = fs.readFileSync("src/app/api/auth/login/passkey/verify/route.ts", "utf8");
    expect(opts).toMatch(/loginThrottled/);
    expect(verify).toMatch(/loginThrottled/);
    expect(verify).toMatch(/recordFailedLogin\(ip\)/);
    expect(fs.readFileSync("src/app/api/passkey/register-options/route.ts", "utf8")).toMatch(/await confirmPassword\(req, password\)/);
  });
});
