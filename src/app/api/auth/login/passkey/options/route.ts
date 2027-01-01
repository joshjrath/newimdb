import { authConfigured, clientAddress, loginThrottled } from "@/lib/auth";
import { HttpError, publicApi } from "@/lib/guard";
import { activeCredentialIds, issueChallenge } from "@/lib/s4/device/passkeys";
import { rpFor, WebAuthnError } from "@/lib/s4/device/webauthn";

/** Passkey sign-in, step 1. Public (you're signed out), throttled like the password sign-in. */
export const POST = publicApi(async (req) => {
  if (!authConfigured()) throw new HttpError(503, "Sign-in isn't configured on this server.");
  if (loginThrottled(clientAddress(req.headers))) throw new HttpError(429, "Too many attempts. Wait 15 minutes and try again.");
  const creds = activeCredentialIds();
  if (!creds.length) throw new HttpError(404, "No passkeys are set up. Sign in with your password.");
  let rp;
  try {
    rp = rpFor(req);
  } catch (e) {
    if (e instanceof WebAuthnError) throw new HttpError(400, e.message);
    throw e;
  }
  const { id, challenge } = issueChallenge("authenticate");
  return { challengeId: id, publicKey: { challenge, rpId: rp.rpId, timeout: 120_000, userVerification: "required", allowCredentials: creds.map((c) => ({ type: "public-key", id: c.id, transports: c.transports })) } };
});
