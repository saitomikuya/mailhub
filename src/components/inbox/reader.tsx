"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  ExternalLink,
  FileText,
  Mail,
  MailOpen,
  Maximize2,
  Minimize2,
  Paperclip,
  Share2,
  Star,
  Trash2,
} from "lucide-react";
import { cn, formatBytes, formatDateTime, PROVIDER_LABELS } from "@/lib/utils";
import { isCloudflareDomainProvider, resolveRecipientAddress } from "@/lib/mail/providers";
import { CopyButton } from "../copy-button";
import { DownloadButton } from "../download-button";
import { SandboxedHtmlFrame } from "../sandboxed-html-frame";
import { ImagePreference } from "../mail-images";
import { useToast } from "../toast";
import { Feedback, IconButton, Menu, Spinner } from "../ui";
import { Avatar } from "./message-row";
import type { FlagPatch, FullMessage, Message } from "./model";

export function MessageReader({
  email,
  preview,
  error,
  retry,
  close,
  expanded,
  setExpanded,
  busy,
  change,
  remove,
  onPrev,
  onNext,
}: {
  email?: FullMessage;
  preview?: Message;
  error?: string;
  retry: () => void;
  close: () => void;
  expanded: boolean;
  setExpanded: (v: boolean) => void;
  busy: boolean;
  change: (patch: FlagPatch) => void;
  remove: () => void;
  onPrev?: () => void;
  onNext?: () => void;
}) {
  const toast = useToast();
  const [meta, setMeta] = useState(false);
  const [text, setText] = useState(false);
  const view = email ?? preview;
  const viewId = view?.id;
  useEffect(() => {
    setMeta(false);
    setText(false);
  }, [viewId]);
  const data = view?.extractedData;
  const summary = data?.receiptSummary;
  const isCf = view ? isCloudflareDomainProvider(view.accountProvider) : false;
  const actualRecipient = view ? resolveRecipientAddress(view.envelopeTo, view.toAddresses) : "";
  const headerRecipient = view
    ? isCf
      ? actualRecipient || view.accountEmail
      : view.accountEmail
    : "";
  return (
    <section className="reader" aria-label="阅读邮件" data-sensitive="">
      <div className="reader-tools">
        <IconButton label="返回列表" onClick={close}>
          <ArrowLeft />
        </IconButton>
        {view && (
          <>
            <span className="mx-0.5 h-4 border-l border-line" />
            <IconButton
              label={view.isRead ? "标为未读" : "标为已读"}
              disabled={busy || !email}
              onClick={() => change({ isRead: !view.isRead })}
            >
              {view.isRead ? <Mail /> : <MailOpen />}
            </IconButton>
            <IconButton
              label={view.isStarred ? "取消星标" : "添加星标"}
              disabled={busy || !email}
              onClick={() => change({ isStarred: !view.isStarred })}
              className={cn(view.isStarred && "star-on")}
            >
              <Star fill={view.isStarred ? "currentColor" : "none"} />
            </IconButton>
            <div className="flex-1" />
            {(onPrev || onNext) && (
              <div className="mr-0.5 flex items-center">
                <IconButton label="上一封" disabled={!onPrev} onClick={onPrev}>
                  <ChevronLeft />
                </IconButton>
                <IconButton label="下一封" disabled={!onNext} onClick={onNext}>
                  <ChevronRight />
                </IconButton>
              </div>
            )}
            <Link
              aria-label="分享"
              className="reader-share btn btn-sm gap-1.5"
              href={"/admin/shares?fromEmailId=" + view.id}
            >
              <Share2 />
              <span>分享</span>
            </Link>
            <IconButton
              label={expanded ? "退出全屏阅读" : "全屏阅读"}
              onClick={() => setExpanded(!expanded)}
              className="hidden lg:inline-flex"
            >
              {expanded ? <Minimize2 /> : <Maximize2 />}
            </IconButton>
            {email && (
              <Menu label="更多邮件操作">
                {email.hasRawEml && (
                  <DownloadButton
                    url={`/api/emails/${email.id}/eml`}
                    fallbackFilename={email.id + ".eml"}
                    loadingLabel="下载中"
                    icon={<Download />}
                    onError={toast.error}
                  >
                    下载 EML
                  </DownloadButton>
                )}
                <DownloadButton
                  url={`/api/emails/${email.id}/pdf`}
                  fallbackFilename={email.id + ".pdf"}
                  icon={<FileText />}
                  onError={toast.error}
                >
                  导出 PDF
                </DownloadButton>
                <ImagePreference />
                {!!email.textBody && !!email.htmlBodySanitized && (
                  <button type="button" onClick={() => setText(!text)}>
                    <Mail />
                    {text ? "显示 HTML" : "显示纯文本"}
                  </button>
                )}
                <button
                  className="small-reader-delete text-red-700"
                  type="button"
                  disabled={busy}
                  onClick={remove}
                >
                  <Trash2 />
                  删除邮件
                </button>
              </Menu>
            )}
          </>
        )}
      </div>
      {error && <Feedback className="m-5" error={error} retry={retry} />}
      {!view && !error && (
        <div className="reader-article space-y-4" aria-hidden="true">
          <span className="skeleton block h-7 w-[72%]" />
          <div className="flex items-center gap-3 pt-2">
            <span className="skeleton size-10 shrink-0 rounded-full" />
            <div className="flex-1 space-y-2">
              <span className="skeleton block h-3.5 w-[35%]" />
              <span className="skeleton block h-3 w-[52%]" />
            </div>
          </div>
          <div className="space-y-2.5 border-t border-line pt-6">
            <span className="skeleton block h-3.5 w-full" />
            <span className="skeleton block h-3.5 w-[92%]" />
            <span className="skeleton block h-3.5 w-[78%]" />
            <span className="skeleton block h-3.5 w-[86%]" />
          </div>
        </div>
      )}
      {view && (
        <div className="custom-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto">
          <article className="reader-article">
            <h1 className="break-anywhere text-xl font-semibold leading-snug text-ink sm:text-[23px]">
              {view.subject || "（无主题）"}
            </h1>
            <div className="mt-5 flex items-start gap-3">
              <Avatar name={view.fromName} address={view.fromAddress} className="!size-10" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  <strong className="break-anywhere text-sm font-semibold">
                    {view.fromName || view.fromAddress || "未知发件人"}
                  </strong>
                  <time className="text-xs tabular-nums text-quiet" suppressHydrationWarning>
                    {formatDateTime(view.receivedAt)}
                  </time>
                </div>
                <div className="mt-1 flex max-w-full flex-wrap items-center gap-1">
                  <button
                    className="flex min-w-0 max-w-full items-center gap-1.5 text-xs text-quiet hover:text-ink"
                    type="button"
                    onClick={() => email && setMeta(!meta)}
                    aria-expanded={meta}
                    disabled={!email}
                  >
                    <span className="truncate">发至 {headerRecipient}</span>
                    {email &&
                      (meta ? (
                        <ChevronUp className="size-3.5 shrink-0" />
                      ) : (
                        <ChevronDown className="size-3.5 shrink-0" />
                      ))}
                  </button>
                  {isCf && headerRecipient && (
                    <CopyButton
                      value={headerRecipient}
                      label="复制收件地址"
                      variant="ghost"
                      size="xs"
                      className="h-5 px-1.5 text-[11px]"
                    />
                  )}
                </div>
                {meta && email && (
                  <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-lg bg-slate-50 p-3 text-xs leading-5 text-quiet">
                    <dt>发件人</dt>
                    <dd className="break-anywhere">{email.fromAddress || "—"}</dd>
                    {email.envelopeTo && (
                      <>
                        <dt>信封收件人</dt>
                        <dd className="break-anywhere">{email.envelopeTo}</dd>
                      </>
                    )}
                    <dt>收件人</dt>
                    <dd className="break-anywhere">
                      {email.toAddresses.join(", ") || email.accountEmail}
                    </dd>
                    <dt>所属邮箱</dt>
                    <dd className="break-anywhere">
                      {email.accountEmail} · {PROVIDER_LABELS[email.accountProvider]}
                    </dd>
                  </dl>
                )}
              </div>
            </div>
            {data && (data.codes.length > 0 || data.actionLinks.length > 0 || summary) && (
              <div className="mt-5 flex flex-wrap items-center gap-2 rounded-xl border border-[#dce6ff] bg-[#f4f7ff] p-3">
                {data.codes.map((c) => (
                  <CopyButton
                    key={c.code}
                    value={c.code}
                    label={"复制" + c.label}
                    className="max-w-full bg-white text-accent ring-1 ring-[#dce6ff]"
                  >
                    <span className="text-xs">{c.label}</span>
                    <strong className="truncate font-mono text-[19px] tracking-wider">
                      {c.code}
                    </strong>
                  </CopyButton>
                ))}
                {data.actionLinks.map((a) => (
                  <a
                    className="btn btn-sm btn-primary max-w-full"
                    href={a.url}
                    key={a.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <ExternalLink />
                    <span className="truncate">{a.label}</span>
                  </a>
                ))}
                {summary && (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-quiet">
                    {summary.amount && (
                      <strong className="text-base text-ink">{summary.amount}</strong>
                    )}
                    {summary.orderId && (
                      <CopyButton
                        size="xs"
                        label="复制订单号"
                        variant="ghost"
                        value={summary.orderId}
                      >
                        订单号 {summary.orderId}
                      </CopyButton>
                    )}
                    {summary.date && <span>{summary.date}</span>}
                  </div>
                )}
              </div>
            )}
            {email && email.attachments.length > 0 && (
              <div className="mt-4 flex flex-wrap gap-2">
                {email.attachments.map((a) => (
                  <DownloadButton
                    key={a.id}
                    url={`/api/emails/${email.id}/attachments/${a.id}`}
                    fallbackFilename={a.filename}
                    className="btn max-w-full !justify-start [&>span]:flex [&>span]:min-w-0 [&>span]:items-center [&>span]:gap-2"
                    icon={<Paperclip />}
                    loadingLabel="下载中"
                    title={a.filename}
                    onError={toast.error}
                  >
                    <span className="truncate">{a.filename}</span>
                    <small className="text-xs text-quiet">{formatBytes(a.sizeBytes)}</small>
                  </DownloadButton>
                ))}
              </div>
            )}
            <div className="mt-5 flex-1 border-t border-line pt-2">
              {!email ? (
                <div className="space-y-3 py-6" aria-hidden="true">
                  <span className="skeleton block h-3.5 w-[95%]" />
                  <span className="skeleton block h-3.5 w-[88%]" />
                  <span className="skeleton block h-3.5 w-[92%]" />
                  <span className="skeleton block h-3.5 w-[64%]" />
                </div>
              ) : text || !email.htmlBodySanitized ? (
                <div className="whitespace-pre-wrap break-anywhere py-4 text-[15px] leading-7">
                  {email.textBody || "（无正文）"}
                </div>
              ) : (
                <SandboxedHtmlFrame
                  key={email.id}
                  html={email.htmlBodySanitized}
                  textFallback={email.textBody}
                  minHeight={200}
                  className="reader-frame"
                />
              )}
            </div>
          </article>
        </div>
      )}
    </section>
  );
}
