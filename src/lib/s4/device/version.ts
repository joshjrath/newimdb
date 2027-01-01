import fs from "node:fs";
import path from "node:path";

let cached: string | null = null;
/** The running build's identity: the deployed commit when the host provides it, else Next's build id. */
export function appVersion(): string {
  if (cached) return cached;
  const env = process.env.RAILWAY_GIT_COMMIT_SHA || process.env.SOURCE_VERSION || process.env.GIT_COMMIT;
  if (env) return (cached = env.slice(0, 12));
  try {
    const dir = process.env.NEXT_DIST_DIR || ".next";
    cached = fs.readFileSync(path.join(process.cwd(), dir, "BUILD_ID"), "utf8").trim().slice(0, 40) || "dev";
  } catch {
    cached = "dev";
  }
  return cached.replace(/[^A-Za-z0-9_-]/g, "");
}
