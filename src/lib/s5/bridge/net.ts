import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { isPrivateIp } from "../../s4/bridge/urls";

type Env = Record<string, string | undefined>;
export type Lookup = (host: string, opts: { all: true }) => Promise<{ address: string; family: number }[]>;

/**
 * Outbound HTTP for the Ecosystem Bridge, hardened against SSRF (owner audit §1.4). Node built-ins only.
 *  - Only the connection's explicitly approved host (bridge_connection.allowed_host).
 *  - HTTPS only. Plain http://localhost only with BRIDGE_ALLOW_LOCALHOST=1 outside production (tests).
 *  - The name is resolved ONCE; every address must be public (no private, loopback, link-local,
 *    CGNAT, multicast, unique-local or cloud-metadata address) and the request is pinned to the
 *    validated address, so a second DNS answer (DNS rebinding) can't redirect it. TLS still
 *    verifies the certificate for the approved host name (SNI + Host header).
 *  - No redirects: any 3xx is refused.
 *  - Hard timeout and response-size cap.
 */
export class OutboundRefused extends Error {
  constructor(message: string, public code: "host" | "scheme" | "private" | "dns" | "redirect" | "size" | "timeout") {
    super(message);
  }
}
const localAllowed = (env: Env) => env.BRIDGE_ALLOW_LOCALHOST === "1" && env.NODE_ENV !== "production";
const bare = (h: string) => h.replace(/^\[|\]$/g, "").toLowerCase();

export interface PinnedTarget { url: URL; ip: string; family: 4 | 6 }

/** Validate a URL against the approved host, resolve it once and return the address to pin. */
export async function resolvePinned(rawUrl: string, allowedHost: string | null, env: Env = process.env, lookup: Lookup = dns.lookup as unknown as Lookup): Promise<PinnedTarget> {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new OutboundRefused("Invalid address.", "host");
  }
  const host = bare(u.hostname);
  if (!allowedHost) throw new OutboundRefused("No host has been approved for this connection yet (set its address, or press Re-authorise).", "host");
  if (host !== bare(allowedHost)) throw new OutboundRefused(`Refusing to contact ${host}: only ${bare(allowedHost)} is approved for this connection.`, "host");
  if (u.username || u.password) throw new OutboundRefused("Credentials in the URL aren't allowed.", "host");
  const isLocal = host === "localhost" || host === "127.0.0.1";
  if (isLocal && localAllowed(env)) return { url: u, ip: "127.0.0.1", family: 4 };
  if (u.protocol !== "https:") throw new OutboundRefused("Connected apps must use HTTPS.", "scheme");
  let addrs: { address: string; family: number }[];
  if (net.isIP(host)) addrs = [{ address: host, family: net.isIP(host) }];
  else {
    try {
      addrs = await lookup(host, { all: true });
    } catch {
      throw new OutboundRefused(`Couldn't resolve ${host}.`, "dns");
    }
  }
  if (!addrs.length) throw new OutboundRefused(`Couldn't resolve ${host}.`, "dns");
  if (isLocal || addrs.some((a) => isPrivateIp(a.address))) throw new OutboundRefused("That app's address resolves to a private, local or metadata network; refusing to connect.", "private");
  return { url: u, ip: addrs[0].address, family: addrs[0].family === 6 ? 6 : 4 };
}

export interface TransportRequest { method: "POST" | "GET"; headers: Record<string, string>; body?: string; timeoutMs?: number; maxBytes?: number }
export interface TransportResponse { status: number; headers: Record<string, string>; body: string }
export type Transport = (target: PinnedTarget, req: TransportRequest) => Promise<TransportResponse>;

export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_BYTES = 64 * 1024;

/** The real transport: connects to the pinned address only, never follows redirects, caps time and size. */
export const pinnedRequest: Transport = (target, req) =>
  new Promise((resolve, reject) => {
    const { url, ip, family } = target;
    const lib = url.protocol === "https:" ? https : http;
    const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxBytes = req.maxBytes ?? DEFAULT_MAX_BYTES;
    const pinned = (_h: string, o: { all?: boolean } | number | undefined, cb: (...a: unknown[]) => void) => {
      if (typeof o === "object" && o?.all) cb(null, [{ address: ip, family }]);
      else cb(null, ip, family);
    };
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fn();
    };
    const r = lib.request(
      {
        protocol: url.protocol,
        hostname: bare(url.hostname),
        port: url.port || (url.protocol === "https:" ? 443 : 80),
        path: url.pathname + url.search,
        method: req.method,
        headers: { ...req.headers, host: url.host, ...(req.body != null ? { "content-length": String(Buffer.byteLength(req.body)) } : {}) },
        lookup: pinned as never,
        servername: net.isIP(bare(url.hostname)) ? undefined : bare(url.hostname),
        agent: false,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const headers = Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : String(v ?? "")]));
        if (status >= 300 && status < 400) {
          res.resume();
          return finish(() => reject(new OutboundRefused(`Redirect refused (HTTP ${status}).`, "redirect")));
        }
        const chunks: Buffer[] = [];
        let n = 0;
        res.on("data", (c: Buffer) => {
          n += c.length;
          if (n > maxBytes) {
            res.destroy();
            r.destroy();
            finish(() => reject(new OutboundRefused(`Response larger than ${maxBytes} bytes; refused.`, "size")));
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => finish(() => resolve({ status, headers, body: Buffer.concat(chunks).toString("utf8") })));
        res.on("error", (e) => finish(() => reject(e)));
      },
    );
    const timer = setTimeout(() => {
      r.destroy();
      finish(() => reject(new OutboundRefused(`Timed out after ${timeoutMs} ms.`, "timeout")));
    }, timeoutMs);
    r.on("error", (e) => finish(() => reject(e)));
    if (req.body != null) r.write(req.body);
    r.end();
  });

/** Adapter so tests can inject a fetch-like function (still after host validation). Redirects are never followed. */
export function fetchTransport(f: typeof fetch): Transport {
  return async (target, req) => {
    const res = await f(target.url.toString(), { method: req.method, headers: req.headers, body: req.body, redirect: "manual", signal: AbortSignal.timeout(req.timeoutMs ?? DEFAULT_TIMEOUT_MS) } as RequestInit);
    if (res.status >= 300 && res.status < 400) throw new OutboundRefused(`Redirect refused (HTTP ${res.status}).`, "redirect");
    const text = await res.text();
    if (text.length > (req.maxBytes ?? DEFAULT_MAX_BYTES)) throw new OutboundRefused("Response too large; refused.", "size");
    const headers: Record<string, string> = {};
    res.headers?.forEach?.((v, k) => (headers[k] = v));
    return { status: res.status, headers, body: text };
  };
}
