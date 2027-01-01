type Env = Record<string, string | undefined>;
import { IMPORT_SOURCES, type ImportSource, type SourceStatus } from "./types";
import { SOURCE_INFO } from "./parsers";

/** Honest status per source. Only Steam has a live option, and only when both settings exist. */
export function sourceStatuses(env: Env = process.env): { source: ImportSource; label: string; status: SourceStatus; detail: string; file: string; how: string; kinds: string }[] {
  return IMPORT_SOURCES.map((s) => {
    const info = SOURCE_INFO[s];
    if (s === "steam") {
      const live = Boolean(env.STEAM_API_KEY && env.STEAM_ID);
      return { source: s, ...info, status: live ? "live" : "unconfigured", detail: live ? "Steam Web API configured: can fetch your owned games, or upload a file." : "Live sync not configured (STEAM_API_KEY and STEAM_ID). File upload works." };
    }
    return { source: s, ...info, status: "file", detail: "File import: upload the export; nothing is fetched." };
  });
}

/**
 * Live Steam fetch (documented Web API). Only when configured; the key stays server-side and is
 * never logged or returned. Returns the raw JSON text for the same parser as a file upload.
 */
export async function fetchSteamOwnedGames(env: Env = process.env, fetchImpl: typeof fetch = fetch): Promise<string> {
  const key = env.STEAM_API_KEY, id = env.STEAM_ID;
  if (!key || !id) throw Object.assign(new Error("Steam live sync isn't configured (STEAM_API_KEY and STEAM_ID)."), { status: 400 });
  if (!/^\d{17}$/.test(id)) throw Object.assign(new Error("STEAM_ID must be a 64-bit SteamID (17 digits)."), { status: 400 });
  const url = `https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/?key=${encodeURIComponent(key)}&steamid=${id}&include_appinfo=1&format=json`;
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(15_000), redirect: "error" });
  if (!res.ok) throw Object.assign(new Error(`Steam is unavailable right now (HTTP ${res.status}). Nothing was changed.`), { status: 502 });
  const text = await res.text();
  if (text.length > 20_000_000) throw Object.assign(new Error("Steam response too large."), { status: 502 });
  return text;
}
