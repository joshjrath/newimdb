# Design system (Sprint 01)

Source: `src/app/system.css` (loaded after `globals.css`), plus components in `src/components/ui/`.

## Tokens
- **Stage:** `--shell`, `--card`, `--glass`, `--glass-2`, `--glass-line`, `--ink`, `--ink2`, `--ink3`, `--dim`.
- **Semantic (never from artwork):** `--ok`, `--warn`, `--late`, `--info`, and the heatmap scale `--h-*`.
- **Accent:** `--accent = var(--art-accent, var(--cat))`, `--on-accent`. The category colour (Movies salmon, TV yellow, Anime lilac) is the fallback theme.
- **Type:** `--serif` (Fraunces) for titles and big numbers; `--ui` (Archivo) for working text. Scale: `--t-xs` … `--t-3xl`.
- **Spacing:** `--s-1` (4px) … `--s-12` (48px). **Radii:** `--r`, `--r-m`, `--r-s`, `--r-pill`. **Depth:** `--shadow-1`, `--shadow-2`, `--blur`.
- **Touch:** `--tap` (44px) minimum for coarse pointers.
- **Motion:** `--ease-out`, `--ease-in-out`. UI motion stays under 300ms. Hover motion is gated by `(hover: hover) and (pointer: fine)`. `prefers-reduced-motion` keeps fades and drops movement. The command palette opens without animation because it's used many times a day.

## Breakpoints
sm ≤ 600 · md ≤ 860 (phone layout: top bar + bottom bar) · lg ≤ 1200 · xl ≥ 1600.

## Adaptive artwork theming
`src/lib/palette.ts` (tested) works out a base and an accent from poster pixels. The accent is lightened until it reaches at least 4.5:1 contrast on the page background.

`ArtworkTheme` samples the poster in the browser (posters are same-origin through `/api/poster`). It caches the result via `/api/palette` in `artwork_palette`, a volatile table that is not part of personal data. It sets `--art-base`, `--art-accent` and `--art-on` on the nearest `[data-art]`. If sampling fails, the fallback theme stays.

## Components
- `Icon`
- `CommandPalette` + `SearchTrigger`
- `Sheet`: bottom sheet on phones, panel elsewhere, built on `<dialog>`
- `ArtworkTheme`
- `QuickEdit`: inline rating, status, date and where, with undo
- `CardActions`
- `ContinueCard`
- Data health panels: `MergeHistory`, `JobsPanel`, `SessionsPanel`

Existing components (buttons, chips, segmented controls, meters, toasts, the heatmap) are re-dressed through the tokens without changing their behaviour.
