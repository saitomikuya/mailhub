"use client";

import { useSyncExternalStore } from "react";
import { Image as ImageIcon, ImageOff } from "lucide-react";

const key = "mailhub.showExternalImages";
const changed = "mailhub:images";
let fallback: boolean | undefined;

function read() {
  if (fallback !== undefined) return fallback;
  try {
    return window.localStorage.getItem(key) !== "off";
  } catch {
    return true;
  }
}

function subscribe(update: () => void) {
  const storage = (e: StorageEvent) => {
    if (e.key === key || e.key === null) {
      fallback = undefined;
      update();
    }
  };
  window.addEventListener("storage", storage);
  window.addEventListener(changed, update);
  return () => {
    window.removeEventListener("storage", storage);
    window.removeEventListener(changed, update);
  };
}

function setAllowed(value: boolean) {
  try {
    window.localStorage.setItem(key, value ? "on" : "off");
    fallback = undefined;
  } catch {
    // Still let the reader choose when persistent storage is unavailable.
    fallback = value;
  }
  window.dispatchEvent(new Event(changed));
}

// Never issue a request from pre-rendered HTML before this browser's
// opt-out is known. New browsers load pictures automatically on hydration.
export function useExternalImages() {
  return useSyncExternalStore(subscribe, read, () => false);
}

export function ImagePreference({ className }: { className?: string }) {
  const allowed = useExternalImages();
  return (
    <button
      type="button"
      className={className}
      onClick={() => setAllowed(!allowed)}
      title="仅在此浏览器中记住设置"
    >
      {allowed ? <ImageOff aria-hidden /> : <ImageIcon aria-hidden />}
      {allowed ? "隐藏外部图片" : "自动显示外部图片"}
    </button>
  );
}
