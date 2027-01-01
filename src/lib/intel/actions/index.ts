import { ACTIONS_ASSISTANT } from "./assistant";
import { ACTIONS_TASTE } from "./taste";
import { ACTIONS_LIFE } from "./life";
import { ACTIONS_VISUAL } from "./visual";
import { ACTIONS_S4_RECOVERY } from "./s4-recovery";
import { ACTIONS_S4_ANIME } from "./s4-anime";
import { ACTIONS_S4_DEPTH } from "./s4-depth";
import { ACTIONS_S4_MEMORY } from "./s4-memory";
import { ACTIONS_S4_DEVICE } from "./s4-device";
import { ACTIONS_S4_BRIDGE } from "./s4-bridge";
import { ACTIONS_S4_HOME } from "./s4-home";
import { ACTIONS_S4_TRACK } from "./s4-track";

/** Every Sprint 03 action, merged into the one ecosystem action registry (POST /api/eco). */
export const INTEL_ACTIONS = {
  ...ACTIONS_ASSISTANT, ...ACTIONS_TASTE, ...ACTIONS_LIFE, ...ACTIONS_VISUAL,
  // Sprint 04 areas
  ...ACTIONS_S4_RECOVERY, ...ACTIONS_S4_ANIME, ...ACTIONS_S4_DEPTH, ...ACTIONS_S4_MEMORY, ...ACTIONS_S4_DEVICE, ...ACTIONS_S4_BRIDGE, ...ACTIONS_S4_HOME, ...ACTIONS_S4_TRACK,
};
