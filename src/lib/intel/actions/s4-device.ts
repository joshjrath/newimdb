import type { z } from "zod";
import type { Def } from "../../eco/actionKit";

/** Sprint 04 actions for the device area. Prefix every name with the area (e.g. "device.…"). */
export const ACTIONS_S4_DEVICE: Record<string, Def<z.ZodTypeAny>> = {};
