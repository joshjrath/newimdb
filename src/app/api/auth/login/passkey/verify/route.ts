import { NextResponse } from "next/server";
import { z } from "zod";
import { authConfigured, clearFailedLogins, clientAddress, createSession, loginThrottled, recordFailedLogin } from "@/lib/auth";
import { HttpError, publicApi, readJson } from "@/lib/guard";
import { authenticatePasskey } from "@/lib/s4/device/passkeys";
import { rpFor, WebAuthnError } from "@/lib/s4/device/webauthn";
import { requestIsHttps, SESSION_COOKIE, sessionCookieOptions } from "@/lib/session-cookie";

const b = z.string().max(20_000);
/** Passkey sign-in, step 2: verify the assertion, then create the same session a password sign-in does. */
export const POST = publicApi(async (req) => {
  if (!authConfigured()) throw new HttpError(503, "Sign-in isn't configured on this server.");
  const ip = clientAddress(req.headers);
  if (loginThrottled(ip)) throw new HttpError(429, "Too many attempts. Wait 15 minutes and try again.");
  const body = await readJson(req, z.object({ challengeId: z.string().max(100), credentialId: z.string().max(2000), clientDataJSON: b, authenticatorData: b, signature: b, userHandle: z.string().max(200).nullable().optional() }).strict());
  try {
    authenticatePasskey(body, rpFor(req));
  } catch (e) {
    if (e instanceof WebAuthnError) {
      recordFailedLogin(ip);
      throw new HttpError(401, e.message);
    }
    throw e;
  }
  clearFailedLogins(ip);
  const { token, expires } = createSession(req.headers.get("user-agent"));
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions(expires, requestIsHttps(req)));
  return res;
});
