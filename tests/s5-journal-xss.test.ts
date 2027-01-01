import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseJournal, plainText, safeHref } from "@/lib/s5/journal/markup";
import { JournalBody } from "@/components/s5/journal/JournalBody";

/** Stored-XSS suite: whatever is typed into an entry, the rendered HTML contains no live markup. */
const render = (body: string) => renderToStaticMarkup(createElement(JournalBody, { blocks: parseJournal(body) }));

const PAYLOADS = [
  `<script>alert(1)</script>`,
  `<img src=x onerror=alert(1)>`,
  `<svg onload=alert(1)><circle/></svg>`,
  `<svg><script>alert(1)</script></svg>`,
  `<a href="javascript:alert(1)">x</a>`,
  `[click](javascript:alert(1))`,
  `[click](JaVaScRiPt:alert(1))`,
  `[click](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)`,
  `[click](vbscript:msgbox(1))`,
  `[click](//evil.example/x)`,
  `[click](/api/eco)`,
  `[x](https://ok.example/" onmouseover="alert(1))`,
  `[x](https://ok.example/"><script>alert(1)</script>)`,
  `**<b onclick=alert(1)>bold</b>**`,
  `_<iframe src="javascript:alert(1)"></iframe>_`,
  `# <style>body{display:none}</style>`,
  `> <object data="data:text/html,<script>alert(1)</script>"></object>`,
  `- <math><mtext><table><mglyph><style><img src=x onerror=alert(1)>`,
  `"><svg/onload=alert(1)>`,
  `' onfocus='alert(1)' autofocus='`,
  `<div style="background:url(javascript:alert(1))">x</div>`,
  `[**[inner](javascript:alert(1))**](https://ok.example/)`,
  `&lt;script&gt;alert(1)&lt;/script&gt;`,
  `<!--<img src=x onerror=alert(1)>-->`,
  `<base href="https://evil.example/">`,
  `<form action="https://evil.example"><button>go</button></form>`,
];

describe("journal markup — stored XSS", () => {
  for (const p of PAYLOADS) {
    it(`neutralises ${JSON.stringify(p).slice(0, 60)}`, () => {
      const html = render(p);
      // No element other than the ones the renderer itself produces.
      const tags = [...html.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9-]*)/g)].map((m) => m[1].toLowerCase());
      for (const t of tags) expect(["div", "p", "h1", "h2", "h3", "blockquote", "ul", "ol", "li", "strong", "em", "a"]).toContain(t);
      // No event handler or style attribute, and every href is absolute http(s).
      expect(html).not.toMatch(/<[^>]+\son[a-z]+\s*=/i);
      expect(html).not.toMatch(/<[^>]+\sstyle\s*=/i);
      for (const m of html.matchAll(/href="([^"]*)"/g)) expect(m[1]).toMatch(/^https?:\/\//);
      expect(html).not.toMatch(/href="\s*(javascript|data|vbscript):/i);
      expect(html.toLowerCase()).not.toContain("<script");
      expect(html.toLowerCase()).not.toContain("<svg");
      expect(html.toLowerCase()).not.toContain("<iframe");
      expect(html.toLowerCase()).not.toContain("<img");
    });
  }

  it("keeps angle brackets as visible text (escaped), not markup", () => {
    const html = render("<b>not bold</b>");
    expect(html).toContain("&lt;b&gt;not bold&lt;/b&gt;");
  });

  it("only http(s) links survive; unsafe links keep their label as plain text", () => {
    expect(safeHref("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(safeHref("http://example.com")).toBe("http://example.com/");
    for (const u of ["javascript:alert(1)", "data:text/html,x", "//example.com", "/relative", "ftp://x.example", "https://", " javascript:alert(1)"]) expect(safeHref(u)).toBeNull();
    const html = render("[label](javascript:void)");
    expect(html).toBe(`<div class="jr-body"><p>label</p></div>`);
    const ok = render("[site](https://example.com/page)");
    expect(ok).toContain(`<a href="https://example.com/page" rel="noopener noreferrer nofollow" target="_blank">site</a>`);
  });

  it("attribute breaking inside a URL can't escape the href", () => {
    const html = render(`[x](https://ok.example/"onmouseover="alert(1))`);
    expect(html).not.toMatch(/"\s*onmouseover=/i);
    for (const m of html.matchAll(/href="([^"]*)"/g)) expect(m[1]).not.toContain('"');
  });

  it("supports the documented subset", () => {
    const blocks = parseJournal("# Title\n\nA **bold** and _italic_ and *also italic* line.\n\n- one\n- two\n\n1. first\n2. second\n\n> quoted");
    expect(blocks.map((b) => b.t)).toEqual(["h1", "p", "ul", "ol", "quote"]);
    const html = render("A **bold** and _italic_ word");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>italic</em>");
    expect(plainText("# T\n\n**b** [l](https://x.example)")).toBe("T\n\nb l");
  });

  it("deeply nested emphasis is bounded", () => {
    const deep = "**_**_**_**_**_x_**_**_**_**_**";
    expect(() => render(deep)).not.toThrow();
    expect(() => render("*".repeat(5000) + "x" + "_".repeat(5000))).not.toThrow();
  });
});
