import { TYPE_TO_CATEGORY, type MediaType } from "@/lib/domain/types";

/** Where a saved filter opens: its shelf (or the kind's shelf for "type=…"), else All Media. */
export function savedFilterHref(query: string): string {
  const p = new URLSearchParams(query.replace(/^\?/, ""));
  let shelf = p.get("shelf");
  p.delete("shelf");
  const t = p.get("type") as MediaType | null;
  if (!shelf && t && TYPE_TO_CATEGORY[t]) {
    shelf = TYPE_TO_CATEGORY[t];
    p.delete("type");
  }
  if (!shelf || !/^[a-z]+$/.test(shelf)) shelf = "all";
  const qs = p.toString();
  return `/watch/${shelf}${qs ? `?${qs}` : ""}`;
}
