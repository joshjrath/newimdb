import "server-only";
import { checkOwnerPassword, clearFailedLogins, clientAddress, loginThrottled, recordFailedLogin } from "../../auth";
import { HttpError } from "../../guard";

/** Sensitive device changes (adding or removing a passkey) need the password again, throttled like sign-in. */
export async function confirmPassword(req: Request, password: unknown) {
  const ip = clientAddress(req.headers);
  if (loginThrottled(ip)) throw new HttpError(429, "Too many attempts. Wait 15 minutes and try again.");
  if (typeof password !== "string" || !(await checkOwnerPassword(password))) {
    recordFailedLogin(ip);
    await new Promise((r) => setTimeout(r, 400));
    throw new HttpError(401, "Confirm with your current password.", { code: "reauth" });
  }
  clearFailedLogins(ip);
}
