"use client";

/**
 * Last resort, when the root layout itself failed: it replaces the whole document, so it carries
 * its own minimal styles (the app stylesheet may not have loaded).
 */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body className="ux-global" style={{ margin: 0, minHeight: "100dvh", background: "#09090b", color: "#f4f2ef", fontFamily: "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif" }}>
        <main data-page="error" role="alert" style={{ minHeight: "100dvh", display: "grid", placeItems: "center", padding: "32px 16px", boxSizing: "border-box" }}>
          <div style={{ width: "min(520px, 100%)", padding: "32px 28px", borderRadius: 22, background: "linear-gradient(160deg, rgba(255,255,255,.07), rgba(255,255,255,.02))", border: "1px solid rgba(255,255,255,.08)", boxSizing: "border-box" }}>
            <p style={{ font: "700 12px/1 ui-sans-serif, system-ui", letterSpacing: ".18em", textTransform: "uppercase", color: "#f2a79c", margin: "0 0 14px" }}>Specular couldn&apos;t start this page</p>
            <h1 style={{ fontFamily: "Georgia, serif", fontSize: 32, lineHeight: 1.1, margin: "0 0 10px", fontWeight: 600 }}>Something went wrong.</h1>
            <p style={{ color: "#c4c1bc", margin: "0 0 20px", lineHeight: 1.5 }}>Your library is safe: nothing was changed or lost. Try again, or reload the app.</p>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button onClick={reset} style={{ minHeight: 44, padding: "0 18px", borderRadius: 999, border: 0, background: "#f2a79c", color: "#101012", font: "700 15px ui-sans-serif, system-ui", cursor: "pointer" }}>Try again</button>
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
              <a href="/" style={{ minHeight: 44, padding: "0 18px", borderRadius: 999, border: "1px solid rgba(255,255,255,.14)", color: "#f4f2ef", font: "600 15px ui-sans-serif, system-ui", display: "inline-flex", alignItems: "center", textDecoration: "none" }}>Reload Home</a>
            </div>
            {error.digest && <p style={{ color: "#85827b", fontSize: 12, marginTop: 16 }}>Error code {error.digest}</p>}
          </div>
        </main>
      </body>
    </html>
  );
}
