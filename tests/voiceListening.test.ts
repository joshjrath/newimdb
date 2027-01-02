import fs from "node:fs";
import { describe, expect, it } from "vitest";

// Website-wide rule: a voice recording only ends when the owner presses Stop.
const rec = fs.readFileSync("src/components/voice/VoiceRecorder.tsx", "utf8");
const layout = fs.readFileSync("src/app/layout.tsx", "utf8");
const shell = fs.readFileSync("src/components/Shell.tsx", "utf8");

describe("voice keeps listening until you stop it", () => {
  it("the recorder lives in the root layout, so moving between pages doesn't end it", () => {
    expect(layout).toMatch(/<VoiceHost \/>/);
    expect(shell).not.toMatch(/<VoiceHost/);
  });
  it("closing the sheet while recording keeps the recorder mounted (the Recording pill)", () => {
    expect(rec).toMatch(/\(open \|\| live\) && <Recorder/);
    expect(rec).toMatch(/vc-live-pill/);
  });
  it("restarts recognition whenever the browser ends it, with a fresh recogniser if a restart fails", () => {
    expect(rec).toMatch(/r\.onend = \(\) =>/);
    expect(rec).toMatch(/catch \{\s*listen\(\);\s*\}/);
    expect(rec).toMatch(/if \(pending\) commit\(pending\)/); // words mid-recognition are kept
  });
});
