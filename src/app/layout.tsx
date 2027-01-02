import type { Metadata, Viewport } from "next";
import "@fontsource-variable/bricolage-grotesque/opsz.css";
import "@fontsource/archivo/400.css";
import "@fontsource/archivo/500.css";
import "@fontsource/archivo/600.css";
import "@fontsource/archivo/700.css";
import "@fontsource-variable/fraunces/full.css";
import "./globals.css";
import "./system.css";
import "./eco-hub.css";
import "./eco-plan.css";
import "./eco-social.css";
import "./intel-assistant.css";
import "./intel-taste.css";
import "./intel-life.css";
import "./intel-visual.css";
import "./area-recovery.css";
import "./area-anime.css";
import "./area-depth.css";
import "./area-memory.css";
import "./area-device.css";
import "./area-bridge.css";
import "./area-home.css";
import "./area-track.css";
import "./area5-ux.css";
import "./area5-data.css";
import "./area5-journal.css";
import "./area5-play.css";
import "./area5-history.css";
import "./area5-bridge.css";
import "./area5-sync.css";
import { ToastProvider } from "@/components/Toasts";
import { VoiceHost } from "@/components/voice/VoiceRecorder";

// Everything is private and per-request; nothing is ever statically generated.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { default: "Watch · Specular", template: "%s · Specular" },
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
  referrer: "no-referrer",
  // Installed on iPhone/iPad (Share → Add to Home Screen): full-screen, own name, dark status bar.
  appleWebApp: { capable: true, title: "Specular", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#09090b", colorScheme: "dark" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a className="skip-link" href="#main">Skip to content</a>
        <ToastProvider>
          {children}
          <VoiceHost />
        </ToastProvider>
      </body>
    </html>
  );
}
