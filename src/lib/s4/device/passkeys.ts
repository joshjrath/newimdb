import crypto from "node:crypto";
import { getDb, nowIso, type DB } from "../../db";
import { b64u, verifyAssertion, verifyRegistration, WebAuthnError, type AssertionInput, type RegistrationInput, type RpInfo, type StoredKey } from "./webauthn";

/**
 * Passkeys for the single owner. The password sign-in ALWAYS remains: passkeys are an extra way
 * in, never a replacement, so removing or losing every passkey can't lock you out.
 */

const CHALLENGE_TTL_MS = 5 * 60_000;
const MAX_PASSKEYS = 20;

export interface PasskeyInfo { id: number; name: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null; transports: string[] }

export function issueChallenge(kind: "register" | "authenticate", db: DB = getDb()): { id: string; challenge: string } {
  const now = Date.now();
  db.prepare(`DELETE FROM webauthn_challenge WHERE expires_at < ?`).run(new Date(now).toISOString());
  // Bound the table even under a flood of option requests.
  db.prepare(`DELETE FROM webauthn_challenge WHERE id NOT IN (SELECT id FROM webauthn_challenge ORDER BY created_at DESC LIMIT 50)`).run();
  const id = b64u.enc(crypto.randomBytes(16));
  const challenge = b64u.enc(crypto.randomBytes(32));
  db.prepare(`INSERT INTO webauthn_challenge (id, challenge, kind, created_at, expires_at) VALUES (?,?,?,?,?)`).run(id, challenge, kind, new Date(now).toISOString(), new Date(now + CHALLENGE_TTL_MS).toISOString());
  return { id, challenge };
}

/** Single use: the challenge is deleted whether or not the ceremony then succeeds. */
export function consumeChallenge(id: string, kind: "register" | "authenticate", db: DB = getDb()): string {
  const row = db.prepare(`DELETE FROM webauthn_challenge WHERE id = ? AND kind = ? RETURNING challenge, expires_at`).get(id, kind) as { challenge: string; expires_at: string } | undefined;
  if (!row) throw new WebAuthnError("This sign-in request has expired or was already used. Try again.");
  if (row.expires_at < nowIso()) throw new WebAuthnError("This request expired. Try again.");
  return row.challenge;
}

/** Stable, random user handle (not personal data). */
export function userHandle(db: DB = getDb()): string {
  const row = db.prepare(`SELECT value FROM app_setting WHERE key = 'passkey.user_handle'`).get() as { value: string } | undefined;
  if (row) return row.value;
  const v = b64u.enc(crypto.randomBytes(16));
  db.prepare(`INSERT OR IGNORE INTO app_setting (key, value, updated_at) VALUES ('passkey.user_handle', ?, ?)`).run(v, nowIso());
  return (db.prepare(`SELECT value FROM app_setting WHERE key = 'passkey.user_handle'`).get() as { value: string }).value;
}

const rowToInfo = (r: { id: number; name: string; created_at: string; last_used_at: string | null; revoked_at: string | null; transports: string }): PasskeyInfo => ({
  id: r.id, name: r.name, createdAt: r.created_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at, transports: safeArr(r.transports),
});
const safeArr = (s: string) => {
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
};

export function listPasskeys(db: DB = getDb()): PasskeyInfo[] {
  return (db.prepare(`SELECT id, name, created_at, last_used_at, revoked_at, transports FROM passkey ORDER BY created_at DESC`).all() as Parameters<typeof rowToInfo>[0][]).map(rowToInfo);
}

export function activeCredentialIds(db: DB = getDb()): { id: string; transports: string[] }[] {
  return (db.prepare(`SELECT credential_id, transports FROM passkey WHERE revoked_at IS NULL`).all() as { credential_id: string; transports: string }[]).map((r) => ({ id: r.credential_id, transports: safeArr(r.transports) }));
}

