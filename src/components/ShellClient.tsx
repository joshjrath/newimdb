"use client";

import { useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";

export function SignOutButton() {
  return (
    <button
      type="button"
      onClick={async () => {
        await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
        window.location.href = "/login";
      }}
    >
      Sign out
    </button>
  );
}


/** Phones: the rail folds into a top bar; this button opens the rest of it as a sheet. */
export function MenuButton() {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  const qs = useSearchParams();
  useEffect(() => setOpen(false), [path, qs]);
  useEffect(() => {
    document.body.classList.toggle("nav-open", open);
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  return (
    <>
      <button type="button" className="menu-btn" aria-label={open ? "Close menu" : "Open menu"} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span aria-hidden="true" />
      </button>
      {open && <div className="menu-scrim" onClick={() => setOpen(false)} aria-hidden="true" />}
    </>
  );
}
