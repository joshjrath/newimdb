"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { deptForPath, subPageActive, MORE_GROUPS, ICONS, type DeptKey } from "@/lib/nav";
import { Icon } from "./ui/Icon";
import { openPalette } from "./ui/CommandPalette";

export function SignOutButton() {
  return (
    <button
      type="button"
      onClick={async () => {
        // Offline copies and cached app files leave this device on sign-out (unsent captures stay).
        await import("@/lib/s4/device/client/library").then((m) => m.clearDeviceData()).catch(() => {});
        await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
        window.location.href = "/login";
      }}
    >
      Sign out
    </button>
  );
}

export interface NavDept { key: DeptKey; label: string; href: string; icon: string; pages: { label: string; href: string; group?: string }[] }
export interface NavKind { key: string; label: string; href: string; n: number }

/** Sub-pages grouped by their `group` label, in first-seen order (no group = one untitled group). */
function grouped(pages: NavDept["pages"]) {
  const out: { group: string | null; pages: NavDept["pages"] }[] = [];
  for (const p of pages) {
    const g = p.group ?? null;
    const last = out.find((x) => x.group === g);
    if (last) last.pages.push(p);
    else out.push({ group: g, pages: [p] });
  }
  return out;
}

/**
 * The desktop/tablet rail: ten departments; the current department's pages open beneath it
 * (contextual, so the rail never grows a link per feature). Current page from the URL.
 */
export function RailNav({ depts, kinds, total, fallback }: { depts: NavDept[]; kinds: NavKind[]; total: number; fallback: DeptKey }) {
  const path = usePathname() ?? "/";
  // Pages outside every department (rare) keep the department the page itself named.
  const found = deptForPath(path);
  const here = found === "home" && path !== "/" && path !== "/notifications" ? fallback : found;
  const main = depts.filter((d) => d.key !== "studio");
  const studio = depts.find((d) => d.key === "studio");
  const sub = (d: NavDept) => {
    const hrefs = d.pages.map((p) => p.href);
    const pages = d.pages.filter((p) => p.href !== d.href || d.key === "studio");
    if (!pages.length) return null;
    return (
      <div className="dept-sub dept-sub-pages" role="group" aria-label={`${d.label} pages`}>
        {grouped(pages).map((g, i) => (
          <div key={g.group ?? i} className="dept-sub-group">
            {g.group && grouped(pages).length > 1 && <span className="dept-sub-h">{g.group}</span>}
            {g.pages.map((p) => (
              <Link key={p.href} href={p.href} aria-current={subPageActive(path, p.href, hrefs) ? "page" : undefined}>
                {p.label}
              </Link>
            ))}
          </div>
        ))}
      </div>
    );
  };
  return (
    <>
      <nav className="dept-nav" aria-label="Main">
        {main.map((d) => (
          <div key={d.key} className="dept-group">
            <Link className={`dept dept-${d.key}`} href={d.href} aria-current={here === d.key ? (path === d.href ? "page" : "true") : undefined}>
              <Icon d={d.icon} />
              <span>{d.label}</span>
              {d.key === "library" && <span className="n">{total}</span>}
            </Link>
            {here === d.key && d.key === "library" && (
              <div className="dept-sub" role="group" aria-label="Library by kind">
                {kinds.map((c) => (
                  <Link key={c.key} className={`cat-${c.key}`} href={c.href} aria-current={path === c.href || path.startsWith(c.href + "/") ? "page" : undefined}>
                    <span className="dot" aria-hidden="true" />
                    {c.label}
                    <span className="n">{c.n}</span>
                  </Link>
                ))}
              </div>
            )}
            {here === d.key && sub(d)}
          </div>
        ))}
      </nav>
      {studio && (
        <nav className="dept-nav dept-nav-studio" aria-label="Studio">
          <div className="dept-group">
            <Link className="dept dept-studio" href={studio.href} aria-current={here === "studio" ? (path === studio.href ? "page" : "true") : undefined}>
              <Icon d={studio.icon} />
              <span>{studio.label}</span>
            </Link>
            {here === "studio" && sub(studio)}
          </div>
        </nav>
      )}
    </>
  );
}

/**
 * Phones (and iPad portrait): a five-item tab bar — Home, Library, Capture, Discover, More.
 * Capture is docked here instead of floating over content; Search lives in the top bar.
 */
