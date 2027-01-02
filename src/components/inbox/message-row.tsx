"use client";

import { useEffect, useRef } from "react";
import { ExternalLink, Paperclip, Star } from "lucide-react";
import { cn, formatDateTime } from "@/lib/utils";
import { isCloudflareDomainProvider, resolveRecipientAddress } from "@/lib/mail/providers";
import { CopyButton } from "../copy-button";
import { IconButton } from "../ui";
import { type Message, shortTime } from "./model";

const colors = [
  ["#e1ecff", "#2450b4"],
  ["#fbebe5", "#a74d19"],
  ["#e0f2f0", "#146c68"],
  ["#efeaff", "#6640b4"],
  ["#fce6ee", "#a83661"],
  ["#e0f0fa", "#1a6594"],
  ["#f1ecde", "#815717"],
];

export function Avatar({
  name,
  address,
  className,
}: {
  name: string;
  address: string;
  className?: string;
}) {
  const seed = (address || name || "?").toLowerCase();
  let n = 0;
  for (const char of seed) n = (n * 31 + char.charCodeAt(0)) >>> 0;
  const [background, color] = colors[n % colors.length];
  return (
    <span aria-hidden className={cn("sender-avatar", className)} style={{ background, color }}>
      {Array.from(name.trim() || address || "?")[0]?.toUpperCase()}
    </span>
  );
}

export function MessageRow({
  item,
  active,
  checked,
  selecting,
  disabled,
  onSelect,
  onOpen,
  onStar,
  onPrefetch,
}: {
  item: Message;
  active: boolean;
  checked: boolean;
  selecting: boolean;
  disabled: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onStar: () => void;
  onPrefetch?: () => void;
}) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelPreview = () => clearTimeout(timer.current);
  const schedulePreview = () => {
    cancelPreview();
    if (!disabled && !selecting) timer.current = setTimeout(() => onPrefetch?.(), 220);
  };
  useEffect(() => cancelPreview, [item.id, disabled, selecting]);
  const sender = item.fromName || item.fromAddress || "未知发件人";
  const subject = item.subject || "（无主题）";
  const code = item.extractedData?.codes?.[0]?.code;
  const actionLink = !code ? item.extractedData?.actionLinks?.[0] : undefined;
  const receiptAmount =
    !code && !actionLink ? item.extractedData?.receiptSummary?.amount : undefined;
  const actionLabel = actionLink?.label
    ? actionLink.label.length > 8
      ? actionLink.kind === "household"
        ? "同户确认"
        : actionLink.kind === "verify"
          ? "获取代码"
          : actionLink.label.slice(0, 7) + "…"
      : actionLink.label
    : "";
  const isCf = isCloudflareDomainProvider(item.accountProvider);
  const actualRecipient = isCf ? resolveRecipientAddress(item.envelopeTo, item.toAddresses) : "";
  const account = isCf
    ? actualRecipient || item.accountDisplayName || item.accountEmail
    : item.accountDisplayName || item.accountEmail;
  const accountTitle =
    isCf && actualRecipient ? `${actualRecipient} (${item.accountEmail})` : item.accountEmail;
  return (
    <div
      className={cn(
        "mail-row",
        active && "reading",
        !item.isRead && "unread",
        checked && "selected",
      )}
      data-message={item.id}
      data-sensitive=""
    >
      <label className={cn("mail-selector", selecting && "selecting")} title="选择邮件">
        <Avatar name={sender} address={item.fromAddress} />
        <input
          type="checkbox"
          checked={checked}
          aria-label={"选择邮件 " + subject}
          onChange={onSelect}
          disabled={disabled}
        />
      </label>
      <button
        type="button"
        className="message-link"
        onClick={onOpen}
        disabled={disabled}
        onPointerEnter={(e) => {
          if (e.pointerType === "mouse") schedulePreview();
        }}
        onPointerLeave={cancelPreview}
        onPointerDown={cancelPreview}
        onFocus={schedulePreview}
        onBlur={cancelPreview}
        aria-current={active || undefined}
        title={subject}
      >
        {!item.isRead && <span className="sr-only">未读</span>}
        <span className="sender-line" title={item.fromAddress}>
          <span className="truncate">{sender}</span>
        </span>
        <span className="mail-text">
          <span className="mail-subject">{subject}</span>
          <span className="mail-snippet">{item.snippet}</span>
        </span>
        <span className="mail-account" title={accountTitle}>
          {account}
        </span>
        <time
          dateTime={item.receivedAt}
          title={formatDateTime(item.receivedAt)}
          suppressHydrationWarning
        >
          {shortTime(item.receivedAt)}
        </time>
      </button>
      <span className="mail-extras">
        {item.hasAttachments && (
          <Paperclip aria-label="有附件" className="size-[15px] text-quiet" />
        )}
        {code ? (
          <CopyButton value={code} label="复制验证码" size="xs" className="code-chip">
            <span className="truncate">{code}</span>
          </CopyButton>
        ) : actionLink ? (
          <span className="action-chip" title={actionLink.label}>
            <ExternalLink className="size-3 shrink-0" />
            <span className="truncate">{actionLabel}</span>
          </span>
        ) : receiptAmount ? (
          <span
            className="amount-chip"
            title={item.extractedData?.receiptSummary?.orderId || receiptAmount}
          >
            <span className="truncate">{receiptAmount}</span>
          </span>
        ) : null}
      </span>
      <IconButton
        className={cn("row-star", item.isStarred && "star-on")}
        disabled={disabled}
        label={item.isStarred ? "取消星标" : "添加星标"}
        aria-pressed={item.isStarred}
        onClick={onStar}
      >
        <Star fill={item.isStarred ? "currentColor" : "none"} />
      </IconButton>
    </div>
  );
}
