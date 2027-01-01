// Preloaded into every rehearsal process (NODE_OPTIONS=--import=<this file>): no outbound network.
// Only loopback (127.0.0.0/8, ::1, localhost) and local sockets may be reached, so a rehearsal can
// never call a provider, a live Ash HQ / Specular HQ counterpart, Railway or anything else.
// Attempts fail with EREHEARSAL_OFFLINE instead of connecting.
import dns from "node:dns";
import net from "node:net";

const LOOPBACK = new Set(["localhost", "::1", "0:0:0:0:0:0:0:1"]);
const allowed = (host) => {
  if (host == null || host === "") return true; // Node's default is localhost
  const h = String(host).replace(/^\[|\]$/g, "").toLowerCase();
  return LOOPBACK.has(h) || /^127\.\d+\.\d+\.\d+$/.test(h) || h.startsWith("::ffff:127.");
};
const blocked = (host) => Object.assign(new Error(`[rehearsal isolation] outbound network blocked: ${host}`), { code: "EREHEARSAL_OFFLINE" });

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  let o = args[0];
  if (Array.isArray(o)) o = o[0]; // Node passes already-normalised arguments as an array
  let host;
  let local = false;
  if (o && typeof o === "object") {
    host = o.host;
    local = Boolean(o.path);
  } else if (typeof o === "string" && !/^\d+$/.test(o)) {
    local = true; // a local socket path
  } else {
    host = typeof args[1] === "string" ? args[1] : undefined;
  }
  if (!local && !allowed(host)) {
    process.nextTick(() => this.destroy(blocked(host)));
    return this;
  }
  return connect.apply(this, args);
};

const lookup = dns.lookup;
dns.lookup = function (host, ...rest) {
  if (allowed(host)) return lookup.call(this, host, ...rest);
  const cb = rest.find((x) => typeof x === "function");
  if (cb) process.nextTick(() => cb(blocked(host)));
};
const plookup = dns.promises.lookup;
dns.promises.lookup = (host, ...rest) => (allowed(host) ? plookup(host, ...rest) : Promise.reject(blocked(host)));

globalThis.__rehearsalOffline = true;
