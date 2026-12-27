"use client";

import { useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

function extractFilename(contentDisposition: string | null, fallback: string): string {
  if (!contentDisposition) return fallback;
  const utf8Match = contentDisposition.match(/filename\*=UTF-8''([^;\r\n]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      return utf8Match[1].trim();
    }
  }
  const plainMatch = contentDisposition.match(/filename="?([^";\r\n]+)"?/i);
  if (plainMatch?.[1]) return plainMatch[1].trim();
  return fallback;
}

export function DownloadButton({
  url,
  fallbackFilename,
  loadingLabel = "生成中...",
  className,
  icon,
  children,
  onError,
  title,
}: {
  url: string;
  fallbackFilename: string;
  loadingLabel?: string;
  className?: string;
  icon?: ReactNode;
  children: ReactNode;
  onError?: (message: string) => void;
  title?: string;
}) {
  const [downloading, setDownloading] = useState(false);

  async function handleClick() {
    if (downloading) return;
    setDownloading(true);
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) {
        let msg = `下载失败（HTTP ${res.status}）`;
        try {
          const data = (await res.json()) as { error?: string };
          if (data?.error) msg = data.error;
        } catch {
          // ignore non-JSON error
        }
        onError?.(msg);
        return;
      }

      const blob = await res.blob();
      const filename = extractFilename(res.headers.get("content-disposition"), fallbackFilename);
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch {
      onError?.("网络异常，下载失败，请稍后重试");
    } finally {
      setDownloading(false);
    }
  }

  return (
    <button
      type="button"
      title={title}
      disabled={downloading}
      onClick={() => void handleClick()}
      className={cn(
        "inline-flex items-center gap-1.5 transition disabled:opacity-65 disabled:cursor-wait",
        className,
      )}
    >
      {downloading ? <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> : icon}
      <span>{downloading ? loadingLabel : children}</span>
    </button>
  );
}
