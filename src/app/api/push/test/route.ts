import { HttpError, ownerApi } from "@/lib/guard";
import { sendToAll, vapidConfig } from "@/lib/s4/device/push";

/** Send a harmless test notification to your subscribed devices. Only when push is configured. */
export const POST = ownerApi(async () => {
  if (!vapidConfig()) throw new HttpError(409, "Push isn't configured on this server (VAPID keys missing).");
  return await sendToAll({ title: "Specular", body: "Test notification — push is working on this device.", href: "/studio/devices", tag: "test" });
});
