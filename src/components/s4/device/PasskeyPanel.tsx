"use client";
import { useEffect, useState } from "react";
import type { PasskeyInfo } from "@/lib/s4/device/passkeys";
import { addPasskey, passkeysSupported } from "./webauthnClient";

/**
 * Passkeys: an extra way to sign in (Face ID / Touch ID where your device offers it). Your password
 * always keeps working, so you can't be locked out. Adding or removing one asks for your password.
 */
export function PasskeyPanel({ initial }: { initial: PasskeyInfo[] }) {
  const [keys, setKeys] = useState(initial);
  const [supported, setSupported] = useState(true);
  const [adding, setAdding] = useState(false);
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [confirmFor, setConfirmFor] = useState<{ id: number; op: "revoke" | "remove" } | null>(null);
  useEffect(() => {
    setSupported(passkeysSupported());
    setName(/iPhone/.test(navigator.userAgent) ? "iPhone" : /iPad|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1 ? "iPad" : /Mac/.test(navigator.userAgent) ? "Mac" : "This device");
  }, []);
  const manage = async (body: object) => {
    const r = await fetch("/api/passkey/manage", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error ?? "Couldn't update the passkey.");
    setKeys(j.passkeys);
  };
  const active = keys.filter((k) => !k.revokedAt);
  return (
    <section className="panel dv-passkeys" aria-labelledby="dv-pk-h">
      <h2 id="dv-pk-h">Passkeys</h2>
      <p className="hint">
        Sign in with a passkey — Face ID / Touch ID where your device offers it. Your password sign-in always remains, so removing a passkey or losing a device can't lock you out.
        Staying signed in on a device is a normal session, not Face ID.
      </p>
      {!supported && <p className="dv-msg">This browser can't use passkeys here (they need HTTPS and a supporting browser). Your password works as usual.</p>}
      {msg && <p className={`dv-msg ${msg.kind}`} role={msg.kind === "err" ? "alert" : "status"}>{msg.text}</p>}
      {keys.length === 0 ? <p className="hint">No passkeys yet.</p> : (
        <ul className="dv-keys">
          {keys.map((k) => (
            <li key={k.id} className={k.revokedAt ? "revoked" : ""}>
              <div>
                <strong>{k.name}</strong>
                <span className="hint"> · added {new Date(k.createdAt).toLocaleDateString()}{k.lastUsedAt ? ` · last used ${new Date(k.lastUsedAt).toLocaleDateString()}` : " · not used yet"}{k.revokedAt ? ` · revoked ${new Date(k.revokedAt).toLocaleDateString()}` : ""}</span>
              </div>
              <div className="dv-actions">
                {!k.revokedAt && <button type="button" className="btn small" onClick={() => setConfirmFor({ id: k.id, op: "revoke" })}>Revoke</button>}
                <button type="button" className="btn small ghost" onClick={() => setConfirmFor({ id: k.id, op: "remove" })}>Remove</button>
              </div>
              {confirmFor?.id === k.id && (
                <form className="dv-reauth" onSubmit={async (e) => {
                  e.preventDefault();
                  setBusy(true);
                  try {
                    await manage({ op: confirmFor.op, id: k.id, password });
                    setMsg({ kind: "ok", text: confirmFor.op === "revoke" ? "Revoked. It can't sign in any more." : "Removed." });
                    setConfirmFor(null);
                  } catch (err) {
                    setMsg({ kind: "err", text: (err as Error).message });
                  }
                  setPassword("");
                  setBusy(false);
                }}>
                  <label className="field"><span>Confirm with your password to {confirmFor.op} “{k.name}”</span>
                    <input className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
                  </label>
                  <div className="dv-actions"><button className="btn small danger" disabled={busy}>{confirmFor.op === "revoke" ? "Revoke" : "Remove"}</button><button type="button" className="btn small ghost" onClick={() => setConfirmFor(null)}>Cancel</button></div>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
      {supported && !adding && <button type="button" className="btn small primary" onClick={() => { setAdding(true); setMsg(null); }}>Add a passkey on this device</button>}
      {adding && (
        <form className="dv-reauth" onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setMsg(null);
          try {
            const r = (await addPasskey(password, name)) as { passkey: PasskeyInfo };
            setKeys([r.passkey, ...keys]);
            setMsg({ kind: "ok", text: `Passkey “${r.passkey.name}” added. Your password still works too.` });
            setAdding(false);
          } catch (err) {
            const m = (err as Error).name === "NotAllowedError" ? "Cancelled or timed out — nothing was added." : (err as Error).message;
            setMsg({ kind: "err", text: m });
          }
          setPassword("");
          setBusy(false);
        }}>
          <label className="field"><span>Name</span><input className="input" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label className="field"><span>Your current password</span><input className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          <div className="dv-actions"><button className="btn small primary" disabled={busy}>{busy ? "Waiting for your device…" : "Continue"}</button><button type="button" className="btn small ghost" onClick={() => setAdding(false)}>Cancel</button></div>
        </form>
      )}
      {active.length > 0 && <p className="hint">{active.length} active. Lost a device? Revoke its passkey here; sign in with your password on any device.</p>}
    </section>
  );
}
