"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ImdbSlider } from "./ImdbSlider";

/** Library filter: only titles IMDb rates at least this (e.g. 7.5). Combines with every other filter. */
export function MinImdb({ value }: { value: number | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const go = (n: number) => {
    const next = new URLSearchParams(params.toString());
    next.delete("page");
    if (n > 0 && n <= 10) next.set("imdb", String(Math.round(n * 10) / 10));
    else next.delete("imdb");
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  };
  return <ImdbSlider value={value ?? 0} onChange={go} live={false} />;
}
