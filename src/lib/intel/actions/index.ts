import { ACTIONS_ASSISTANT } from "./assistant";
import { ACTIONS_TASTE } from "./taste";
import { ACTIONS_LIFE } from "./life";
import { ACTIONS_VISUAL } from "./visual";

/** Every Sprint 03 action, merged into the one ecosystem action registry (POST /api/eco). */
export const INTEL_ACTIONS = { ...ACTIONS_ASSISTANT, ...ACTIONS_TASTE, ...ACTIONS_LIFE, ...ACTIONS_VISUAL };
