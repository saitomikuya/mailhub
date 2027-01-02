"use client";

import { useEffect, useRef, useState } from "react";

import { inboxViewId, redirectToLogin } from "@/lib/client";

export function useMailEvents(onUpdate: (revalidate: boolean) => void) {
  const latest = useRef(onUpdate);
  latest.current = onUpdate;
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    let changed = false;
    let reconnect = false;
    let delay: ReturnType<typeof setTimeout> | undefined;
    let revalidate = false;
    const es = new EventSource(inboxViewId ? "/api/events?view=" + inboxViewId : "/api/events");
    const schedule = () => {
      changed = true;
      if (document.hidden || delay) return;
      delay = setTimeout(() => {
        delay = undefined;
        changed = false;
        latest.current(revalidate);
        revalidate = false;
      }, 450);
    };
    const invalidate = () => {
      revalidate = true;
      schedule();
    };
    es.addEventListener("connected", () => {
      setConnected(true);
      if (reconnect) invalidate();
      reconnect = true;
    });
    es.addEventListener("new_email", schedule);
    es.addEventListener("revalidate", invalidate);
    es.addEventListener("session_ended", () => {
      es.close();
      redirectToLogin();
    });
    es.onerror = () => {
      setConnected(false);
    };
    let hiddenAt = 0;
    const resume = () => {
      if (document.hidden) hiddenAt = Date.now();
      else if (changed || es.readyState !== EventSource.OPEN || Date.now() - hiddenAt > 15000)
        invalidate();
    };
    document.addEventListener("visibilitychange", resume);
    const timer = setInterval(() => {
      if (!document.hidden && es.readyState !== EventSource.OPEN) invalidate();
    }, 45_000);
    return () => {
      clearInterval(timer);
      clearTimeout(delay);
      document.removeEventListener("visibilitychange", resume);
      es.close();
    };
  }, []);
  return connected;
}
