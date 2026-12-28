"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Inbox,
  KeyRound,
  Mail,
  MailPlus,
  Paperclip,
  PauseCircle,
  Plus,
  Star,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { extractDomainFromWildcard, isCloudflareDomainProvider } from "@/lib/mail/providers";
import { ProviderIcon } from "../brand";
import { IconButton, SearchField } from "../ui";
import type { FilterMode, Mailbox } from "./model";

export const folders = [
  { id: "all", label: "全部邮件", short: "全部", icon: Inbox },
  { id: "unreadOnly", label: "未读邮件", short: "未读", icon: Mail },
  { id: "starredOnly", label: "星标邮件", short: "星标", icon: Star },
  { id: "hasOtp", label: "验证码", short: "验证码", icon: KeyRound },
  { id: "hasAttachments", label: "有附件", short: "附件", icon: Paperclip },
] as const;

export function MailFolders({
  accounts,
  mode,
  setMode,
  accountId,
  onMailbox,
  live,
}: {
  accounts: Mailbox[];
  mode: FilterMode;
  setMode: (m: FilterMode) => void;
  accountId: string;
  onMailbox: (id: string) => void;
  live: boolean;
}) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [searchClosed, setSearchClosed] = useState<Set<string>>(new Set());
  const searching = Boolean(query.trim()) && accounts.length > 8;
  const groups = useMemo(() => {
    const list = new Map<string, Mailbox[]>();
    const q = searching ? query.trim().toLowerCase() : "";
    for (const acc of accounts) {
      if (q && ![acc.email, acc.displayName, acc.groupName].some((s) => s.toLowerCase().includes(q)))
        continue;
      const group = acc.groupName || "未分组";
      const groupItems = list.get(group) || [];
      groupItems.push(acc);
      list.set(group, groupItems);
    }
    return Array.from(list.entries());
  }, [accounts, query, searching]);
  const unread = accounts.reduce(
    (sum, a) => (!accountId || a.id === accountId ? sum + a.unreadCount : sum),
    0,
  );
  return (
    <>
      <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto px-3 pb-3 pt-5">
        <div className="hidden space-y-1 lg:block" aria-label="邮件筛选" role="group">
          {folders.map(({ id, icon: Icon, label }) => (
            <button
              type="button"
              key={id}
              className={cn("folder-row", mode === id && "active")}
              onClick={() => setMode(id)}
              aria-pressed={mode === id}
            >
              <Icon />
              <span>{label}</span>
              {id === "unreadOnly" && unread > 0 && (
                <span className="ml-auto text-[13px] font-semibold tabular-nums text-accent">
                  {unread}
                </span>
              )}
            </button>
          ))}
        </div>
        <div className="mx-2 mb-2 mt-5 hidden items-center justify-between border-t border-line pt-4 lg:flex">
          <span className="text-xs font-medium text-quiet">我的邮箱</span>
          <Link
            href="/admin/accounts?add=choose"
            title="添加邮箱"
            aria-label="添加邮箱"
            className="icon-btn size-7"
          >
            <Plus />
          </Link>
        </div>
        {accounts.length > 8 && (
          <SearchField
            className="mb-3 min-h-8 text-xs"
            value={query}
            onChange={(next) => {
              setQuery(next);
              setSearchClosed(new Set());
            }}
            label="查找邮箱"
            placeholder="查找邮箱"
          />
        )}
        <div className="space-y-3" data-sensitive="">
          {groups.map(([group, rows]) => {
            const open = !(searching ? searchClosed : closed).has(group);
            const toggleGroup = searching ? setSearchClosed : setClosed;
            return (
              <div key={group}>
                <button
                  className="mb-1 flex w-full min-w-0 items-center gap-1 px-1 py-1.5 text-xs font-medium text-quiet hover:text-ink"
                  aria-expanded={open}
                  onClick={() =>
                    toggleGroup((prev) => {
                      const copy = new Set(prev);
                      if (open) copy.add(group);
                      else copy.delete(group);
                      return copy;
                    })
                  }
                >
                  {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                  <span className="truncate">{group}</span>
                  <span className="ml-0.5 tabular-nums">({rows.length})</span>
                </button>
                {open &&
                  rows.map((a) => {
                    const active = a.id === accountId;
                    const isCf = isCloudflareDomainProvider(a.provider);
                    const prefix = isCf ? extractDomainFromWildcard(a.email) : a.email.split("@")[0];
                    const name = a.displayName?.trim() || "";
                    const hasCustomName = isCf
                      ? Boolean(name && name.toLowerCase() !== prefix.toLowerCase())
                      : Boolean(
                          name &&
                            name.toLowerCase() !== a.email.toLowerCase() &&
                            name.toLowerCase() !== prefix.toLowerCase(),
                        );
                    const label = hasCustomName ? name : isCf ? prefix : a.email;
                    const singleLine = !hasCustomName;
                    return (
                      <button
                        type="button"
                        key={a.id}
                        aria-pressed={active}
                        title={a.email}
                        className={cn("mailbox-row", active && "active")}
                        onClick={() => onMailbox(active ? "" : a.id)}
                      >
                        <ProviderIcon provider={a.provider} email={a.email} className="size-[27px]" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">{label}</span>
                          {!singleLine && (
                            <span className="mt-0.5 block truncate text-[11px] font-normal text-quiet">
                              {a.email}
                            </span>
                          )}
                        </span>
                        {a.status === "error" ? (
                          <AlertCircle className="size-4 text-red-600" aria-label="同步异常" />
                        ) : a.status === "paused" ? (
                          <PauseCircle className="size-4 text-amber-700" aria-label="已暂停" />
                        ) : (
                          a.unreadCount > 0 && (
                            <span className="text-xs tabular-nums text-quiet">{a.unreadCount}</span>
                          )
                        )}
                      </button>
                    );
                  })}
              </div>
            );
          })}
          {!groups.length && <p className="hint px-2">没有匹配的邮箱</p>}
        </div>
        <Link
          href="/admin/accounts?add=choose"
          className="btn btn-plain mt-3 w-full justify-start px-2 lg:hidden"
        >
          <MailPlus />
          添加邮箱
        </Link>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line px-5 py-4 text-xs text-quiet">
        <span className="flex items-center gap-2">
          <span className={cn("size-[7px] rounded-full", live ? "bg-emerald-500" : "bg-amber-500")} />
          {live ? "实时接收" : "正在重连"}
        </span>
        <Link href="/admin/accounts" className="hover:text-accent">
          管理邮箱
        </Link>
      </div>
    </>
  );
}
