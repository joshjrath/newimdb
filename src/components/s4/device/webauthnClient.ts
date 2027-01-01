"use client";
/** Browser side of passkey ceremonies: base64url ⇄ ArrayBuffer conversions around navigator.credentials. */
const toBuf = (s: string) => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0)).buffer;
};
const toB64u = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export const passkeysSupported = () => typeof window !== "undefined" && !!window.PublicKeyCredential && window.isSecureContext;

async function post<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", body: JSON.stringify(body) });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw Object.assign(new Error(j.error ?? `Request failed (${r.status})`), { status: r.status });
  return j;
}

type Cred = { type: string; id: string; transports?: string[] };
export async function addPasskey(password: string, name: string) {
  const o = await post<{ challengeId: string; publicKey: { challenge: string; rp: PublicKeyCredentialRpEntity; user: { id: string; name: string; displayName: string }; pubKeyCredParams: PublicKeyCredentialParameters[]; timeout: number; attestation: AttestationConveyancePreference; authenticatorSelection: AuthenticatorSelectionCriteria; excludeCredentials: Cred[] } }>("/api/passkey/register-options", { password });
  const pk = o.publicKey;
  const cred = (await navigator.credentials.create({
    publicKey: {
      ...pk,
      challenge: toBuf(pk.challenge),
      user: { ...pk.user, id: toBuf(pk.user.id) },
      excludeCredentials: pk.excludeCredentials.map((c) => ({ type: "public-key" as const, id: toBuf(c.id), transports: c.transports as AuthenticatorTransport[] })),
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("No passkey was created.");
  const res = cred.response as AuthenticatorAttestationResponse;
  return post("/api/passkey/register", {
    challengeId: o.challengeId,
    name,
    clientDataJSON: toB64u(res.clientDataJSON),
    attestationObject: toB64u(res.attestationObject),
    transports: typeof res.getTransports === "function" ? res.getTransports() : [],
  });
}

export async function signInWithPasskey() {
  const o = await post<{ challengeId: string; publicKey: { challenge: string; rpId: string; timeout: number; userVerification: UserVerificationRequirement; allowCredentials: Cred[] } }>("/api/auth/login/passkey/options", {});
  const pk = o.publicKey;
  const cred = (await navigator.credentials.get({
    publicKey: { ...pk, challenge: toBuf(pk.challenge), allowCredentials: pk.allowCredentials.map((c) => ({ type: "public-key" as const, id: toBuf(c.id), transports: c.transports as AuthenticatorTransport[] })) },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("Sign-in was cancelled.");
  const res = cred.response as AuthenticatorAssertionResponse;
  return post("/api/auth/login/passkey/verify", {
    challengeId: o.challengeId,
    credentialId: toB64u(cred.rawId),
    clientDataJSON: toB64u(res.clientDataJSON),
    authenticatorData: toB64u(res.authenticatorData),
    signature: toB64u(res.signature),
    userHandle: res.userHandle ? toB64u(res.userHandle) : null,
  });
}
