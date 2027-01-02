"use client";

import { useEffect, useRef, useState } from "react";
import { Eye, RefreshCw, ShieldCheck } from "lucide-react";
import { cn, formatDateTime } from "@/lib/utils";
import { messageOf, sendJson } from "@/lib/client";
import { Feedback, IconButton, Spinner } from "../ui";
import type { Candidate, PreviewResult } from "./model";

export function usePreview(key: string | null) {
  const [result, setResult] = useState<{ key: string; data?: PreviewResult; error?: string }>();
  const [nonce, setNonce] = useState(0);
  const firstRunRef = useRef(true);
  useEffect(() => {
    if (!key) {
      setResult(undefined);
      firstRunRef.current = true;
      return;
    }
    const delay = firstRunRef.current ? 0 : 250;
    firstRunRef.current = false;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      try {
        const data = await sendJson<PreviewResult>(
          "/api/shares/test",
          JSON.parse(key),
          "POST",
          signal,
        );
        if (!signal.aborted) setResult({ key, data });
      } catch (e) {
        if (!signal.aborted) setResult({ key, error: messageOf(e) });
      }
    }, delay);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [key, nonce]);
  const active = key && key === result?.key ? result : undefined;
  return {
    data: active?.data,
    error: active?.error,
    busy: !!key && !active,
    reload: () => {
      setResult(undefined);
      setNonce((n) => n + 1);
    },
  };
}

function PreviewRow({
  email,
  otp,
  onExcludeTerm,
}: {
  email: Candidate;
  otp: boolean;
  onExcludeTerm?: (term: string) => void;
}) {
  const hasLinks = Boolean(email.actionLinks?.length);
  const note = email.reason
    ? "拦截 · " + (email.blockedTerm || "敏感内容")
    : email.expired
      ? "超出时间范围"
      : email.limited
        ? "超出数量上限"
        : otp && email.codeCount === 0 && !hasLinks
          ? "未识别到验证码"
          : undefined;
  return (
    <div className="min-w-0 border-t border-line py-2.5 text-xs leading-5" data-sensitive="">
      <div className="line-clamp-2 break-anywhere font-medium text-ink" title={email.subject}>
        {email.subject || "（无主题）"}
      </div>
      <div title={email.fromAddress} className="truncate text-quiet">
        {email.fromAddress}
        {email.recipient ? " → " + email.recipient : ""}
      </div>
      <div className="text-[11px] tabular-nums text-quiet">{formatDateTime(email.receivedAt)}</div>
      {hasLinks && (
        <p className="mt-0.5 break-anywhere text-accent">
          操作按钮：{email.actionLinks!.join(" · ")}
        </p>
      )}
      {note && (
        <p
          className={cn("mt-0.5 break-anywhere", email.reason ? "text-red-700" : "text-amber-800")}
        >
          {note}
          {email.reason && email.blockedTerm && onExcludeTerm && (
            <button
              type="button"
              className="link ml-2 text-[11px]"
              onClick={() => onExcludeTerm(email.blockedTerm!)}
            >
              忽略此词
            </button>
          )}
        </p>
      )}
    </div>
  );
}

export function Preview({
  preview,
  otp,
  onExcludeTerm,
}: {
  preview: ReturnType<typeof usePreview>;
  otp: boolean;
  onExcludeTerm?: (term: string) => void;
}) {
  const { data, error, busy, reload } = preview;
  const visible = data?.matched.filter((m) => !m.expired && !m.limited) || [];
  const hidden = [
    ...(data?.blockedByBlacklist || []),
    ...(data?.matched.filter((m) => m.expired || m.limited) || []),
  ];
  return (
    <div className="rounded-xl border border-line bg-[#f8faff] px-4 pb-3 pt-2">
      <div className="flex items-center justify-between">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold">
          <Eye className="size-4 text-accent" />
          分享预览
        </h3>
        <IconButton label="重新预览" onClick={reload} disabled={busy || (!data && !error)}>
          <RefreshCw className={busy ? "animate-spin" : ""} />
        </IconButton>
      </div>
      <div aria-live="polite">
        {error ? (
          <Feedback error={error} />
        ) : busy ? (
          <div className="flex items-center gap-2 py-3 text-xs text-quiet">
            <Spinner />
            检查匹配结果…
          </div>
        ) : !data ? (
          <p className="hint py-3">选择邮箱后可预览。</p>
        ) : (
          <>
            <div className="my-2 flex flex-wrap items-center gap-1.5 text-xs">
              <span className="tag tag-accent">可见 {visible.length}</span>
              <span className="tag">
                <ShieldCheck className="size-3.5" />
                拦截 {data.summary.blockedTotal}
              </span>
            </div>
            {!visible.length && <p className="hint my-3">目前没有符合条件的邮件。</p>}
            <div
              tabIndex={0}
              aria-label="可见邮件"
              role="region"
              className="custom-scrollbar max-h-72 overflow-y-auto"
            >
              {visible.map((email) => (
                <PreviewRow key={email.id} email={email} otp={otp} />
              ))}
            </div>
            {hidden.length > 0 && (
              <details className="mt-2">
                <summary className="py-1 text-xs font-medium text-quiet">
                  未展示的邮件 ({hidden.length})
                </summary>
                <div
                  tabIndex={0}
                  aria-label="未展示的邮件"
                  role="region"
                  className="custom-scrollbar max-h-52 overflow-y-auto"
                >
                  {hidden.map((email) => (
                    <PreviewRow
                      key={email.id}
                      email={email}
                      otp={otp}
                      onExcludeTerm={onExcludeTerm}
                    />
                  ))}
                </div>
              </details>
            )}
            <p className="hint mt-2 text-[11px]">已检查最近 {data.summary.scanned} 封邮件</p>
          </>
        )}
      </div>
    </div>
  );
}
