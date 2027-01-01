import fs from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

/**
 * Behavioural test of public/sw.js: the real script runs in a sandbox with fake caches, fetch and
 * events. It checks what the service worker actually stores and serves, not just its text.
 */
type FakeRes = { ok: boolean; status: number; type: string; redirected: boolean; url: string; body: string; clone(): FakeRes; text(): Promise<string> };
const res = (url: string, body = "", o: Partial<FakeRes> = {}): FakeRes => {
  const r: FakeRes = { ok: true, status: 200, type: "basic", redirected: false, url, body, clone: () => res(url, body, o), text: async () => body, ...o };
  return r;
};

function loadSw(version = "build-1", network: (url: string) => FakeRes | Promise<FakeRes> = (u) => res(u, u.endsWith("/offline") ? '<link href="/_next/static/css/app.css"><script src="/_next/static/chunks/main.js"></script>' : "x")) {
  const stores = new Map<string, Map<string, FakeRes>>();
  const listeners = new Map<string, (e: unknown) => void>();
  const fetched: string[] = [];
  let online = true;
  const key = (r: unknown) => (typeof r === "string" ? new URL(r, "https://watch.example.test").href : (r as { url: string }).url);
  const caches = {
    open: async (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map());
      const m = stores.get(name)!;
      return { put: async (r: unknown, v: FakeRes) => void m.set(key(r), v), match: async (r: unknown) => m.get(key(r)) };
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    match: async (r: unknown) => {
      for (const m of stores.values()) if (m.has(key(r))) return m.get(key(r));
      return undefined;
    },
  };
  const self = {
    location: { href: `https://watch.example.test/sw.js?v=${version}`, origin: "https://watch.example.test" },
    addEventListener: (t: string, fn: (e: unknown) => void) => listeners.set(t, fn),
    skipWaiting: () => {},
    clients: { claim: async () => {}, matchAll: async () => [], openWindow: async () => {} },
    registration: { showNotification: async () => {} },
  };
  const sandbox = {
    self, caches, URL, Set, Promise, console,
    Response: class { constructor(public body: string, public init: { status: number }) {} },
    fetch: async (r: unknown) => {
      const u = key(r);
      fetched.push(u);
      if (!online) throw new TypeError("Failed to fetch");
      return network(u);
    },
  };
  vm.runInNewContext(fs.readFileSync("public/sw.js", "utf8"), sandbox);
  const lifecycle = async (type: string, data?: unknown) => {
    let p: Promise<unknown> = Promise.resolve();
    listeners.get(type)!({ data, waitUntil: (x: Promise<unknown>) => (p = x) });
    await p;
  };
  const request = async (url: string, o: { mode?: string; method?: string } = {}) => {
    let responded: Promise<unknown> | null = null;
    const full = new URL(url, "https://watch.example.test").href;
    listeners.get("fetch")!({ request: { url: full, method: o.method ?? "GET", mode: o.mode ?? "cors" }, respondWith: (p: Promise<unknown>) => (responded = p) });
    return responded ? { intercepted: true, value: (await responded) as unknown } : { intercepted: false, value: null as unknown };
  };
  return { stores, lifecycle, request, fetched, setOnline: (v: boolean) => (online = v) };
}

const allCached = (stores: Map<string, Map<string, FakeRes>>) => [...stores.values()].flatMap((m) => [...m.keys()]).map((u) => new URL(u).pathname);

describe("service worker behaviour", () => {
  it("install stores only the offline shell and public build assets", async () => {
    const sw = loadSw();
    await sw.lifecycle("install");
    expect(allCached(sw.stores).sort()).toEqual(["/_next/static/chunks/main.js", "/_next/static/css/app.css", "/icons/apple-touch-icon.png", "/icons/icon-192.png", "/offline"].sort());
    expect([...sw.stores.keys()].sort()).toEqual(["specular-shell-build-1", "specular-static-build-1"]);
  });

  it("never intercepts or stores API responses, private pages' data requests, or non-GET requests", async () => {
    const sw = loadSw();
    await sw.lifecycle("install");
    for (const u of ["/api/sync", "/api/sync/library?ids=1", "/api/backup/export", "/api/uploads/a.jpg", "/api/poster?src=x", "/_next/image?url=x", "/library?_rsc=1"]) {
      expect((await sw.request(u)).intercepted, u).toBe(false);
    }
    expect((await sw.request("/api/sync", { method: "POST" })).intercepted).toBe(false);
    expect((await sw.request("https://other.example/x.js")).intercepted).toBe(false);
    expect(allCached(sw.stores).filter((p) => p.startsWith("/api/"))).toEqual([]);
  });

  it("pages always come from the network and are never stored; offline shows the shell", async () => {
    const sw = loadSw();
    await sw.lifecycle("install");
    const before = allCached(sw.stores).length;
    const online = await sw.request("/library", { mode: "navigate" });
    expect((online.value as FakeRes).url).toMatch(/\/library$/);
    expect(allCached(sw.stores).length).toBe(before);
    sw.setOnline(false);
    const off = await sw.request("/library", { mode: "navigate" });
    expect((off.value as FakeRes).url).toMatch(/\/offline$/);
  });

  it("a new version replaces the old caches on activation (version-aware update)", async () => {
    const shared = loadSw("build-1");
    await shared.lifecycle("install");
    const next = loadSw("build-2");
    // same cache storage for both versions
    for (const [k, v] of shared.stores) next.stores.set(k, v);
    await next.lifecycle("install");
    await next.lifecycle("activate");
    expect([...next.stores.keys()].sort()).toEqual(["specular-shell-build-2", "specular-static-build-2"]);
  });

  it("sign-out's clear-caches message removes every Specular cache", async () => {
    const sw = loadSw();
    await sw.lifecycle("install");
    await sw.lifecycle("message", { type: "clear-caches" });
    expect([...sw.stores.keys()]).toEqual([]);
  });

  it("a signed-out or failing install stores nothing", async () => {
    const sw = loadSw("build-1", (u) => res(u, "", { ok: false, status: 401 }));
    await sw.lifecycle("install");
    expect(allCached(sw.stores)).toEqual([]);
  });
});
