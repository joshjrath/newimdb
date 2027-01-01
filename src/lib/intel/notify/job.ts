import { registerJobStep } from "../../jobs";
import { runNotificationJob } from ".";

/**
 * Registers the "notifications" background step (Studio → Data health shows its health and
 * offers Run now). The step itself refuses to write while the data freeze is on, when
 * BACKGROUND_JOBS=off, in quiet hours, or until you turn notifications on.
 */
export function registerNotificationJob() {
  registerJobStep("notifications", () => runNotificationJob());
}
