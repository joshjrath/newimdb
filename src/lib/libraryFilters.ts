/**
 * The library remembers your filters: open Movies, TV, Anime or All Media with no filters in the
 * address and the last ones you used come back (middleware reads a cookie per shelf). Search text
 * and the page number aren't kept. When you take the last filter off, the address carries
 * `filters=none`, so "no filters" is a choice that is remembered too rather than undone.
 */
export const SAVED_FILTER_KEYS = ["status", "tag", "featured", "with", "genre", "imdb", "where", "sort", "dir", "kinds"] as const;
export const NO_FILTERS = "filters";
export const filterCookie = (cat: string) => `libf-${cat}`;

/** Add the "no filters" marker when none of the remembered filters is left. */
export function markEmpty(params: URLSearchParams): URLSearchParams {
  const has = SAVED_FILTER_KEYS.some((k) => params.get(k));
  if (has) params.delete(NO_FILTERS);
  else params.set(NO_FILTERS, "none");
  return params;
}

/** Just the remembered part of a query string. */
export function savedPart(params: URLSearchParams): string {
  const out = new URLSearchParams();
  for (const k of SAVED_FILTER_KEYS) {
    const v = params.get(k);
    if (v) out.set(k, v);
  }
  return out.toString();
}
