"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy, AlertCircle } from "lucide-react";
import { cn } from "@/lib/utils";

export function CopyButton({
  value,
  children,
  label = "复制",
  copiedLabel = "已复制",
  className,
  size = "sm",
  variant = "default",
}: {
  value: string;
  children?: ReactNode;
  label?: string;
  copiedLabel?: string;
  className?: string;
  size?: "xs" | "sm" | "md";
  variant?: "default" | "primary" | "ghost";
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const copied = state === "copied";
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    setState("idle");
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [value]);

  async function handleCopy() {
    let ok = false;
    try {
      await navigator.clipboard.writeText(value);
      ok = true;
    } catch {
      const before = document.activeElement;
      const ta = document.createElement("textarea");
      ta.value = value;
      ta.style.cssText = "position:fixed;opacity:0;inset:0;pointer-events:none";
      (before?.closest("dialog") ?? document.body).appendChild(ta);
      try {
        ta.select();
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      } finally {
        ta.remove();
        if (before instanceof HTMLElement) before.focus({ preventScroll: true });
      }
    }
    setState(ok ? "copied" : "failed");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 1800);
  }
  const feedback = state === "failed" ? "复制失败" : copied ? copiedLabel : label;
  return (
    <button
      type="button"
      aria-label={children ? undefined : feedback}
      title={feedback}
      aria-live="polite"
      onClick={(e) => {
        e.stopPropagation();
        void handleCopy();
      }}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-lg font-medium transition active:scale-[0.97] select-none shrink-0",
        size === "xs" && "px-2 py-1 text-xs",
        size === "sm" && "px-2.5 py-1.5 text-xs",
        size === "md" && "px-4 py-2 text-sm",
        copied
          ? "bg-emerald-600 text-white shadow-sm"
          : variant === "primary"
            ? "bg-blue-600 hover:bg-blue-700 text-white shadow-sm"
            : variant === "ghost"
              ? "bg-transparent hover:bg-slate-100 text-slate-600"
              : "bg-slate-100 hover:bg-slate-200/90 text-slate-700",
        className,
      )}
    >
      {children && <span className="sr-only">{feedback}</span>}
      {children}
      {state === "failed" ? (
        <AlertCircle className="size-3.5" />
      ) : copied ? (
        <Check className="size-3.5" />
      ) : (
        <Copy className="size-3.5" />
      )}
      {(!children || state === "failed") && feedback}
    </button>
  );
}
