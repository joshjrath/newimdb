"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

/**
 * The library's filter chips. On a computer they sit in the page as before;
 * on a phone they fold behind one "Filters" button and open as a sheet, so the
 * titles start near the top of the screen. The sheet stays open while you tap
 * several filters (each one reloads the list behind it).
 */
export function FilterSheet({ active, total, children }: { active: number; total: number; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    document.body.classList.toggle("sheet-open", open);
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.classList.remove("sheet-open");
    };
  }, [open]);
  return (
    <>
      <button type="button" className="btn filter-open" aria-expanded={open} onClick={() => setOpen(true)}>
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M4 6h16M7 12h10M10 18h4" /></svg>
        Filters{active > 0 && <span className="filter-n">{active}</span>}
      </button>
      {open && <div className="fsheet-bg" onClick={() => setOpen(false)} aria-hidden="true" />}
      <div className={`fsheet${open ? " open" : ""}`} role={open ? "dialog" : undefined} aria-label={open ? "Filters" : undefined}>
        <div className="fsheet-head">
          <b>Filters</b>
          <button type="button" className="btn small primary" onClick={() => setOpen(false)}>Show {total}</button>
        </div>
        <div className="fsheet-body">{children}</div>
      </div>
    </>
  );
}
