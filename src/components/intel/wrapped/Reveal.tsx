"use client";
import { useEffect, useRef, useState } from "react";

/**
 * A Wrapped chapter that rises into view as you scroll. With reduced motion (or no
 * IntersectionObserver) it is simply there: the content never depends on the animation.
 */
export function Reveal({ children, className = "", id, label }: { children: React.ReactNode; className?: string; id?: string; label: string }) {
  const ref = useRef<HTMLElement>(null);
  const [state, setState] = useState<"static" | "wait" | "in">("static");
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const r = el.getBoundingClientRect();
    if (r.top < window.innerHeight * 0.9) return; // already on screen: no entrance
    setState("wait");
    const io = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting)) {
          setState("in");
          io.disconnect();
        }
      },
      { rootMargin: "0px 0px -12% 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <section ref={ref} id={id} aria-label={label} className={`wr-chapter ${className}${state === "wait" ? " wr-wait" : state === "in" ? " wr-in" : ""}`}>
      {children}
    </section>
  );
}
