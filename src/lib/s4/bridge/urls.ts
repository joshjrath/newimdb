type Env = Record<string, string | undefined>;
import dns from "node:dns/promises";
import net from "node:net";

/**
 * SSRF guard for counterpart base URLs. HTTPS only, no credentials in the URL, no private,
 * loopback, link-local or metadata addresses — checked on the literal at save time and on every
 * resolved address before sending. http://localhost is allowed only when BRIDGE_ALLOW_LOCALHOST=1
 * outside production (synthetic counterpart tests).
 */
export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const s = ip.toLowerCase();
    if (s === "::" || s === "::1") return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
    if (mapped) return isPrivateIp(mapped[1]);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(s);
  }
  return true;
}

const localAllowed = (env: Env) => env.BRIDGE_ALLOW_LOCALHOST === "1" && env.NODE_ENV !== "production";

export function validateBaseUrl(raw: string, env: Env = process.env): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw Object.assign(new Error("That isn't a valid URL."), { status: 400 });
  }
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const isLocal = host === "localhost" || host === "127.0.0.1";
  if (u.username || u.password) throw Object.assign(new Error("Credentials in the URL aren't allowed."), { status: 400 });
  if (isLocal && localAllowed(env)) return u.origin + u.pathname.replace(/\/+$/, "");
  if (u.protocol !== "https:") throw Object.assign(new Error("Connected apps must use HTTPS."), { status: 400 });
  if (isLocal || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local") || (net.isIP(host) && isPrivateIp(host)) || !host.includes("."))
    throw Object.assign(new Error("Private, local or internal addresses aren't allowed."), { status: 400 });
  return u.origin + u.pathname.replace(/\/+$/, "");
}

/** Before every request: every address the name resolves to must be public. */
export async function assertPublicHost(url: string, env: Env = process.env, lookup = dns.lookup): Promise<void> {
  const u = new URL(validateBaseUrl(url, env));
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if ((host === "localhost" || host === "127.0.0.1") && localAllowed(env)) return;
  const addrs = net.isIP(host) ? [{ address: host }] : ((await lookup(host, { all: true })) as { address: string }[]);
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw Object.assign(new Error("That app's address resolves to a private network; refusing to connect."), { status: 400 });
}
