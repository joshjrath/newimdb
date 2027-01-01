/** Client-safe job class labels (see jobs.ts for what each class may do). */
export type JobClass = "metadata" | "notify" | "maintenance";
export const JOB_CLASS_LABEL: Record<JobClass, string> = { metadata: "Metadata refresh", notify: "Inbox notifications (opt-in)", maintenance: "Maintenance (edits records)" };
