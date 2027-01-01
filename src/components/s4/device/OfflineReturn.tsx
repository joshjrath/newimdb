"use client";
import { useEffect, useState } from "react";

/** On the offline page: shows when the connection is back and offers to return. */
export function OfflineReturn() {
  const [online, setOnline] = useState(false);
  useEffect(() => {
    const f = () => setOnline(navigator.onLine);
    f();
    window.addEventListener("online", f);
    window.addEventListener("offline", f);
    return () => {
      window.removeEventListener("online", f);
      window.removeEventListener("offline", f);
    };
  }, []);
  return online ? <button type="button" className="btn small primary" onClick={() => history.length > 1 ? history.back() : (window.location.href = "/")}>Back online — continue</button> : <span className="pill">Offline</span>;
}
