// Visual QA: finds badges/buttons positioned over other content, and clipped text, on every page.
// Run against a server on a FICTIONAL database only:
//   node scripts/ux/overlap-sweep.mjs http://localhost:3921 [routes...]
import { chromium } from "playwright";
import { pageRoutes } from "./crawl-routes-lib.mjs";

const BASE = process.argv[2];
const only = process.argv.slice(3);
const PASSWORD = process.env.CRAWL_PASSWORD || "e2e-owner-password-123";
const WIDTHS = (process.env.WIDTHS || "1280,820,390").split(",").map(Number);

function detect() {
  const vis = (e) => {
    const s = getComputedStyle(e);
    if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) < 0.05) return false;
    const r = e.getBoundingClientRect();
    return r.width > 2 && r.height > 2 && !e.closest("dialog:not([open]), [hidden], .sr-only, .visually-hidden, [aria-hidden='true']");
  };
  const name = (e) => `${e.tagName.toLowerCase()}${e.id ? "#" + e.id : ""}${[...e.classList].slice(0, 3).map((c) => "." + c).join("")}${e.textContent?.trim() ? ` "${e.textContent.trim().slice(0, 24)}"` : ""}`;
  const all = [...document.querySelectorAll("main *")].filter(vis);
  const overlays = all.filter((e) => {
    const s = getComputedStyle(e);
    if (s.position !== "absolute") return false;
    if (s.pointerEvents === "none" && !e.textContent?.trim()) return false;
    const r = e.getBoundingClientRect();
    if (r.width > innerWidth * 0.6 || r.height > 300) return false;
    return e.matches("a, button, [role=button], span, b, em, i, small, strong, time, label") || (e.children.length === 0 && e.textContent?.trim());
  });
  const targets = all.filter((e) => e.matches("a, button, input, select, textarea, img, svg, h1, h2, h3, h4, p, li, td, th, label, [role=progressbar]") || ([...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())));
  const issues = [];
  for (const o of overlays) {
    const ro = o.getBoundingClientRect();
    for (const t of targets) {
      if (t === o || o.contains(t) || t.contains(o)) continue;
      // measure what's drawn: the text itself for text elements, the box for controls and images
      let rects = [t.getBoundingClientRect()];
      if (!t.matches("button, input, select, textarea, img, svg, [role=progressbar]")) {
        const range = document.createRange();
        range.selectNodeContents(t);
        rects = [...range.getClientRects()];
      }
      let w = 0, h = 0, rt = null;
      for (const r of rects) {
        const ww = Math.min(ro.right, r.right) - Math.max(ro.left, r.left);
        const hh = Math.min(ro.bottom, r.bottom) - Math.max(ro.top, r.top);
        if (ww >= 4 && hh >= 4) { w = ww; h = hh; rt = r; break; }
      }
      if (!rt) continue;
      // images/posters under a badge are by design; text, links and buttons are not
      if (t.matches("img, svg") || t.closest(".poster, .card-cover, [class*='poster'], [class*='cover'], [class*='art'], [class*='backdrop']") && !t.matches("a, button")) continue;
      const cx = Math.max(ro.left, rt.left) + w / 2, cy = Math.max(ro.top, rt.top) + h / 2;
      const top = document.elementFromPoint(cx, cy);
      if (!top || !(o.contains(top) || top === o)) continue; // the overlay isn't actually on top here
      issues.push(`OVERLAP ${name(o)}  covers  ${name(t)}  (${Math.round(w)}x${Math.round(h)}px)`);
    }
  }
  for (const e of all) {
    const s = getComputedStyle(e);
    if (!e.childNodes.length || ![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    if (s.overflowX === "visible" || s.textOverflow === "ellipsis" || s.webkitLineClamp !== "none" && s.webkitLineClamp) continue;
    if (e.scrollWidth > e.clientWidth + 2 && e.clientWidth > 0) issues.push(`CLIPPED ${name(e)} (${e.scrollWidth} > ${e.clientWidth})`);
  }
  // page-level horizontal overflow (sideways scrolling on phones)
  if (document.documentElement.scrollWidth > innerWidth + 2) {
    const wide = all.filter((e) => e.getBoundingClientRect().right > innerWidth + 2 && getComputedStyle(e).position !== "fixed" && !e.closest("[class*='scroll'], [class*='rail'], [class*='strip'], [class*='row'], .seg, [style*='overflow']"));
    issues.push(`H-OVERFLOW page ${document.documentElement.scrollWidth}px > ${innerWidth}px: ${wide.slice(0, 3).map(name).join(" | ")}`);
  }
  return [...new Set(issues)];
}

const b = await chromium.launch();
const out = new Map();
for (const w of WIDTHS) {
  const ctx = await b.newContext({ viewport: { width: w, height: 900 }, ...(w < 500 ? { isMobile: true, hasTouch: true } : {}) });
  const p = await ctx.newPage();
  await p.request.post(BASE + "/api/auth/login", { data: { password: PASSWORD }, headers: { Origin: BASE } });
  let routes = only.length ? only : pageRoutes().filter((r) => !r.includes("[") && !["/login", "/offline"].includes(r));
  if (!only.length) {
    await p.goto(BASE + "/watch/all", { waitUntil: "domcontentloaded" }).catch(() => {});
    const extra = await p.$$eval("main a[href^='/watch/'], main a[href^='/m/']", (as) => [...new Set(as.map((a) => a.getAttribute("href").split("#")[0]))].slice(0, 8)).catch(() => []);
    routes = [...routes, ...extra];
  }
  for (const r of routes) {
    try {
      await p.goto(BASE + r, { waitUntil: "networkidle", timeout: 20000 });
      await p.waitForTimeout(350);
      const record = (list, label) => {
        for (const i of list) {
          const k = i.replace(/\(\d+x\d+px\)|\(\d+ > \d+\)|\d+px > \d+px/g, "");
          const e = out.get(k) ?? { text: i, where: new Set() };
          e.where.add(`${w}:${r}${label}`);
          out.set(k, e);
        }
      };
      record(await p.evaluate(detect), "");
      // pages with layout switches (library, lists, collections): check every layout
      for (const label of ["Poster wall", "Big posters", "List", "Cards"]) {
        const btn = p.locator("main button", { hasText: new RegExp(`^\\W*${label}\\W*$`) }).first();
        if (!(await btn.count()) || !(await btn.isVisible())) continue;
        await btn.click();
        await p.waitForTimeout(300);
        record(await p.evaluate(detect), ` [${label}]`);
      }
    } catch (e) {
      out.set(`ERR ${r}`, { text: `ERROR ${r}: ${e.message.split("\n")[0]}`, where: new Set([String(w)]) });
    }
  }
  await ctx.close();
}
await b.close();
for (const { text, where } of out.values()) console.log(`${text}\n    at ${[...where].slice(0, 6).join(", ")}${where.size > 6 ? ` (+${where.size - 6})` : ""}`);
console.log(`\n${out.size} distinct issues`);