const TRANSPORTS = new Set(["usb", "nfc", "ble", "internal", "hybrid", "smart-card"]);

export function registerPasskey(input: RegistrationInput & { challengeId: string; name: string; transports?: string[] }, rp: RpInfo, db: DB = getDb()): PasskeyInfo {
  const challenge = consumeChallenge(input.challengeId, "register", db);
  const v = verifyRegistration(input, challenge, rp);
  if (db.prepare(`SELECT 1 FROM passkey WHERE credential_id = ?`).get(v.credentialId)) throw new WebAuthnError("This passkey is already registered.");
  const count = (db.prepare(`SELECT COUNT(*) n FROM passkey WHERE revoked_at IS NULL`).get() as { n: number }).n;
  if (count >= MAX_PASSKEYS) throw new WebAuthnError(`You already have ${MAX_PASSKEYS} passkeys. Remove one first.`);
  const name = input.name.trim().slice(0, 60) || "Passkey";
  const transports = (input.transports ?? []).filter((t) => TRANSPORTS.has(t)).slice(0, 6);
  const id = db
    .prepare(`INSERT INTO passkey (credential_id, public_key, counter, transports, name, created_at) VALUES (?,?,?,?,?,?)`)
    .run(v.credentialId, JSON.stringify(v.publicKey), v.signCount, JSON.stringify(transports), name, nowIso()).lastInsertRowid as number;
  audit("passkey.register", id, name, db);
  return listPasskeys(db).find((p) => p.id === id)!;
}

/** Verify a passkey sign-in. Returns the passkey used; the caller creates the session. */
export function authenticatePasskey(input: AssertionInput & { challengeId: string; credentialId: string }, rp: RpInfo, db: DB = getDb()): PasskeyInfo {
  const challenge = consumeChallenge(input.challengeId, "authenticate", db);
  const row = db.prepare(`SELECT id, public_key, counter, revoked_at FROM passkey WHERE credential_id = ?`).get(input.credentialId) as { id: number; public_key: string; counter: number; revoked_at: string | null } | undefined;
  if (!row || row.revoked_at) throw new WebAuthnError("This passkey isn't registered here (or was removed). Sign in with your password.");
  const { signCount } = verifyAssertion(input, challenge, rp, { publicKey: JSON.parse(row.public_key) as StoredKey, counter: row.counter });
  db.prepare(`UPDATE passkey SET counter = ?, last_used_at = ? WHERE id = ?`).run(signCount, nowIso(), row.id);
  return listPasskeys(db).find((p) => p.id === row.id)!;
}

export function renamePasskey(id: number, name: string, db: DB = getDb()) {
  const n = name.trim().slice(0, 60);
  if (!n) throw new WebAuthnError("Give the passkey a name.");
  if (!db.prepare(`UPDATE passkey SET name = ? WHERE id = ?`).run(n, id).changes) throw new WebAuthnError("No such passkey.");
}

/** Revoke (keeps the row for the audit trail; it can never sign in again). */
export function revokePasskey(id: number, db: DB = getDb()) {
  if (!db.prepare(`UPDATE passkey SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`).run(nowIso(), id).changes) throw new WebAuthnError("No such active passkey.");
  audit("passkey.revoke", id, "", db);
}

/** Remove entirely (only the public key is stored, so nothing personal is lost). */
export function removePasskey(id: number, db: DB = getDb()) {
  if (!db.prepare(`DELETE FROM passkey WHERE id = ?`).run(id).changes) throw new WebAuthnError("No such passkey.");
  audit("passkey.remove", id, "", db);
}

function audit(action: string, id: number, detail: string, db: DB) {
  try {
    db.prepare(`INSERT INTO audit_event (at, action, entity, entity_id, detail) VALUES (?,?,?,?,?)`).run(nowIso(), action, "passkey", id, detail);
  } catch {
    /* audit table shape differs on very old schemas; never block the action */
  }
}
