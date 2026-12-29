"use client";

import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { filterCookie, NO_FILTERS, SAVED_FILTER_KEYS, savedPart } from "@/lib/libraryFilters";

/** Keeps this shelf's filters for next time (middleware puts them back when you return). */
export function RememberFilters({ shelf }: { shelf: string }) {
  const params = useSearchParams();
  useEffect(() => {
    const chose = params.get(NO_FILTERS) === "none" || SAVED_FILTER_KEYS.some((k) => params.get(k));
    if (!chose) return;
    const saved = savedPart(new URLSearchParams(params.toString()));
    const name = filterCookie(shelf);
    document.cookie = saved ? `${name}=${encodeURIComponent(saved)}; path=/; max-age=31536000; samesite=lax` : `${name}=; path=/; max-age=0; samesite=lax`;
  }, [params, shelf]);
  return null;
}
