import { appVersion } from "@/lib/s4/device/version";
import { DeviceRuntime } from "./DeviceRuntime";

/** Mount once on signed-in pages (Shell). Not on public share pages: no service worker for visitors. */
export function DeviceMount() {
  return <DeviceRuntime version={appVersion()} />;
}
