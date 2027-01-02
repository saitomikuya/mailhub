"use client";

import { useEffect, useRef, useState } from "react";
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
  Pin,
  PinOff,
  ChevronLeft,
  Plus,
  Star,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { extractDomainFromWildcard, isCloudflareDomainProvider } from "@/lib/mail/providers";
import { ProviderIcon } from "../brand";
import { SearchField, Spinner } from "../ui";
import { useDebouncedText, useResource } from "@/lib/client";
import type { FilterMode } from "./model";

export const folders = [
  { id: "all", label: "全部邮件", short: "全部", icon: Inbox },
  { id: "unreadOnly", label: "未读邮件", short: "未读", icon: Mail },
  { id: "starredOnly", label: "星标邮件", short: "星标", icon: Star },
  { id: "hasOtp", label: "验证码", short: "验证码", icon: KeyRound },
  { id: "hasAttachments", label: "有附件", short: "附件", icon: Paperclip },
] as const;

type Summary = Awaited<ReturnType<typeof import("@/lib/inbox-data").getInboxAccounts>>;
type Row = Summary["accounts"][number];
type Rows = { accounts: Row[]; hasNext: boolean };
type Prefs = { pins: string[]; recent: string[]; folds: string[] };
const blank: Prefs = { pins: [], recent: [], folds: [] };
const key = "mailhub:folders:1";
const valid = (s: string) => /^[a-f0-9-]{36}$/.test(s);

function DeferredRows({
  query,
  render,
  summary,
}: {
  query: string;
  render: (r: Row) => React.ReactNode;
  summary?: Summary;
}) {
  const [page, setPage] = useState(1);
  const ref = useRef<HTMLDivElement>(null);
  const rows = useResource<Rows>("/api/accounts?folders=1&" + query + "&page=" + page);
  const previous = useRef(summary);
  useEffect(() => {
    if (previous.current !== summary) {
      previous.current = summary;
      void rows.reload();
    }
  }, [summary, rows.reload]);
  function go(n: number) {
    setPage(n);
    ref.current?.scrollIntoView({ block: "nearest" });
  }
  return (
    <div ref={ref}>
      {rows.loading ? (
        <Spinner />
      ) : rows.error ? (
        <button className="link" onClick={rows.reload}>
          加载失败，重试
        </button>
      ) : rows.data?.accounts.length ? (
        rows.data.accounts.map(render)
      ) : (
        <p className="hint px-2">没有匹配的邮箱</p>
      )}
      {(page > 1 || rows.data?.hasNext) && (
        <div className="flex items-center justify-center gap-2 text-xs text-quiet">
          <button
            aria-label="上一页邮箱"
            className="icon-btn"
            disabled={page <= 1}
            onClick={() => go(page - 1)}
          >
            <ChevronLeft />
          </button>
          第 {page} 页
          <button
            aria-label="下一页邮箱"
            className="icon-btn"
            disabled={!rows.data?.hasNext}
            onClick={() => go(page + 1)}
          >
            <ChevronRight />
          </button>
        </div>
      )}
    </div>
  );
}

