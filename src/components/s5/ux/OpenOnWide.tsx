"use client";
import { useEffect, useRef } from "react";

/**
 * A <details> whose initial state depends on the screen: e.g. the Universe map starts open on a
 * desktop and closed on a phone, where the list/timeline view is open instead. Decided once after
 * mount; the person's own toggling wins from then on.
 */
export function OpenOnWide({ children, className, wide = true, narrow = false, minWidth = 861 }: { children: React.ReactNode; className?: string; wide?: boolean; narrow?: boolean; minWidth?: number }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const isWide = window.matchMedia(`(min-width: ${minWidth}px)`).matches;
    if (ref.current) ref.current.open = isWide ? wide : narrow;
  }, [wide, narrow, minWidth]);
  return (
    <details ref={ref} className={className} open={wide && narrow ? true : undefined}>
      {children}
    </details>
  );
}