export function TabBar({ depts, kinds }: { depts: NavDept[]; kinds: NavKind[] }) {
  const path = usePathname() ?? "/";
  const here = deptForPath(path);
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [path]);
  const inMore = !["home", "library", "discover"].includes(here);
  return (
    <>
      <nav className="tabbar" aria-label="Quick">
        <Link href="/" aria-current={here === "home" ? "page" : undefined}>
          <Icon d={ICONS.home} size={22} />
          Home
        </Link>
        <Link href="/watch/all" aria-current={here === "library" ? "page" : undefined}>
          <Icon d={ICONS.library} size={22} />
          Library
        </Link>
        <button type="button" className="tab-capture" aria-haspopup="dialog" aria-label="Quick capture: log something" onClick={() => window.dispatchEvent(new Event("specular:capture"))}>
          <span className="tab-capture-disc" aria-hidden="true">
            <Icon d={ICONS.capture} size={24} />
          </span>
          Capture
        </button>
        <Link href="/recommended" aria-current={here === "discover" ? "page" : undefined}>
          <Icon d={ICONS.discover} size={22} />
          Discover
        </Link>
        <button type="button" className="tab-more" aria-haspopup="dialog" aria-expanded={open} data-here={inMore ? "true" : undefined} onClick={() => setOpen(true)}>
          <svg className="ico" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <path d="M5 12h.01 M12 12h.01 M19 12h.01" strokeWidth="3" />
          </svg>
          More
        </button>
      </nav>
      <MoreSheet open={open} onClose={() => setOpen(false)} depts={depts} kinds={kinds} path={path} />
    </>
  );
}

/** Every department and its pages, grouped, in one scrollable sheet (nothing off-screen). */
function MoreSheet({ open, onClose, depts, kinds, path }: { open: boolean; onClose: () => void; depts: NavDept[]; kinds: NavKind[]; path: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  const here = deptForPath(path);
  const order = MORE_GROUPS.map((k) => depts.find((d) => d.key === k)).filter((d): d is NavDept => !!d);
  return (
    <dialog ref={ref} className="sheet more-sheet" aria-label="All places" onClose={onClose} onClick={(e) => e.target === ref.current && onClose()}>
      <div className="sheet-body">
        <div className="sheet-grip" aria-hidden="true" />
        <header className="sheet-head">
          <h2>Everything</h2>
          <button type="button" className="btn small ghost" onClick={() => (onClose(), setTimeout(openPalette, 50))}>
            <Icon d={ICONS.search} size={16} /> Search
          </button>
          <button type="button" className="btn small ghost" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        <div className="more-groups">
          {order.map((d) => {
            const hrefs = d.pages.map((p) => p.href);
            return (
              <section key={d.key} className={`more-group${here === d.key ? " is-here" : ""}`} aria-labelledby={`more-${d.key}`}>
                <h3 id={`more-${d.key}`}>
                  <Link href={d.href} onClick={onClose}>
                    <Icon d={d.icon} size={16} />
                    {d.label}
                  </Link>
                </h3>
                <div className="more-chips">
                  {d.key === "library" &&
                    kinds.map((k) => (
                      <Link key={k.key} className={`more-chip cat-${k.key}`} href={k.href} onClick={onClose} aria-current={path === k.href ? "page" : undefined}>
                        <span className="dot" aria-hidden="true" />
                        {k.label}
                        <span className="n">{k.n}</span>
                      </Link>
                    ))}
                  {d.pages
                    .filter((p) => !(d.key === "library" && p.href === "/watch/all"))
                    .map((p) => (
                      <Link key={p.href} className="more-chip" href={p.href} onClick={onClose} aria-current={subPageActive(path, p.href, hrefs) ? "page" : undefined}>
                        {p.label}
                      </Link>
                    ))}
                </div>
              </section>
            );
          })}
        </div>
        <div className="more-foot">
          <span className="pulse" aria-hidden="true" /> Private · only you
          <SignOutButton />
        </div>
      </div>
    </dialog>
  );
}

/**
 * Page-wide behaviour of the shell:
 *  - `body.kb-open` while the on-screen keyboard is up (visualViewport shrinks), so floating and
 *    fixed controls step aside and the focused field scrolls into view above the keyboard;
 *  - horizontal rails get edge fades and, on pointer devices, previous/next buttons (ScrollHints).
 */
export function ShellEffects() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const base = { h: window.innerHeight };
    const onResize = () => {
      const kb = base.h - vv.height > 140 && window.matchMedia("(pointer: coarse)").matches;
      document.body.classList.toggle("kb-open", kb);
      document.documentElement.style.setProperty("--kb-inset", kb ? `${Math.round(base.h - vv.height - vv.offsetTop)}px` : "0px");
      if (kb) {
        const el = document.activeElement as HTMLElement | null;
        if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) {
          const r = el.getBoundingClientRect();
          if (r.bottom > vv.height - 12 || r.top < 0) el.scrollIntoView({ block: "center", behavior: "smooth" });
        }
      }
    };
    const onOrient = () => setTimeout(() => ((base.h = window.innerHeight), onResize()), 300);
    vv.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onOrient);
    return () => {
      vv.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onOrient);
    };
  }, []);
  return <ScrollHints />;
}

