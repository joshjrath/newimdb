import type { MetadataRoute } from "next";

/**
 * Web app manifest (Next links it automatically). Installing from Safari uses "Share → Add to Home
 * Screen"; iOS then opens the app standalone (no browser chrome) at start_url.
 * Contains no personal data: browsers fetch it without cookies.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Specular Watch",
    short_name: "Specular",
    description: "Your private entertainment tracker.",
    start_url: "/?source=pwa",
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: "#09090b",
    theme_color: "#09090b",
    categories: ["entertainment", "lifestyle"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      { src: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
    shortcuts: [
      { name: "Quick capture", short_name: "Capture", url: "/?capture=1&source=shortcut", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
      { name: "Up next", short_name: "Queue", url: "/queue?source=shortcut" },
      { name: "Search", short_name: "Search", url: "/search?source=shortcut" },
      { name: "Offline", short_name: "Offline", url: "/offline" },
    ],
  };
}
