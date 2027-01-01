# Security advisory review checkpoint (Sprint 02)

Reviewed with `npm audit` against the locked dependency tree. No dependency was force-updated
and no major framework upgrade was made, as the sprint rules require.

| Package | Installed | Severity | Advisories | Fix offered | Decision |
|---|---|---|---|---|---|
| next | 15.5.x | moderate (via postcss) | inherits the postcss advisories below | next 16.x (semver **major**) | **Deferred.** Next 16 is a breaking upgrade (routing, caching and config changes); it needs its own planned migration and full regression run. |
| postcss (bundled by next) | ≤ 8.5.22 | high | GHSA-qx2v-qp2m-jg93 (XSS via unescaped `</style>` in stringify output), GHSA-6g55-p6wh-862q / GHSA-fxqj-rqcc-2cmp / GHSA-r28c-9q8g-f849 (source-map file disclosure via attacker-controlled `sourceMappingURL`) | only through next 16 | **Accepted, low exposure.** |

## Why the exposure is low here

- PostCSS runs only at **build time** on the app's own stylesheets (`src/app/*.css`), which are
  written by us. No user- or provider-supplied CSS is ever processed, and the production server
  does not run PostCSS at request time.
- The source-map advisories need attacker-controlled CSS comments; there is no path for CSS
  from outside the repository.
- The XSS advisory concerns CSS stringified into HTML `<style>` blocks from untrusted input;
  the app never builds styles from user text (inline `style` props carry numbers and tokens only).

## Follow-up

- Plan a dedicated "Next 16" sprint item: upgrade on a branch, run unit, e2e and the
  migration/restore suites, compare screenshots, then deploy with the usual checklist.
- Re-run `npm audit` at every deploy checkpoint. If an advisory appears that affects runtime
  request handling, it becomes a blocker for deployment.
