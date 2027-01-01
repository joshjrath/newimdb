"use client";

import { useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";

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


/** Phones: the rail folds into a top bar; this button opens the rest of it as a sheet. */
export function MenuButton({ variant }: { variant?: "tab" }) {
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
  // Both buttons (top bar and bottom bar) drive the same sheet through the body class.
  useEffect(() => {
    const sync = () => setOpen(document.body.classList.contains("nav-open"));
    const mo = new MutationObserver(sync);
    mo.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    return () => mo.disconnect();
  }, []);
  if (variant === "tab")
    return (
      <button type="button" className="tab-more" aria-expanded={open} aria-label={open ? "Close menu" : "More places"} onClick={() => setOpen((o) => !o)}>
        <svg className="ico" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M5 12h.01 M12 12h.01 M19 12h.01" strokeWidth="3" />
        </svg>
        More
      </button>
    );
  return (
    <>
      <button type="button" className="menu-btn" aria-label={open ? "Close menu" : "Open menu"} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span aria-hidden="true" />
      </button>
      {open && <div className="menu-scrim" onClick={() => setOpen(false)} aria-hidden="true" />}
    </>
  );
}
