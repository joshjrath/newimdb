import { describe, expect, it } from "vitest";
import { safeNextPath } from "@/lib/safeRedirect";
import { clientAddress, loginThrottled, recordFailedLogin, clearFailedLogins } from "@/lib/auth";

describe("sign-in redirect", () => {
  it("allows paths on this site", () => {
    expect(safeNextPath("/watch/movies")).toBe("/watch/movies");
    expect(safeNextPath("/lists/3?sort=rating#top")).toBe("/lists/3?sort=rating#top");
    expect(safeNextPath(undefined)).toBe("/");
  });
  it.each([
    "/\\evil.example", "//evil.example", "/\\/evil.example", "https://evil.example", "javascript:alert(1)",
    "/%5Cevil.example".replace("%5C", "\\"), "\\\\evil.example", "/\tevil", " /x", "evil", "/\u0000x",
  ])("rejects %j", (bad) => expect(safeNextPath(bad)).toBe("/"));
});

describe("login throttle", () => {
  it("uses the proxy-added address, not the one a client sends", () => {
    expect(clientAddress(new Headers({ "x-forwarded-for": "1.2.3.4, 10.0.0.9" }))).toBe("10.0.0.9");
    expect(clientAddress(new Headers({}))).toBe("local");
  });
  it("blocks everyone after many failures from rotating addresses", () => {
    for (let i = 0; i < 40; i++) recordFailedLogin(`10.9.0.${i}`);
    expect(loginThrottled("10.9.9.9")).toBe(true);
    for (let i = 0; i < 40; i++) clearFailedLogins(`10.9.0.${i}`);
  });
});
