// Isolation for every rehearsal process. A rehearsal must never touch production:
// - it refuses to run where Railway variables are present (on Railway, or under `railway run` /
//   `railway shell`, which inject the production service's variables);
// - it refuses when DATABASE_FILE is set, because the app prefers DATABASE_FILE over DATA_DIR;
// - it refuses paths inside /data, the caller's DATA_DIR, or this checkout's ./data (a real library);
// - child processes get a minimal environment built from an allowlist, with DATA_DIR and
//   DATABASE_FILE pointing at the isolated copy. No provider keys, bridge keys, passwords, VAPID
//   keys or database settings are passed on;
// - every child is started with no-network.mjs preloaded: only loopback can be reached.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const here = path.resolve(import.meta.dirname, "../..");
export const NO_NETWORK = path.join(here, "scripts/rehearse/no-network.mjs");

/** Variables a child may inherit: only what a shell and Node need to run. */
const ALLOW = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "TERM", "SystemRoot", "SYSTEMROOT", "windir", "COMSPEC", "PATHEXT", "USERPROFILE", "APPDATA", "LOCALAPPDATA"];

const inside = (p: string, root: string) => {
  const rel = path.relative(path.resolve(root), path.resolve(p));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/** Stop with a plain message unless this process is safely isolated from production. */
export function guardIsolation(paths: (string | undefined | null)[], env: NodeJS.ProcessEnv = process.env): void {
  const problems: string[] = [];
  const railway = Object.keys(env).filter((k) => k.startsWith("RAILWAY_"));
  if (railway.length) problems.push(`Railway variables are present (${railway.slice(0, 4).join(", ")}${railway.length > 4 ? ", …" : ""}). Rehearsals never run on Railway or under \`railway run\` / \`railway shell\`; run them on your own computer in a plain terminal.`);
  if (env.DATABASE_FILE) problems.push("DATABASE_FILE is set in this shell. It overrides DATA_DIR in the app, so a rehearsal could open that file. Unset it (`unset DATABASE_FILE`); the rehearsal sets its own.");
  const roots = ["/data", env.DATA_DIR, path.join(here, "data")].filter(Boolean) as string[];
  for (const p of paths.filter(Boolean) as string[]) {
    for (const root of roots) if (inside(p, root)) problems.push(`${p} is inside ${root}, which may hold a real library. Use copies in a separate folder.`);
  }
  if (problems.length) {
    console.error("Rehearsal refused (isolation check):\n" + problems.map((p) => `  - ${p}`).join("\n"));
    process.exit(3);
  }
}

/**
 * A minimal environment for a child process working on one isolated data folder. `extra` adds
 * what that child needs (e.g. a throwaway password hash); nothing else is inherited.
 */
export function isolatedEnv(dataDir: string | null, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = {} as NodeJS.ProcessEnv;
  for (const k of ALLOW) if (process.env[k] != null) env[k] = process.env[k];
  Object.assign(env, {
    NODE_NO_WARNINGS: "1",
    NODE_OPTIONS: `--import=${pathToFileURL(NO_NETWORK).href}`,
    DATA_FREEZE: "on",
    BACKGROUND_JOBS: "off",
    REHEARSAL_ISOLATED: "1",
  });
  if (dataDir) {
    const d = path.resolve(dataDir);
    fs.mkdirSync(d, { recursive: true });
    env.DATA_DIR = d;
    env.DATABASE_FILE = path.join(d, "watch.db");
  }
  return Object.assign(env, extra);
}

/** For in-process rehearsals (vitest): drop anything secret or production-pointing from this process. */
export function scrubProcessEnv(): void {
  for (const k of Object.keys(process.env)) {
    if (/TOKEN|KEY|SECRET|PASSWORD|TMDB|BRIDGE|VAPID|WEBAUTHN|DATABASE|RAILWAY|OWNER_|PROXY/i.test(k)) delete process.env[k];
  }
  process.env.DATA_FREEZE = "on";
  process.env.BACKGROUND_JOBS = "off";
}
