/**
 * Journal text format: a deliberately small, safe Markdown subset. The stored text is plain text;
 * it is parsed into a tree of blocks and inlines and rendered as React elements (which escape
 * every string). No HTML from an entry is ever interpreted or injected.
 *
 *   # Heading / ## Sub / ### Minor      paragraphs separated by a blank line
 *   - item / * item                     1. item (ordered)
 *   > quote                             **bold**  _italic_ or *italic*
 *   [label](https://…)                  links: http and https only; anything else stays plain text
 *
 * The same rules as the Personal Wiki's markup (headings, lists, quotes, bold, italic, http(s)
 * links), without wiki-only features (entity links, spoilers, code) — a journal entry links to
 * records through its structured links instead.
 */

export type JInline =
  | { t: "text"; v: string }
  | { t: "b" | "i"; c: JInline[] }
  | { t: "a"; href: string; c: JInline[] };
export type JBlock =
  | { t: "h1" | "h2" | "h3" | "p" | "quote"; c: JInline[] }
  | { t: "ul" | "ol"; items: JInline[][] };

/** Only absolute http(s) URLs with a host; returns a normalised href or null. */
export function safeHref(raw: string): string | null {
  const s = raw.trim();
  if (!/^https?:\/\//i.test(s)) return null;
  try {
    const u = new URL(s);
    if ((u.protocol !== "http:" && u.protocol !== "https:") || !u.hostname) return null;
    return u.toString();
  } catch {
    return null;
  }
}

const MAX_DEPTH = 3;

export function parseInline(s: string, depth = 0): JInline[] {
  const out: JInline[] = [];
  if (depth > MAX_DEPTH) return s ? [{ t: "text", v: s }] : [];
  // [label](url) | **bold** | _italic_ | *italic*
  const re = /\[([^\]\n]{1,300})\]\(([^)\s]{1,2000})\)|\*\*([^*\n]+?)\*\*|(?<![\p{L}\p{N}_])_([^_\n]+?)_(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}*])\*([^*\n]+?)\*(?![\p{L}\p{N}*])/gu;
  let last = 0;
  const text = (v: string) => {
    if (!v) return;
    const prev = out[out.length - 1];
    if (prev && prev.t === "text") prev.v += v;
    else out.push({ t: "text", v });
  };
  for (let m: RegExpExecArray | null; (m = re.exec(s)); ) {
    if (m.index > last) text(s.slice(last, m.index));
    if (m[1] !== undefined) {
      const href = safeHref(m[2]);
      // An unsafe or malformed link keeps its label as text; the address itself is dropped.
      if (href) out.push({ t: "a", href, c: parseInline(m[1], depth + 1).filter((x) => x.t !== "a") });
      else text(m[1]);
    } else if (m[3] !== undefined) out.push({ t: "b", c: parseInline(m[3], depth + 1) });
    else if (m[4] !== undefined) out.push({ t: "i", c: parseInline(m[4], depth + 1) });
    else if (m[5] !== undefined) out.push({ t: "i", c: parseInline(m[5], depth + 1) });
    last = re.lastIndex;
  }
  if (last < s.length) text(s.slice(last));
  return out;
}

export function parseJournal(body: string): JBlock[] {
  const blocks: JBlock[] = [];
  let para: string[] = [];
  let list: { t: "ul" | "ol"; items: JInline[][] } | null = null;
  const flushPara = () => {
    if (para.length) blocks.push({ t: "p", c: parseInline(para.join(" ")) });
    para = [];
  };
  const flushList = () => {
    if (list) blocks.push(list);
    list = null;
  };
  for (const raw of body.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trimEnd();
    if (!line.trim()) { flushPara(); flushList(); continue; }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) { flushPara(); flushList(); blocks.push({ t: (["h1", "h2", "h3"] as const)[h[1].length - 1], c: parseInline(h[2]) }); continue; }
    const ul = /^\s*[-*]\s+(.*)$/.exec(line);
    const ol = ul ? null : /^\s*\d{1,4}[.)]\s+(.*)$/.exec(line);
    if (ul || ol) {
      flushPara();
      const t = ul ? "ul" : "ol";
      if (list && list.t !== t) flushList();
      (list ??= { t, items: [] }).items.push(parseInline((ul ?? ol)![1]));
      continue;
    }
    const q = /^>\s?(.*)$/.exec(line);
    if (q) { flushPara(); flushList(); blocks.push({ t: "quote", c: parseInline(q[1]) }); continue; }
    flushList();
    para.push(line.trim());
  }
  flushPara();
  flushList();
  return blocks;
}

const inlineText = (c: JInline[]): string => c.map((i) => (i.t === "text" ? i.v : inlineText(i.c))).join("");

/** The entry as plain text (for search snippets, excerpt suggestions and previews). */
export function plainText(body: string): string {
  return parseJournal(body)
    .map((b) => ("items" in b ? b.items.map(inlineText).join("\n") : inlineText(b.c)))
    .join("\n\n");
}
