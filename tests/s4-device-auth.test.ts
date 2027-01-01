import crypto from "node:crypto";
import fs from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { encodeCbor, decodeCbor } from "@/lib/s4/device/cbor";
import { verifyAssertion, verifyRegistration, WebAuthnError, b64u } from "@/lib/s4/device/webauthn";
import { authenticatePasskey, issueChallenge, listPasskeys, registerPasskey, revokePasskey, removePasskey, consumeChallenge } from "@/lib/s4/device/passkeys";
import { allowedEndpoint, decryptPayload, encryptPayload, saveSubscription, vapidHeader } from "@/lib/s4/device/push";

const RP = { rpId: "watch.example.test", origin: "https://watch.example.test" };
let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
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

describe("WebAuthn verification (node:crypto)", () => {
  for (const alg of ["ES256", "RS256"] as const) {
    it(`${alg}: registers and signs in; rejects a bad signature`, () => {
      const a = makeAuthenticator(alg);
      const reg = verifyRegistration(a.create("chal-1"), "chal-1", RP);
      expect(reg.credentialId).toBe(a.credentialId);
      expect(reg.publicKey.alg).toBe(alg);
      const ok = verifyAssertion(a.get("chal-2"), "chal-2", RP, { publicKey: reg.publicKey, counter: 0 });
      expect(ok.signCount).toBe(1);
      expect(() => verifyAssertion(a.get("chal-3", { tamper: true }), "chal-3", RP, { publicKey: reg.publicKey, counter: 1 })).toThrow(/Signature/);
    });
  }
  it("rejects the wrong challenge, origin, rp id, ceremony type, missing UV and a counter going backwards", () => {
    const a = makeAuthenticator("ES256");
    expect(() => verifyRegistration(a.create("x"), "y", RP)).toThrow(/Challenge/);
    expect(() => verifyRegistration(a.create("x", { origin: "https://evil.example" }), "x", RP)).toThrow(/Origin/);
    expect(() => verifyRegistration(a.create("x", { rpId: "evil.example" }), "x", RP)).toThrow(/Relying party/);
    expect(() => verifyRegistration(a.create("x", { flags: 0x01 }), "x", RP)).toThrow(/verification/);
    const reg = verifyRegistration(a.create("x"), "x", RP);
    const asGet = a.get("z");
    expect(() => verifyRegistration({ clientDataJSON: asGet.clientDataJSON, attestationObject: a.create("z").attestationObject }, "z", RP)).toThrow(/ceremony type/);
    expect(() => verifyAssertion(a.get("c", { counter: 3 }), "c", RP, { publicKey: reg.publicKey, counter: 5 })).toThrow(/counter/);
  });
  it("CBOR decoder rejects truncated and oversized input", () => {
    expect(() => decodeCbor(Uint8Array.from([0x5a, 0xff, 0xff, 0xff, 0xff]))).toThrow(/truncated/);
    expect(() => decodeCbor(Uint8Array.from([0x9f]))).toThrow();
    expect(decodeCbor(encodeCbor(new Map([[1, "a"]]) as never)).value).toEqual(new Map([[1, "a"]]));
  });
});

describe("passkeys: single-use challenges, revocation, removal", () => {
  it("a challenge can be used once; a replayed registration is refused", () => {
    const a = makeAuthenticator("ES256");
    const { id, challenge } = issueChallenge("register");
    const resp = a.create(challenge);
    registerPasskey({ ...resp, challengeId: id, name: "Fictional iPhone" }, RP);
    expect(() => registerPasskey({ ...resp, challengeId: id, name: "again" }, RP)).toThrow(WebAuthnError);
    expect(listPasskeys()).toHaveLength(1);
  });
  it("a challenge of one kind can't be used for the other, and expired ones fail", () => {
    const { id } = issueChallenge("register");
    expect(() => consumeChallenge(id, "authenticate")).toThrow();
    const e = issueChallenge("authenticate");
    db.prepare(`UPDATE webauthn_challenge SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?`).run(e.id);
    expect(() => consumeChallenge(e.id, "authenticate")).toThrow(/expired/);
  });
  it("sign in works, then revoking stops it immediately (password sign-in is unaffected)", () => {
    const a = makeAuthenticator("RS256");
    const r = issueChallenge("register");
    const pk = registerPasskey({ ...a.create(r.challenge), challengeId: r.id, name: "Fictional iPad" }, RP);
    const c1 = issueChallenge("authenticate");
    expect(authenticatePasskey({ ...a.get(c1.challenge), challengeId: c1.id }, RP).lastUsedAt).not.toBeNull();
    revokePasskey(pk.id);
    const c2 = issueChallenge("authenticate");
    expect(() => authenticatePasskey({ ...a.get(c2.challenge), challengeId: c2.id }, RP)).toThrow(/password/);
    removePasskey(pk.id);
    expect(listPasskeys()).toEqual([]);
  });
  it("registration and removal routes require the password again (static check of the handlers)", () => {
    const opts = fs.readFileSync("src/app/api/passkey/register-options/route.ts", "utf8");
    const manage = fs.readFileSync("src/app/api/passkey/manage/route.ts", "utf8");
    expect(opts).toMatch(/ownerApi/);
    expect(opts).toMatch(/confirmPassword\(req, password\)/);
    expect(manage).toMatch(/z\.enum\(\["revoke", "remove"\]\), id: [^\n]*password: z\.string/);
    expect(manage).toMatch(/await confirmPassword\(req, body\.password\);\s*\n\s*if \(body\.op === "revoke"\)/);
    expect(fs.readFileSync("src/app/api/passkey/register/route.ts", "utf8")).toMatch(/ownerApi/);
  });
});