export function MailFolders({
  summary,
  mode,
  setMode,
  accountId,
  onMailbox,
  live,
}: {
  summary?: Summary;
  mode: FilterMode;
  setMode: (m: FilterMode) => void;
  accountId: string;
  onMailbox: (id: string) => void;
  live: boolean;
}) {
  const [prefs, setPrefs] = useState(blank);
  const [query, setQuery] = useState("");
  const [groupsPage, setGroupsPage] = useState(0);
  const term = useDebouncedText(query, 180);
  const groups = summary?.groups ?? [];
  const accounts = summary?.accounts ?? [];
  const big = (summary?.total ?? 0) > 30;
  const unread = accountId
    ? (accounts.find((r) => r.id === accountId)?.unreadCount ?? 0)
    : (summary?.unread ?? 0);
  useEffect(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(key) || "null") as Prefs | null;
      if (raw && [raw.pins, raw.recent, raw.folds].every(Array.isArray))
        setPrefs({
          pins: raw.pins.filter(valid).slice(0, 8),
          recent: raw.recent.filter(valid).slice(0, 5),
          folds: raw.folds.filter((s) => /^[a-f0-9]{20}$/.test(s)).slice(0, 80),
        });
    } catch {
      /* private browsing */
    }
  }, []);
  function save(next: Prefs) {
    setPrefs(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* in-memory only */
    }
  }
  function choose(a: Row) {
    if (a.id !== accountId)
      save({ ...prefs, recent: [a.id, ...prefs.recent.filter((id) => id !== a.id)].slice(0, 5) });
    onMailbox(a.id === accountId ? "" : a.id);
  }
  const wanted = [...new Set([...prefs.pins, ...prefs.recent, accountId])].filter(valid);
  const missing = wanted.filter((id) => !accounts.some((a) => a.id === id));
  const shortcuts = useResource<Rows>(
    big && missing.length ? "/api/accounts?folders=1&ids=" + missing.join(",") : null,
  );
  const lookup = new Map([...(shortcuts.data?.accounts ?? []), ...accounts].map((r) => [r.id, r]));
  const resolve = (list: string[]) =>
    list.flatMap((id) => (lookup.has(id) ? [lookup.get(id)!] : []));
  const pinned = resolve(prefs.pins);
  const recent = resolve(wanted.filter((id) => !prefs.pins.includes(id)));
  const visibleGroups = groups.slice(groupsPage * 20, groupsPage * 20 + 20);
  function render(a: Row) {
    const active = a.id === accountId;
    const isCf = isCloudflareDomainProvider(a.provider);
    const prefix = isCf ? extractDomainFromWildcard(a.email) : a.email.split("@")[0];
    const name = a.displayName.trim();
    const labeled = !!(
      name &&
      name.toLowerCase() !== prefix.toLowerCase() &&
      name.toLowerCase() !== a.email.toLowerCase()
    );
    const pinned = prefs.pins.includes(a.id);
    const pinLabel = pinned
      ? "取消固定"
      : prefs.pins.length >= 8
        ? "最多固定 8 个邮箱"
        : "固定邮箱";
    return (
      <div
        key={a.id}
        className="group/row flex min-w-0 items-center rounded-xl [content-visibility:auto] [contain-intrinsic-size:auto_46px] hover:bg-[#edf1f8]"
      >
        <button
          type="button"
          aria-pressed={active}
          title={a.email}
          className={cn("mailbox-row !min-h-11 min-w-0 flex-1", active && "active")}
          onClick={() => choose(a)}
        >
          <ProviderIcon provider={a.provider} email={a.email} className="size-[26px]" />
          <span className="min-w-0 flex-1">
            <span className="block truncate">{labeled ? name : isCf ? prefix : a.email}</span>
            {labeled && (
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
        <button
          type="button"
          aria-label={pinLabel + " " + a.email}
          title={pinLabel}
          disabled={!pinned && prefs.pins.length >= 8}
          className={cn(
            "grid size-11 shrink-0 place-items-center rounded-lg text-quiet hover:text-accent lg:w-7",
            pinned
              ? "text-accent"
              : "lg:opacity-0 lg:group-hover/row:opacity-100 lg:focus-visible:opacity-100",
          )}
          onClick={() =>
            save({
              ...prefs,
              pins: pinned ? prefs.pins.filter((id) => id !== a.id) : [...prefs.pins, a.id],
            })
          }
        >
          {pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
        </button>
      </div>
    );
  }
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
        {(summary?.total ?? 0) > 8 && (
          <SearchField
            className="mb-3 min-h-9 text-xs"
            value={query}
            onChange={setQuery}
            label="查找邮箱"
            placeholder="查找邮箱"
          />
        )}
        <div className="space-y-3" data-sensitive="">
          {term !== query.trim() ? (
            <Spinner />
          ) : term ? (
            <DeferredRows
              key={term}
              query={"q=" + encodeURIComponent(term)}
              summary={summary}
              render={render}
            />
          ) : (
            <>
              {!!pinned.length && (
                <div>
                  <div className="px-2 pb-1 text-xs font-medium text-quiet">固定邮箱</div>
                  {pinned.map(render)}
                </div>
              )}
              {big && !!recent.length && (
                <div>
                  <div className="px-2 pb-1 text-xs font-medium text-quiet">最近使用</div>
                  {recent.map(render)}
                </div>
              )}
              {visibleGroups.map((g) => {
                const open = big ? prefs.folds.includes(g.id) : !prefs.folds.includes(g.id);
                return (
                  <div key={g.id}>
                    <button
                      type="button"
                      className="mb-1 flex min-h-9 w-full min-w-0 items-center gap-1 px-1 py-1.5 text-xs font-medium text-quiet hover:text-ink"
                      aria-expanded={open}
                      onClick={() =>
                        save({
                          ...prefs,
                          folds: prefs.folds.includes(g.id)
                            ? prefs.folds.filter((f) => f !== g.id)
                            : [g.id, ...prefs.folds].slice(0, big ? 3 : 80),
                        })
                      }
                    >
                      {open ? (
                        <ChevronDown className="size-3.5" />
                      ) : (
                        <ChevronRight className="size-3.5" />
                      )}
                      <span className="truncate">{g.name || "未分组"}</span>
                      <span className="ml-auto tabular-nums">{g.n}</span>
                    </button>
                    {open &&
                      (big ? (
                        <DeferredRows
                          query={"group=" + encodeURIComponent(g.name)}
                          summary={summary}
                          render={render}
                        />
                      ) : (
                        accounts
                          .filter((a) => a.groupName === g.name && !prefs.pins.includes(a.id))
                          .map(render)
                      ))}
                  </div>
                );
              })}
              {groups.length > 20 && (
                <div className="flex justify-between text-xs text-quiet">
                  <button disabled={!groupsPage} onClick={() => setGroupsPage((n) => n - 1)}>
                    上一组
                  </button>
                  <span>
                    {groupsPage + 1} / {Math.ceil(groups.length / 20)}
                  </span>
                  <button
                    disabled={(groupsPage + 1) * 20 >= groups.length}
                    onClick={() => setGroupsPage((n) => n + 1)}
                  >
                    下一组
                  </button>
                </div>
              )}
            </>
          )}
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
          <span
            className={cn("size-[7px] rounded-full", live ? "bg-emerald-500" : "bg-amber-500")}
          />
          {live ? "实时接收" : "正在重连"}
        </span>
        <Link href="/admin/accounts" className="hover:text-accent">
          管理邮箱
        </Link>
      </div>
    </>
  );
}
