"use client";

import { useEffect } from "react";

/**
 * Drag and drop on phones. Browsers don't turn touch into drag events, so every
 * `draggable` thing on the site (rankings, tier lists, lists, ties in the release rankings)
 * would be mouse-only. This bridges it once for all of them: hold an item for a moment, then
 * drag it. A copy follows your finger, the page scrolls when you reach the top or bottom edge,
 * and the usual dragstart / dragover / drop / dragend events fire, so each feature's own
 * drag code just works. A quick swipe still scrolls as normal.
 */
const HOLD_MS = 350;
const SLOP = 8;
const EDGE = 70;

export function TouchDrag() {
  useEffect(() => {
    if (!("ontouchstart" in window) || typeof DataTransfer === "undefined") return;
    let src: HTMLElement | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let active = false;
    let start = { x: 0, y: 0 };
    let last = { x: 0, y: 0 };
    let offset = { x: 0, y: 0 };
    let dt: DataTransfer | null = null;
    let ghost: HTMLElement | null = null;
    let over: Element | null = null;
    let accepted = false;
    let scroller = 0;

    const fire = (el: Element, type: string) => {
      const ev = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt ?? undefined, clientX: last.x, clientY: last.y });
      el.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    const place = () => {
      if (ghost) ghost.style.transform = `translate(${last.x - offset.x}px, ${last.y - offset.y}px) scale(1.03)`;
    };
    const overAt = () => {
      const el = document.elementFromPoint(last.x, last.y);
      if (!el) return;
      if (el !== over) {
        over = el;
        fire(el, "dragenter");
      }
      accepted = fire(el, "dragover");
    };
    // near the top or bottom of the screen, keep scrolling while you hold there
    const edgeScroll = () => {
      if (!active) return;
      const dy = last.y < EDGE ? -(EDGE - last.y) / 4 : last.y > window.innerHeight - EDGE ? (last.y - (window.innerHeight - EDGE)) / 4 : 0;
      if (dy) {
        window.scrollBy(0, dy);
        overAt();
      }
      scroller = requestAnimationFrame(edgeScroll);
    };
    const begin = () => {
      if (!src) return;
      active = true;
      dt = new DataTransfer();
      fire(src, "dragstart");
      const r = src.getBoundingClientRect();
      offset = { x: start.x - r.left, y: start.y - r.top };
      ghost = src.cloneNode(true) as HTMLElement;
      ghost.removeAttribute("id");
      Object.assign(ghost.style, {
        position: "fixed",
        left: "0",
        top: "0",
        width: `${r.width}px`,
        height: `${r.height}px`,
        margin: "0",
        zIndex: "200",
        pointerEvents: "none",
        opacity: "0.92",
        boxShadow: "0 18px 40px -10px rgba(0,0,0,.7)",
        transition: "none",
        animation: "none",
      });
      ghost.classList.add("touch-ghost");
      document.body.appendChild(ghost);
      document.body.classList.add("touch-dragging");
      place();
      navigator.vibrate?.(15);
      scroller = requestAnimationFrame(edgeScroll);
    };
    const reset = () => {
      if (timer) clearTimeout(timer);
      cancelAnimationFrame(scroller);
      ghost?.remove();
      document.body.classList.remove("touch-dragging");
      src = null;
      timer = null;
      active = false;
      ghost = null;
      over = null;
      accepted = false;
      dt = null;
    };

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return reset();
      const el = (e.target as Element | null)?.closest<HTMLElement>('[draggable="true"]');
      if (!el) return;
      src = el;
      start = last = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      timer = setTimeout(begin, HOLD_MS);
    };
    const onMove = (e: TouchEvent) => {
      if (!src) return;
      const t = e.touches[0];
      last = { x: t.clientX, y: t.clientY };
      if (!active) {
        // moved before the hold finished: it's a scroll, not a drag
        if (Math.hypot(last.x - start.x, last.y - start.y) > SLOP) reset();
        return;
      }
      e.preventDefault();
      place();
      overAt();
    };
    const onEnd = (e: TouchEvent) => {
      if (!src) return;
      if (!active) return reset();
      e.preventDefault();
      // the tap that ends a drag must not also follow a link or press a button
      const eat = (ev: Event) => {
        ev.preventDefault();
        ev.stopPropagation();
      };
      window.addEventListener("click", eat, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", eat, { capture: true }), 400);
      const from = src;
      if (over && accepted) fire(over, "drop");
      fire(from, "dragend");
      reset();
    };
    const onCancel = () => {
      if (src && active) fire(src, "dragend");
      reset();
    };
    const noMenu = (e: Event) => src && e.preventDefault();

    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchmove", onMove, { passive: false });
    document.addEventListener("touchend", onEnd, { passive: false });
    document.addEventListener("touchcancel", onCancel);
    document.addEventListener("contextmenu", noMenu);
    return () => {
      reset();
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", onCancel);
      document.removeEventListener("contextmenu", noMenu);
    };
  }, []);
  return null;
}
