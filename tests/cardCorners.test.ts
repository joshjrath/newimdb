import fs from "node:fs";
import { describe, expect, it } from "vitest";

// The quick-actions button owns the card's top-right corner; nothing else may sit there.
const card = fs.readFileSync("src/components/LibraryCard.tsx", "utf8");
const css = fs.readFileSync("src/app/system.css", "utf8");

describe("library card corners", () => {
  it("the New/Soon badge sits on the poster, not in the card's corner", () => {
    const cover = card.slice(card.indexOf('<div className="card-cover">'), card.indexOf("</div>", card.indexOf('<div className="card-cover">')));
    expect(cover).toMatch(/card-new-season/);
    expect(css).toMatch(/\.card \.card-cover \.card-new-season \{[^}]*left: 6px; right: auto;/);
  });
  it("titles keep clear of the button and long words wrap", () => {
    expect(css).toMatch(/\.card \.card-title, \.card:has\(\.card-new-season\) \.card-title \{ padding-right: 42px; \}/);
    expect(css).toMatch(/\.card \.card-title \{ overflow-wrap: anywhere;/);
  });
  it("list rows reserve the button's space at their end", () => {
    expect(css).toMatch(/\.library\.layout-list \.card \{ padding-right: 52px; \}/);
  });
});