describe("web push", () => {
  it("encrypts per RFC 8291 (round trip with the subscriber's keys)", () => {
    const ua = crypto.createECDH("prime256v1");
    ua.generateKeys();
    const auth = crypto.randomBytes(16);
    const msg = encryptPayload(Buffer.from('{"title":"Hi"}'), ua.getPublicKey(), auth);
    expect(decryptPayload(msg, ua, auth).toString()).toBe('{"title":"Hi"}');
  });
  it("VAPID JWT verifies with the public key and targets the push service origin", () => {
    const ecdh = crypto.createECDH("prime256v1");
    ecdh.generateKeys();
    const cfg = { publicKey: ecdh.getPublicKey().toString("base64url"), privateKey: ecdh.getPrivateKey().toString("base64url"), subject: "mailto:owner@example.test" };
    const h = vapidHeader("https://web.push.apple.com/abc", cfg, 1_800_000_000_000);
    const [, t] = h.match(/^vapid t=([^,]+), k=/)!;
    const [hd, pl, sig] = t.split(".");
    expect(JSON.parse(Buffer.from(pl, "base64url").toString()).aud).toBe("https://web.push.apple.com");
    const pub = ecdh.getPublicKey();
    const key = crypto.createPublicKey({ key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") }, format: "jwk" });
    expect(crypto.verify("sha256", Buffer.from(`${hd}.${pl}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url"))).toBe(true);
  });
  it("only sends to real push services over HTTPS (no arbitrary hosts)", () => {
    expect(allowedEndpoint("https://web.push.apple.com/QX")).toBe(true);
    expect(allowedEndpoint("https://fcm.googleapis.com/fcm/send/x")).toBe(true);
    expect(allowedEndpoint("http://web.push.apple.com/x")).toBe(false);
    expect(allowedEndpoint("https://169.254.169.254/latest")).toBe(false);
    expect(allowedEndpoint("https://web.push.apple.com.evil.example/x")).toBe(false);
    expect(allowedEndpoint("https://web.push.apple.com:8443/x")).toBe(false);
  });
  it("without VAPID configuration no subscription is stored", () => {
    delete process.env.VAPID_PUBLIC_KEY;
    expect(() => saveSubscription({ endpoint: "https://web.push.apple.com/x", keys: { p256dh: "a", auth: "b" } })).toThrow(/configured/);
  });
});

describe("service worker caching rules (static analysis of public/sw.js)", () => {
  const sw = fs.readFileSync("public/sw.js", "utf8");
  it("never caches API responses and passes them straight to the network", () => {
    expect(sw).toMatch(/url\.pathname\.startsWith\("\/api\/"\)/);
    expect(sw).toMatch(/neverCache\(url\)\) return;/);
  });
  it("navigations are network-only; the only HTML it stores is the offline shell", () => {
    const putCalls = [...sw.matchAll(/\.put\(([^,]+),/g)].map((m) => m[1].trim());
    expect(putCalls.sort()).toEqual(["OFFLINE_URL", "a", "req"].sort());
    expect(sw).toMatch(/if \(req\.mode === "navigate"\)[\s\S]*return await fetch\(req\);/);
    // the generic put(req) is only reachable inside the static-asset branch
    const staticBranch = sw.slice(sw.indexOf("if (isStaticAsset(url))"), sw.indexOf('if (req.mode === "navigate")'));
    expect(staticBranch).toMatch(/c\.put\(req, copy\)/);
  });
  it("skips non-GET, cross-origin, redirected and non-OK responses", () => {
    expect(sw).toMatch(/req\.method !== "GET"\) return/);
    expect(sw).toMatch(/url\.origin !== self\.location\.origin/);
    expect(sw).toMatch(/res\.ok && res\.type === "basic" && !res\.redirected/);
  });
});
