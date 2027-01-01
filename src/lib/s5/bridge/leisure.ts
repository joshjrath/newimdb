/**
 * STUB created by the Sprint 05 history area so the Assistant can ask for approved leisure time.
 * The BRIDGE area owns this file and replaces it with the real implementation (leisure windows
 * approved in Ash HQ, honouring connection scopes: a revoked scope must return no windows).
 * Until then: no windows, so nothing is ever assumed about your free time.
 */
export function activeLeisureWindows(now?: Date): { start: string; end: string; minutes: number; tz: string; source: string }[] {
  void now;
  return [];
}
