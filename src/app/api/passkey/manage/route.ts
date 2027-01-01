import { z } from "zod";
import { HttpError, ownerApi, readJson } from "@/lib/guard";
import { listPasskeys, removePasskey, renamePasskey, revokePasskey } from "@/lib/s4/device/passkeys";
import { confirmPassword } from "@/lib/s4/device/reauth";
import { WebAuthnError } from "@/lib/s4/device/webauthn";

/** Rename (signed in) or revoke/remove (signed in + password). Password sign-in is never affected. */
export const POST = ownerApi(async (req) => {
  const body = await readJson(
    req,
    z.discriminatedUnion("op", [
      z.object({ op: z.literal("rename"), id: z.number().int().positive(), name: z.string().max(60) }).strict(),
      z.object({ op: z.enum(["revoke", "remove"]), id: z.number().int().positive(), password: z.string().max(1024) }).strict(),
    ]),
  );
  try {
    if (body.op === "rename") renamePasskey(body.id, body.name);
    else {
      await confirmPassword(req, body.password);
      if (body.op === "revoke") revokePasskey(body.id);
      else removePasskey(body.id);
    }
  } catch (e) {
    if (e instanceof WebAuthnError) throw new HttpError(400, e.message);
    throw e;
  }
  return { passkeys: listPasskeys() };
});
