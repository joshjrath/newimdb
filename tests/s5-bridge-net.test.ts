// Sprint 05 — Ecosystem Bridge outbound network security, against a REAL HTTP server on localhost
// acting as a synthetic counterpart (BRIDGE_ALLOW_LOCALHOST=1, tests only). Fictional data.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, setDbForTests, type DB } from "@/lib/db";
import { createConnection, reauthorize, setOutboundToken, setScope } from "@/lib/s4/bridge/connections";
import { deliverPending, memoryShareChanged } from "@/lib/s4/bridge/outbox";
import { bridgeStatus } from "@/lib/s4/bridge/status";
import { SyntheticReceiver } from "@/lib/s5/bridge/counterpart";
import { OutboundRefused, pinnedRequest, resolvePinned } from "@/lib/s5/bridge/net";

const ENV = { BRIDGE_SECRET_KEY: "k".repeat(40), BRIDGE_ALLOW_LOCALHOST: "1", NODE_ENV: "test" };
const ISSUED = "ash-issued-token-for-localhost-tests";
let db: DB;
let server: http.Server;
let port = 0;
let mode: "ack" | "redirect" | "huge" | "hang" = "ack";
const rx = new SyntheticReceiver("ash_hq", ISSUED);
const hosts: string[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    hosts.push(String(req.headers.host));
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (mode === "redirect") return void res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data" }).end();
      if (mode === "huge") return void res.writeHead(200, { "content-type": "application/json" }).end("x".repeat(200 * 1024));
      if (mode === "hang") return; // never answers
      const out = rx.handle(req.headers as Record<string, string>, body);
      res.writeHead(out.status, out.headers).end(out.body);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => {
  server.closeAllConnections?.();
  server.close();
});
beforeEach(() => {
  db = openDatabase(":memory:");
  setDbForTests(db);
  mode = "ack";
});
function conn() {
  const { connection } = createConnection({ app: "ash_hq", baseUrl: `http://localhost:${port}` }, db, ENV);
  setScope(connection.id, "entertainment.memories.read", true, db);
  setOutboundToken(connection.id, ISSUED, db, ENV);
  return connection.id;
}

describe("contract: real HTTP delivery to a synthetic counterpart on localhost", () => {
  it("delivers a signed event and records the acknowledgement", async () => {
    const id = conn();
    memoryShareChanged(db, "m-net-1", true);
    const r = await deliverPending(id, { db, env: ENV });
    expect(r).toMatchObject({ delivered: 1, failed: 0, state: "ok" });
    const e = db.prepare(`SELECT status, ack FROM bridge_event WHERE connection_id = ? AND direction = 'out'`).get(id) as { status: string; ack: string };
    expect(e.status).toBe("acknowledged");
    expect(JSON.parse(e.ack).outcome).toBe("accepted");
    expect(bridgeStatus(db, ENV).connections[0].lastSuccessfulSync).not.toBeNull();
  });
  it("redirects are refused (never followed)", async () => {
    const id = conn();
    memoryShareChanged(db, "m-net-2", true);
    mode = "redirect";
    const r = await deliverPending(id, { db, env: ENV });
    expect(r.failed).toBe(1);
    expect((db.prepare(`SELECT error FROM bridge_event WHERE connection_id = ?`).get(id) as { error: string }).error).toMatch(/Redirect refused/);
  });
  it("oversize responses are cut off and refused", async () => {
    const id = conn();
    memoryShareChanged(db, "m-net-3", true);
    mode = "huge";
    const r = await deliverPending(id, { db, env: ENV });
    expect(r.failed).toBe(1);
    expect((db.prepare(`SELECT error FROM bridge_event WHERE connection_id = ?`).get(id) as { error: string }).error).toMatch(/larger than/);
  });
  it("slow servers time out", async () => {
    mode = "hang";
    const t = await resolvePinned(`http://localhost:${port}/bridge/v1/events`, "localhost", ENV);
    await expect(pinnedRequest(t, { method: "POST", headers: {}, body: "{}", timeoutMs: 300 })).rejects.toThrow(/Timed out/);
  });
});

