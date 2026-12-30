"use client";

import { useEffect, useState } from "react";

/** Phone-sized screen. False on the server and the first render, so markup always hydrates the same. */
export function useNarrow(query = "(max-width: 700px)") {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const m = window.matchMedia(query);
    setNarrow(m.matches);
    const on = () => setNarrow(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [query]);
  return narrow;
}
