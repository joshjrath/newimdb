// Shared by the UX scripts: every page route under src/app.
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");

/** Every page.tsx under src/app as a route pattern ("/watch/[category]/[slug]"). */
export function pageRoutes(dir = path.join(root, "src/app"), prefix = "") {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (e.name === "api" || e.name.startsWith("_")) continue;
      const seg = e.name.startsWith("(") ? "" : `/${e.name}`;
      out.push(...pageRoutes(path.join(dir, e.name), prefix + seg));
    } else if (e.name === "page.tsx") out.push(prefix || "/");
  }
  return out.sort();
}
