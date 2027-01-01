import { z } from "zod";
import { BRIDGE_EXPORT_SCOPES, BRIDGE_IMPORT_SCOPES } from "../contracts";

/**
 * Ecosystem Bridge — PROVISIONAL protocol v0.1.
 *
 * No shared specification from Ash HQ or Specular HQ exists yet. Everything here is a provisional
 * interface with mocks, fixtures and contract tests; the coordination points are listed in
 * docs/sprint04/COORDINATION_REQUIREMENTS.md. Do not treat it as final.
 */
export const PROTOCOL_VERSION = "0.1";
export const SUPPORTED_VERSIONS = ["0.1"] as const;
export const PROTOCOL_STATUS = "provisional" as const;
export const APP_ID = "entertainment_os";
export const COUNTERPART_APPS = ["ash_hq", "specular_hq", "mock"] as const;
export type CounterpartApp = (typeof COUNTERPART_APPS)[number];
export const APP_LABEL: Record<CounterpartApp | typeof APP_ID, string> = { entertainment_os: "Entertainment OS", ash_hq: "Ash HQ", specular_hq: "Specular HQ", mock: "Mock counterpart (synthetic)" };

export type ExportScope = (typeof BRIDGE_EXPORT_SCOPES)[number];
export type ImportScope = (typeof BRIDGE_IMPORT_SCOPES)[number];

/** Resources this app serves (read-only feeds), their scope, and which apps may ever be granted them. */
export const EXPORT_RESOURCES = {
  activity: { scope: "entertainment.activity.read", apps: ["ash_hq"], label: "Activity (what you watched, played, read)" },
  time: { scope: "entertainment.time.read", apps: ["ash_hq"], label: "Recorded time per day (recorded only, never estimated)" },
  completions: { scope: "entertainment.completed.read", apps: ["ash_hq"], label: "Completions" },
  watchlist: { scope: "entertainment.watchlist.read", apps: ["ash_hq"], label: "Selected watchlists" },
  franchises: { scope: "entertainment.franchises.read", apps: ["ash_hq", "specular_hq"], label: "Favourite franchises (Ash) / business-relevant franchises (Specular HQ)" },
  interests: { scope: "entertainment.interests.read", apps: ["ash_hq"], label: "Interests (top genres)" },
  memories: { scope: "entertainment.memories.read", apps: ["ash_hq"], label: "Memories you approved for sharing" },
  releases: { scope: "entertainment.releases.read", apps: ["ash_hq", "specular_hq"], label: "Upcoming releases" },
  recommendations: { scope: "entertainment.recommendations.read", apps: ["ash_hq"], label: "Recommendations" },
  stats: { scope: "entertainment.stats.read", apps: ["ash_hq"], label: "Summary statistics" },
  research: { scope: "entertainment.research.read", apps: ["specular_hq"], label: "Research notes you flagged + release research suggestions (never assignments)" },
} as const satisfies Record<string, { scope: ExportScope; apps: readonly CounterpartApp[]; label: string }>;
export type ExportResource = keyof typeof EXPORT_RESOURCES;

/** Resources other apps may send (stored as separate imported copies, never authoritative here). */
export const IMPORT_RESOURCES = {
  leisure_window: { scope: "life.leisure_windows.read", apps: ["ash_hq"], label: "Leisure availability" },
  interest: { scope: "life.interests.read", apps: ["ash_hq"], label: "Selected interests" },
  entertainment_goal: { scope: "life.goals.entertainment.read", apps: ["ash_hq"], label: "Entertainment goals" },
  vacation: { scope: "life.vacations.read", apps: ["ash_hq"], label: "Vacation windows" },
  research_priority: { scope: "business.research_priorities.read", apps: ["specular_hq"], label: "Research priorities and topics" },
  availability: { scope: "business.availability.read", apps: ["specular_hq"], label: "Shared availability" },
} as const satisfies Record<string, { scope: ImportScope; apps: readonly CounterpartApp[]; label: string }>;
export type ImportResource = keyof typeof IMPORT_RESOURCES;

/** Which scopes an app may be granted at all (the permission matrix). The mock may hold any, for tests. */
export function allowedScopes(app: CounterpartApp): { scope: string; direction: "export" | "import"; resource: string; label: string }[] {
  const ok = (apps: readonly string[]) => app === "mock" || apps.includes(app);
  return [
    ...Object.entries(EXPORT_RESOURCES).filter(([, r]) => ok(r.apps)).map(([k, r]) => ({ scope: r.scope, direction: "export" as const, resource: k, label: r.label })),
    ...Object.entries(IMPORT_RESOURCES).filter(([, r]) => ok(r.apps)).map(([k, r]) => ({ scope: r.scope, direction: "import" as const, resource: k, label: r.label })),
  ];
}

export function negotiate(offered: string[] | string | null | undefined): string | null {
  const list = (Array.isArray(offered) ? offered : String(offered ?? "").split(",")).map((s) => s.trim()).filter(Boolean);
  for (const v of [...SUPPORTED_VERSIONS].reverse()) if (list.includes(v)) return v;
  return null;
}

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const utc = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/, "UTC timestamp (…Z) required");
const tz = z.string().max(64).regex(/^[A-Za-z_]+(\/[A-Za-z0-9_+\-]+){0,2}$|^UTC$/);
const short = (n: number) => z.string().trim().min(1).max(n);

/** Strict shapes for incoming data. Anything else is refused (imports are untrusted). */
export const IMPORT_DATA: Record<ImportResource, z.ZodTypeAny> = {
  leisure_window: z.object({ weekday: z.number().int().min(0).max(6).nullable().optional(), date: day.nullable().optional(), start: hhmm, end: hhmm, tz, note: z.string().max(200).optional() }).strict(),
  interest: z.object({ name: short(80), weight: z.number().min(0).max(1).optional() }).strict(),
  entertainment_goal: z.object({ title: short(120), target: z.number().positive().max(100000).optional(), period: z.enum(["week", "month", "year"]).optional(), kind: z.string().max(40).optional() }).strict(),
  vacation: z.object({ from: day, to: day, label: z.string().max(120).optional(), tz: tz.optional() }).strict(),
  research_priority: z.object({ topic: short(120), priority: z.enum(["low", "medium", "high"]).optional(), note: z.string().max(500).optional() }).strict(),
  availability: z.object({ from: utc, to: utc, tz: tz.optional(), note: z.string().max(200).optional() }).strict(),
};

export const envelopeSchema = z
  .object({
    protocol: z.literal(PROTOCOL_VERSION),
    event_id: z.string().regex(/^[A-Za-z0-9_\-:.]{8,100}$/),
    type: z.enum(["upsert", "delete"]),
    resource: z.string().max(40),
    resource_id: z.string().regex(/^[A-Za-z0-9_\-:.]{1,200}$/),
    origin_app: z.string().max(40),
    lineage: z.array(z.string().max(40)).max(10),
    occurred_at: utc,
    tz: tz.optional(),
    schema_version: z.literal("1"),
    /** Monotonic per resource_id at the origin (e.g. the record's updated_at). Older versions are never applied. */
    version: z.string().min(1).max(40),
    data: z.unknown().optional(),
  })
  .strict();
export type Envelope = z.infer<typeof envelopeSchema>;

/** Stable external ids: eos:<kind>:<uid>. */
export const eosId = (kind: string, uid: string | number) => `eos:${kind}:${uid}`;
