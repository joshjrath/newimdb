import { createElement as h, Fragment, type ReactNode } from "react";
import type { JBlock, JInline } from "@/lib/s5/journal/markup";

/**
 * Renders a parsed journal entry as React elements. Every string goes through React's escaping;
 * links were restricted to http(s) by the parser. No HTML from an entry is ever injected.
 * (Plain createElement, no JSX, so the stored-XSS tests can render it directly.)
 */
function inline(c: JInline[]): ReactNode[] {
  return c.map((i, k) => {
    switch (i.t) {
      case "text": return h(Fragment, { key: k }, i.v);
      case "b": return h("strong", { key: k }, ...inline(i.c));
      case "i": return h("em", { key: k }, ...inline(i.c));
      case "a": return h("a", { key: k, href: i.href, rel: "noopener noreferrer nofollow", target: "_blank" }, ...inline(i.c));
    }
  });
}

export function JournalBody({ blocks, empty = "Nothing written yet." }: { blocks: JBlock[]; empty?: string }) {
  if (!blocks.length) return h("p", { className: "hint" }, empty);
  return h(
    "div",
    { className: "jr-body" },
    blocks.map((b, k) =>
      b.t === "ul" || b.t === "ol"
        ? h(b.t, { key: k }, b.items.map((it, n) => h("li", { key: n }, ...inline(it))))
        : h(b.t === "quote" ? "blockquote" : b.t, { key: k }, ...inline(b.c)),
    ),
  );
}
