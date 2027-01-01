import { z } from "zod";
import { HttpError, ownerApi, readJson } from "@/lib/guard";
import { registerPasskey } from "@/lib/s4/device/passkeys";
import { rpFor, WebAuthnError } from "@/lib/s4/device/webauthn";

const b = z.string().max(200_000);
/** Step 2: verify the new credential against the challenge issued after the password check. */
export const POST = ownerApi(async (req) => {
  const body = await readJson(req, z.object({ challengeId: z.string().max(100), name: z.string().max(60), clientDataJSON: b, attestationObject: b, transports: z.array(z.string().max(20)).max(8).optional() }).strict());
  try {
    return { passkey: registerPasskey(body, rpFor(req)) };
  } catch (e) {
    if (e instanceof WebAuthnError) throw new HttpError(400, e.message);
    throw e;
  }
});
