/** Client-safe notification constants and types (no database imports). */
export const NOTIFY_CATEGORIES = ["plan", "release", "renewal", "together", "stalled", "challenge", "briefing"] as const;
export type NotifyCategory = (typeof NOTIFY_CATEGORIES)[number];
export const CATEGORY_LABEL: Record<NotifyCategory, string> = {
  plan: "Plans on your calendar today",
  release: "Upcoming releases for titles you follow",
  renewal: "Service renewals coming up",
  together: "Your usual time together",
  stalled: "Titles you haven't touched in a while",
  challenge: "Challenges you asked to be reminded about",
  briefing: "Briefing (a short summary)",
};

export interface NotifyPrefs {
  enabled: boolean;
  categories: NotifyCategory[];
  frequency: "daily" | "weekly";
  /** Local "HH:MM"; equal start and end = no quiet hours. */
  quietStart: string;
  quietEnd: string;
  renewalDays: number;
  /**
   * Let the background check add inbox notifications while the data freeze is on. Off by default.
   * It only ever inserts into your inbox; maintenance that edits records stays frozen either way.
   */
  duringFreeze: boolean;
}
export const NOTIFY_DEFAULTS: NotifyPrefs = { enabled: false, categories: [...NOTIFY_CATEGORIES], frequency: "daily", quietStart: "22:00", quietEnd: "08:00", renewalDays: 7, duringFreeze: false };