describe("SSRF: approved host only, public addresses only, pinned against DNS rebinding", () => {
  const pub = (async () => [{ address: "93.184.216.34", family: 4 }]) as never;
  it("refuses a host other than the approved one, and connections with no approved host", async () => {
    await expect(resolvePinned("https://evil.example.com/bridge/v1/events", "ash.example.com", {}, pub)).rejects.toThrow(/only ash.example.com is approved/);
    await expect(resolvePinned("https://ash.example.com/x", null, {}, pub)).rejects.toThrow(/No host has been approved/);
    // A legacy connection (made before hosts needed approval) is blocked until re-authorised.
    const { connection } = createConnection({ app: "ash_hq", baseUrl: "https://ash.example.com" }, db, ENV);
    db.prepare(`UPDATE bridge_connection SET allowed_host = NULL WHERE id = ?`).run(connection.id);
    setScope(connection.id, "entertainment.memories.read", true, db);
    setOutboundToken(connection.id, ISSUED, db, ENV);
    memoryShareChanged(db, "m-legacy", true);
    expect((await deliverPending(connection.id, { db, env: ENV, lookup: pub })).state).toBe("blocked");
    expect(bridgeStatus(db, ENV).connections[0].outbound).toBe("host not approved");
    reauthorize(connection.id, db, ENV);
    expect(bridgeStatus(db, ENV).connections[0].allowedHost).toBe("ash.example.com");
  });
  it("refuses plain HTTP, private, loopback, link-local, metadata, CGNAT and mixed answers", async () => {
    await expect(resolvePinned("http://ash.example.com/x", "ash.example.com", {}, pub)).rejects.toBeInstanceOf(OutboundRefused);
    for (const address of ["10.0.0.1", "127.0.0.1", "169.254.169.254", "100.64.1.1", "192.168.0.2", "::1", "fd00::1", "fe80::1"]) {
      await expect(resolvePinned("https://ash.example.com/x", "ash.example.com", {}, (async () => [{ address, family: address.includes(":") ? 6 : 4 }]) as never), address).rejects.toThrow(/private/);
    }
    await expect(resolvePinned("https://ash.example.com/x", "ash.example.com", {}, (async () => [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.9", family: 4 }]) as never)).rejects.toThrow(/private/);
    await expect(resolvePinned("https://169.254.169.254/latest", "169.254.169.254", {}, pub)).rejects.toThrow(/private/);
    // localhost is refused unless explicitly allowed, and never in production.
    await expect(resolvePinned("http://localhost:1/x", "localhost", {}, pub)).rejects.toThrow();
    await expect(resolvePinned("http://localhost:1/x", "localhost", { BRIDGE_ALLOW_LOCALHOST: "1", NODE_ENV: "production" }, pub)).rejects.toThrow();
  });
  it("DNS rebinding: the name is resolved once and the request goes to the validated address", async () => {
    let calls = 0;
    const rebinding = (async () => (++calls === 1 ? [{ address: "93.184.216.34", family: 4 }] : [{ address: "127.0.0.1", family: 4 }])) as never;
    const t = await resolvePinned("https://rebind.example.com/bridge/v1/events", "rebind.example.com", {}, rebinding);
    expect(t.ip).toBe("93.184.216.34");
    expect(calls).toBe(1);
    // The transport connects to the pinned IP, not to whatever DNS says later: pin a name that
    // doesn't resolve at all to the local server and it still arrives, with the approved Host header.
    hosts.length = 0;
    const r = await pinnedRequest({ url: new URL(`http://rebind.invalid:${port}/bridge/v1/events`), ip: "127.0.0.1", family: 4 }, { method: "POST", headers: { "content-type": "application/json" }, body: "{}", timeoutMs: 2000 });
    expect(r.status).toBe(401); // reached the synthetic counterpart (which refuses the unsigned request)
    expect(hosts).toEqual([`rebind.invalid:${port}`]);
  });
});
