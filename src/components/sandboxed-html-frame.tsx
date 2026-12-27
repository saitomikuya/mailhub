"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";

function applyRemoteImageBlock(html: string): string {
  // Replace http(s) img src with data-blocked-src on the client when user toggles image privacy
  return html.replace(
    /<img\b([^>]*?)\ssrc=(["'])(https?:\/\/[^"']+)\2([^>]*)>/gi,
    (_m, before, quote, url, after) =>
      `<img${before} data-blocked-src=${quote}${url}${quote} alt="远程图片已隐藏"${after}>`,
  );
}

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
  blockRemoteImages = false,
  minHeight = 420,
  expanded: _expanded = false,
  className,
}: {
  html?: string;
  textFallback?: string;
  blockRemoteImages?: boolean;
  minHeight?: number;
  expanded?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const lastWidthRef = useRef<number>(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [height, setHeight] = useState(minHeight);

  const srcDoc = useMemo(() => {
    const rawHtml = (html ?? "").trim();
    const processed = rawHtml
      ? blockRemoteImages
        ? applyRemoteImageBlock(rawHtml)
        : rawHtml
      : `<pre style="white-space:pre-wrap;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;font-size:14px;line-height:1.7;color:#1e293b;margin:0;">${escapePlainText(
          textFallback || "(无正文内容)",
        )}</pre>`;

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="referrer" content="no-referrer" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: ${blockRemoteImages ? "" : "https: http:"}; base-uri 'none'; form-action 'none'" />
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
    img[data-blocked-src] {
      display: inline-block;
      padding: 4px 10px;
      border: 1px dashed #cbd5e1;
      border-radius: 6px;
      font-size: 12px;
      color: #64748b;
      background: #f8fafc;
    }
  </style>
</head>
<body>${processed}</body>
</html>`;
  }, [html, textFallback, blockRemoteImages]);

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
    const h = Math.ceil(root.scrollHeight * scale) + 4;
    setHeight(Math.max(minHeight, h));
  }, [minHeight]);

  const handleLoad = useCallback(() => {
    lastWidthRef.current = ref.current?.clientWidth ?? 0;
    fit();
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(fit, 300);
  }, [fit]);

  useEffect(() => {
    setHeight(minHeight);
  }, [srcDoc, minHeight]);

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
  );
}