/** Horizontal rails across the app (one behaviour for all of them). */
export const HSCROLL_SELECTOR = [
  ".rail-scroll", ".an-row", ".cap-strip", ".pick-shelf-row", ".col-shelf-row", ".vol-shelf", ".now-row", ".rec-row", ".rewatch-most",
  ".top-wall", ".hype-list", ".dh-strip", ".cine-scroll", ".ln-scroll", ".dp-bracket", "[data-hscroll]",
].join(",");

/**
 * Marks every horizontal rail with `data-hs` ("start" | "middle" | "end" | "none") so CSS fades the
 * edge(s) that have more content, and shows one pair of previous/next buttons over the rail under
 * the pointer (mouse/trackpad only; touch scrolls natively and sees the next card peeking in).
 * Nothing is inserted into the rails themselves.
 */
function ScrollHints() {
  const [hover, setHover] = useState<{ el: HTMLElement; rect: DOMRect; at: string } | null>(null);
  useEffect(() => {
    const state = (el: HTMLElement) => {
      const max = el.scrollWidth - el.clientWidth;
      const at = max <= 2 ? "none" : el.scrollLeft <= 2 ? "start" : el.scrollLeft >= max - 2 ? "end" : "middle";
      if (el.dataset.hs !== at) el.dataset.hs = at;
      return at;
    };
    const seen = new WeakSet<HTMLElement>();
    const ro = new ResizeObserver((entries) => entries.forEach((e) => state(e.target as HTMLElement)));
    const scan = () => {
      document.querySelectorAll<HTMLElement>(HSCROLL_SELECTOR).forEach((el) => {
        if (seen.has(el)) return state(el);
        seen.add(el);
        state(el);
        ro.observe(el);
        el.addEventListener("scroll", () => {
          const at = state(el);
          setHover((h) => (h && h.el === el ? { ...h, at } : h));
        }, { passive: true });
      });
    };
    scan();
    let t: ReturnType<typeof setTimeout> | null = null;
    const mo = new MutationObserver(() => {
      if (t) return;
      t = setTimeout(() => ((t = null), scan()), 150);
    });
    mo.observe(document.getElementById("main") ?? document.body, { childList: true, subtree: true });
    const fine = window.matchMedia("(hover: hover) and (pointer: fine)");
    const onOver = (e: PointerEvent) => {
      if (!fine.matches) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest(".hs-btns")) return;
      const el = target?.closest<HTMLElement>(HSCROLL_SELECTOR) ?? null;
      if (!el) return setHover(null);
      const at = state(el);
      if (at === "none") return setHover(null);
      setHover((h) => (h && h.el === el ? { ...h, rect: el.getBoundingClientRect(), at } : { el, rect: el.getBoundingClientRect(), at }));
    };
    const onScroll = () => setHover(null);
    document.addEventListener("pointerover", onOver);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
      if (t) clearTimeout(t);
      document.removeEventListener("pointerover", onOver);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);
  if (!hover) return null;
  const { el, rect, at } = hover;
  const step = (dir: 1 | -1) => el.scrollBy({ left: dir * Math.max(200, el.clientWidth * 0.8), behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  const top = rect.top + Math.min(rect.height, 260) / 2 - 20;
  return (
    <div className="hs-btns" aria-hidden="true">
      {at !== "start" && (
        <button type="button" tabIndex={-1} className="hs-btn hs-prev" style={{ top, left: Math.max(4, rect.left - 6) }} onClick={() => step(-1)}>
          <Icon d="M15 5l-7 7 7 7" size={18} />
        </button>
      )}
      {at !== "end" && (
        <button type="button" tabIndex={-1} className="hs-btn hs-next" style={{ top, left: Math.min(window.innerWidth - 44, rect.right - 34) }} onClick={() => step(1)}>
          <Icon d="M9 5l7 7-7 7" size={18} />
        </button>
      )}
    </div>
  );
}
