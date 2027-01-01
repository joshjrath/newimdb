import Link from "next/link";
import { Fragment } from "react";
import type { Block, Inline } from "@/lib/s4/memory/wiki";

/** Renders parsed wiki markup as React elements. No HTML from a note is ever injected. */
function InlineView({ c }: { c: Inline[] }) {
  return (
    <>
      {c.map((i, k) => {
        switch (i.t) {
          case "text": return <Fragment key={k}>{i.v}</Fragment>;
          case "b": return <strong key={k}>{i.v}</strong>;
          case "i": return <em key={k}>{i.v}</em>;
          case "code": return <code key={k}>{i.v}</code>;
          case "spoiler": return <details key={k} className="wk-spoiler"><summary>Your spoiler — show</summary>{i.v}</details>;
          case "url": return <a key={k} href={i.href} rel="noopener noreferrer nofollow" target="_blank">{i.label}</a>;
          case "link":
            return i.href ? <Link key={k} href={i.href} className={`wk-link wk-${i.subject}`}>{i.label}</Link> : <span key={k} className={`wk-link wk-missing`} title={i.missing ? "This link points at nothing (it may have been deleted)." : "Hidden by the Spoiler Shield"}>{i.label}</span>;
        }
      })}
    </>
  );
}

export function WikiBlocks({ blocks }: { blocks: Block[] }) {
  if (!blocks.length) return <p className="sub">This note is empty.</p>;
  return (
    <div className="wk-body">
      {blocks.map((b, k) => {
        if (b.t === "ul") return <ul key={k}>{b.items.map((it, j) => <li key={j}><InlineView c={it} /></li>)}</ul>;
        const Tag = b.t === "quote" ? "blockquote" : b.t;
        return <Tag key={k}><InlineView c={b.c} /></Tag>;
      })}
    </div>
  );
}
