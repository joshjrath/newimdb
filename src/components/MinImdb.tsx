"use client";

import { markEmpty } from "@/lib/libraryFilters";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useLayoutEffect, useRef } from "react";
import { ImdbSlider } from "./ImdbSlider";

/** Library filter: only titles IMDb rates at least this (e.g. 7.5). Combines with every other filter. */
export function MinImdb({ value }: { value: number | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const box = useRef<HTMLDivElement>(null);
  // Filtering hides the strips above the filters; keep the slider where it was on screen.
  const anchor = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (anchor.current == null || !box.current) return;
    const drift = box.current.getBoundingClientRect().top - anchor.current;
    anchor.current = null;
    if (Math.abs(drift) > 1) window.scrollBy({ top: drift, behavior: "instant" as ScrollBehavior });
  }, [value]);
  const go = (n: number) => {
    const next = new URLSearchParams(params.toString());
    next.delete("page");
    if (n > 0 && n <= 10) next.set("imdb", String(Math.round(n * 10) / 10));
    else next.delete("imdb");
    anchor.current = box.current?.getBoundingClientRect().top ?? null;
    router.replace(`${pathname}?${(pathname.startsWith("/watch/") ? markEmpty(next) : next).toString()}`, { scroll: false });
  };
  return (
    <div ref={box} className="min-imdb-wrap">
      <ImdbSlider value={value ?? 0} onChange={go} live={false} />
    </div>
  );
}
