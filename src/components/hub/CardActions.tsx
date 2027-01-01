"use client";

import Link from "next/link";
import { useState } from "react";
import type { MediaType, WatchStatus } from "@/lib/domain/types";
import { Sheet } from "../ui/Sheet";
import { QuickEdit } from "./QuickEdit";

/** The ⋯ button on a library card: rate, set status and date, open or edit, without leaving the grid. */
export function CardActions({ m }: { m: { id: number; type: MediaType; title: string; version: number; href: string; review: { rating: number | null; status: WatchStatus | null; watchedOn: string | null; watchedIn: "theater" | "streaming" | null } } }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="card-more" aria-label={`Quick actions for ${m.title}`} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="currentColor">
          <circle cx="5" cy="12" r="2" />
          <circle cx="12" cy="12" r="2" />
          <circle cx="19" cy="12" r="2" />
        </svg>
      </button>
      {open && (
        <Sheet open={open} onClose={() => setOpen(false)} title={m.title}>
          <QuickEdit id={m.id} type={m.type} version={m.version} initial={m.review} />
          <div className="sheet-actions">
            <Link className="btn" href={m.href}>
              Open page
            </Link>
            <Link className="btn ghost" href={`/studio/${m.id}`}>
              Edit everything
            </Link>
          </div>
        </Sheet>
      )}
    </>
  );
}
