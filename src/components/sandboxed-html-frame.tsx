"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { ImagePreference, useExternalImages } from "./mail-images";

function escapePlainText(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function SandboxedHtmlFrame({
  html,
  textFallback = "",
  minHeight = 420,
  expanded: _expanded = false,
  showImageControl = false,
  className,
}: {
  html?: string;
  textFallback?: string;
  minHeight?: number;
  expanded?: boolean;
  showImageControl?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const lastWidthRef = useRef<number>(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const docObserverRef = useRef<ResizeObserver | null>(null);
  const mediaCleanupRef = useRef<(() => void) | null>(null);
  const [height, setHeight] = useState(minHeight);

  const showExternal = useExternalImages();
  const external = useMemo(() => /<img\b[^>]*\ssrc\s*=\s*["']?https?:/i.test(html || ""), [html]);
  const allow = external && showExternal;
  const srcDoc = useMemo(() => {
    const rawHtml = (html ?? "").trim();
    const processed = rawHtml
      ? allow
        ? rawHtml
        : rawHtml.replace(/(<img\b[^>]*?\s)src=(["'])https?:[^"']*\2/gi, "$1")
      : `<pre style="white-space:pre-wrap;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;font-size:14px;line-height:1.7;color:#1e293b;margin:0;">${escapePlainText(
          textFallback || "(无正文内容)",
        )}</pre>`;

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="referrer" content="no-referrer" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:${allow ? " https: http:" : ""}; base-uri 'none'; form-action 'none'" />
  <style>
    html { padding: 0; }
    body {
      margin: 0;
      padding: 12px 0;
      background: #ffffff;
      color: #0f172a;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: 14px;
      line-height: 1.65;
      overflow-wrap: break-word;
      word-break: break-word;
    }
    img { max-width: 100%; border-radius: 4px; }
    img:not([height]) { height: auto; }
    img[height]:not([width]) { width: auto; }
    table { max-width: 100% !important; }
    pre { max-width: 100%; white-space: pre-wrap; }
    @media (max-width: 600px) { table, td, div, img { min-width: 0 !important; max-width: 100% !important; } }
    a { color: #2563eb; text-decoration: none; }
    a:hover { text-decoration: underline; }
    blockquote {
      margin: 12px 0;
      padding: 4px 12px;
      border-left: 3px solid #cbd5e1;
      color: #475569;
    }
  </style>
</head>
<body>${processed}</body>
</html>`;
  }, [html, textFallback, allow]);

  const fit = useCallback(() => {
    const frame = ref.current;
    const doc = frame?.contentDocument;
    const body = doc?.body;
    if (!frame || !doc || !body) return;
    const root = doc.documentElement;
    body.style.transform = "";
    body.style.width = "";
    root.style.overflow = "hidden";
    const avail = frame.clientWidth;
    if (avail <= 0) return;
    const natural = Math.max(root.scrollWidth, body.scrollWidth);
    const scale = natural > avail + 2 ? Math.max(0.35, avail / natural) : 1;
    if (scale < 1) {
      body.style.width = natural + "px";
      body.style.transformOrigin = "0 0";
      body.style.transform = `scale(${scale})`;
    }
    // The root's scrollHeight is at least the viewport height. Adding padding
    // to that on each image load would grow a short message indefinitely.
    const h = Math.ceil(Math.max(body.scrollHeight, body.offsetHeight) * scale) + 4;
    const nextHeight = Math.max(minHeight, h);
    setHeight((prev) => (Math.abs(prev - nextHeight) <= 1 ? prev : nextHeight));
  }, [minHeight]);

  const attachDocObservers = useCallback(() => {
    const doc = ref.current?.contentDocument;
    const body = doc?.body;
    if (!doc || !body) return;
    docObserverRef.current?.disconnect();
    mediaCleanupRef.current?.();

    const onMediaEvent = () => {
      fit();
    };
    doc.addEventListener("load", onMediaEvent, true);
    doc.addEventListener("error", onMediaEvent, true);
    mediaCleanupRef.current = () => {
      doc.removeEventListener("load", onMediaEvent, true);
      doc.removeEventListener("error", onMediaEvent, true);
    };

    if (typeof ResizeObserver !== "undefined") {
      const obs = new ResizeObserver(() => fit());
      obs.observe(doc.documentElement);
      obs.observe(body);
      docObserverRef.current = obs;
    }
    fit();
  }, [fit]);

  const handleLoad = useCallback(() => {
    lastWidthRef.current = ref.current?.clientWidth ?? 0;
    attachDocObservers();
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(fit, 180);
  }, [attachDocObservers, fit]);

  useEffect(() => {
    // Poll briefly right after srcDoc updates so text-heavy HTML sizes immediately
    // without waiting for slow remote images to trigger iframe onLoad.
    let cancelled = false;
    let rafId = 0;
    let tries = 0;
    const probe = () => {
      if (cancelled) return;
      const body = ref.current?.contentDocument?.body;
      if (body && body.childNodes.length > 0) {
        attachDocObservers();
        return;
      }
      if (++tries < 20) {
        rafId = requestAnimationFrame(probe);
      }
    };
    rafId = requestAnimationFrame(probe);
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      docObserverRef.current?.disconnect();
      mediaCleanupRef.current?.();
      mediaCleanupRef.current = null;
    };
  }, [srcDoc, attachDocObservers]);

  useEffect(() => {
    const frame = ref.current;
    if (!frame || typeof ResizeObserver === "undefined") {
      return () => {
        if (timerRef.current) clearTimeout(timerRef.current);
      };
    }
    const observer = new ResizeObserver(() => {
      const nextWidth = frame.clientWidth;
      if (nextWidth > 0 && nextWidth !== lastWidthRef.current) {
        lastWidthRef.current = nextWidth;
        fit();
      }
    });
    observer.observe(frame);
    return () => {
      observer.disconnect();
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [fit]);

  void _expanded;

  return (
    <>
      {showImageControl && external && (
        <ImagePreference className="btn btn-sm btn-plain ml-auto flex text-xs text-quiet" />
      )}
      <iframe
        ref={ref}
        title="邮件正文预览"
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        srcDoc={srcDoc}
        onLoad={handleLoad}
        style={{ height }}
        className={cn("w-full border-0 bg-white block", className)}
      />
    </>
  );
}
