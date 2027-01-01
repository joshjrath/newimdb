// Regenerates the app icons from public/icons/icon.svg (run from the repo root: node scripts/device/make-icons.mjs).
import sharp from "sharp";
import fs from "node:fs";
const svg = fs.readFileSync("public/icons/icon.svg");
const out = [
  ["public/icons/icon-192.png", 192, 0],
  ["public/icons/icon-512.png", 512, 0],
  ["public/icons/maskable-512.png", 512, 0.1], // content kept inside the 80% safe zone
  ["public/icons/apple-touch-icon.png", 180, 0], // iOS rounds the corners itself: keep it square, no transparency
  ["src/app/apple-icon.png", 180, 0],
  ["src/app/icon.png", 192, 0],
];
for (const [file, size, pad] of out) {
  const inner = Math.round(size * (1 - pad * 2));
  const img = await sharp(svg).resize(inner, inner).png().toBuffer();
  await sharp({ create: { width: size, height: size, channels: 3, background: "#09090b" } }).composite([{ input: img, gravity: "center" }]).png().toFile(file);
  console.log(file, size);
}
