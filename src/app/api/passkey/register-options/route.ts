import { z } from "zod";
import { HttpError, ownerApi, readJson } from "@/lib/guard";
import { activeCredentialIds, issueChallenge, userHandle } from "@/lib/s4/device/passkeys";
import { confirmPassword } from "@/lib/s4/device/reauth";
import { rpFor, WebAuthnError } from "@/lib/s4/device/webauthn";

/** Step 1 of adding a passkey: signed in AND password confirmed, then a single-use challenge. */
export const POST = ownerApi(async (req) => {
  const { password } = await readJson(req, z.object({ password: z.string().max(1024) }).strict());
  await confirmPassword(req, password);
  let rp;
  try {
    rp = rpFor(req);
  } catch (e) {
    if (e instanceof WebAuthnError) throw new HttpError(400, e.message);
    throw e;
  }
  const { id, challenge } = issueChallenge("register");
  return {
    challengeId: id,
    publicKey: {
      challenge,
      rp: { id: rp.rpId, name: "Specular Watch" },
      user: { id: userHandle(), name: "owner", displayName: "Specular owner" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      timeout: 300_000,
      attestation: "none",
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      excludeCredentials: activeCredentialIds().map((c) => ({ type: "public-key", id: c.id, transports: c.transports })),
    },
  };
});
