"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { CheckCircle2, AlertCircle, Info, X } from "lucide-react";
import { cn } from "@/lib/utils";

type ToastType = "success" | "error" | "info";

interface ToastItem {
  id: number;
  type: ToastType;
  message: string;
}

interface ToastContextValue {
  success: (message: string) => void;
  error: (message: string) => void;
  info: (message: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seqRef = useRef(0);

  const dismiss = useCallback((id: number) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const push = useCallback(
    (type: ToastType, message: string) => {
      const id = ++seqRef.current;
      setItems((prev) => [...prev.slice(-4), { id, type, message }]);
      const duration = type === "error" ? 6000 : 3500;
      setTimeout(() => dismiss(id), duration);
    },
    [dismiss],
  );

  const value = useMemo<ToastContextValue>(
    () => ({
      success: (message) => push("success", message),
      error: (message) => push("error", message),
      info: (message) => push("info", message),
    }),
    [push],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        className="fixed z-[100] top-4 left-1/2 -translate-x-1/2 sm:top-auto sm:bottom-5 sm:left-auto sm:right-5 sm:translate-x-0 flex flex-col gap-2 w-[calc(100vw-2rem)] max-w-sm pointer-events-none"
      >
        {items.map((item) => {
          const Icon =
            item.type === "success"
              ? CheckCircle2
              : item.type === "error"
                ? AlertCircle
                : Info;
          return (
            <div
              key={item.id}
              className={cn(
                "pointer-events-auto animate-toast-in flex items-start gap-2.5 px-3.5 py-3 rounded-xl border shadow-lg backdrop-blur text-sm",
                item.type === "success" &&
                  "bg-white/95 border-emerald-200 text-emerald-900 shadow-emerald-900/5",
                item.type === "error" &&
                  "bg-white/95 border-red-200 text-red-900 shadow-red-900/5",
                item.type === "info" &&
                  "bg-white/95 border-blue-200 text-slate-900 shadow-slate-900/5",
              )}
            >
              <Icon
                className={cn(
                  "w-4 h-4 shrink-0 mt-0.5",
                  item.type === "success" && "text-emerald-600",
                  item.type === "error" && "text-red-600",
                  item.type === "info" && "text-blue-600",
                )}
              />
              <div className="flex-1 min-w-0 leading-snug break-words">{item.message}</div>
              <button
                type="button"
                aria-label="关闭通知"
                onClick={() => dismiss(item.id)}
                className="text-slate-400 hover:text-slate-600 shrink-0 -mr-1 -mt-0.5 p-0.5 rounded"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error("useToast must be used within ToastProvider");
  }
  return ctx;
}
