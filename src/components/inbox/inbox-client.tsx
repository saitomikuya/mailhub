"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  AlertCircle,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Inbox,
  Keyboard,
  Mail,
  MailOpen,
  Menu as MenuIcon,
  Plus,
  RefreshCw,
  Search,
  Star,
  StarOff,
  Trash2,
  X,
} from "lucide-react";
import { useToast } from "@/components/toast";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Empty, Feedback, IconButton, Menu, Modal, SkeletonRows, Spinner } from "@/components/ui";
import { MailFolders, folders } from "@/components/inbox/folders";
import { MessageRow } from "@/components/inbox/message-row";
import { MessageReader } from "@/components/inbox/reader";
import { useMailEvents } from "@/components/inbox/use-live";
import { useSync } from "@/components/inbox/use-sync";
import type {
  BulkAction,
  FlagPatch,
  FullMessage,
  Mailbox,
  MessagePage,
  FilterMode,
} from "@/components/inbox/model";
import { messageOf, prefetchResource, requestJson, sendJson, useDebouncedText, useResource } from "@/lib/client";
import { isCloudflareDomainProvider, isSyncableProvider } from "@/lib/mail/providers";
import { cn } from "@/lib/utils";
import type { EmailFilters } from "@/lib/email-filters";
import "@/app/admin/inbox.css";

const PAGE_SIZE = 30;
const DETAIL_CACHE_LIMIT = 30;
const ACCOUNTS_PATH = "/api/accounts?inbox=1";

const shortcuts = [
  ["/", "搜索"],
  ["j / k", "下一封 / 上一封"],
  ["s", "切换星标"],
  ["u", "切换已读状态"],
  ["r", "刷新列表"],
  ["Esc", "返回列表"],
  ["?", "快捷键"],
];
type Confirmation = {
  title: string;
  description: string;
  ids: string[];
  action: "delete" | "markAllRead";
  scope?: EmailFilters;
  expected?: number;
};

type InboxAccountsResponse = { accounts: Mailbox[] };

export function AdminInboxClient({
  initialAccounts,
  initialList,
  initialListKey,
  initialDetail,
}: {
  initialAccounts?: Mailbox[];
  initialList?: MessagePage;
  initialListKey?: string;
  initialDetail?: FullMessage | null;
}) {
  const params = useSearchParams();
  const toast = useToast();
  const [search, setSearch] = useState("");
  const query = useDebouncedText(search);
  const [recipient, setRecipient] = useState("");
  const recipientQuery = useDebouncedText(recipient);
  const [page, setPage] = useState(1);
  const [mode, setMode] = useState<FilterMode>("all");
  const [selected, setSelected] = useState<string[]>([]);
  const [showFolders, setShowFolders] = useState(false);
  const [showKeys, setShowKeys] = useState(false);
  const [dismissed, setDismissed] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const searchEl = useRef<HTMLInputElement>(null);
  const listEl = useRef<HTMLDivElement>(null);
  const detailCacheRef = useRef<Map<string, FullMessage>>(new Map());
  const prefetchRef = useRef<Map<string, Promise<FullMessage | undefined>>>(new Map());
  const inflightFlagRef = useRef(new Set<string>());
  const cacheSeededRef = useRef(false);

  if (!cacheSeededRef.current && initialDetail) {
    cacheSeededRef.current = true;
    detailCacheRef.current.set(initialDetail.id, initialDetail);
  }

  const putDetailCache = useCallback((email: FullMessage) => {
    const cache = detailCacheRef.current;
    if (cache.has(email.id)) cache.delete(email.id);
    cache.set(email.id, email);
    while (cache.size > DETAIL_CACHE_LIMIT) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }, []);

  const prefetchEmail = useCallback(
    (emailId: string) => {
      if (!emailId || detailCacheRef.current.has(emailId) || prefetchRef.current.has(emailId)) return;
      const promise = requestJson<{ email: FullMessage }>(
        "/api/emails/" + encodeURIComponent(emailId),
      )
        .then(({ email }) => {
          putDetailCache(email);
          return email;
        })
        .catch(() => undefined)
        .finally(() => {
          prefetchRef.current.delete(emailId);
        });
      prefetchRef.current.set(emailId, promise);
    },
    [putDetailCache],
  );

  const accountId = params.get("accountId") || "";
  const id = params.get("mail") || "";
  const compact = Boolean(id);
  const accounts = useResource<InboxAccountsResponse>(
    ACCOUNTS_PATH,
    initialAccounts ? { key: ACCOUNTS_PATH, value: { accounts: initialAccounts } } : undefined,
  );
  const mailboxes = accounts.data?.accounts || [];
  const activeBox = mailboxes.find((a) => a.id === accountId);
  const isCfDomain = !!activeBox && isCloudflareDomainProvider(activeBox.provider);
  const filters: EmailFilters = {
    ...(accountId ? { accountId } : {}),
    ...(query ? { q: query } : {}),
    ...(isCfDomain && recipientQuery ? { recipient: recipientQuery } : {}),
    ...(mode !== "all" ? { [mode]: true } : {}),
  };
  const qs = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
  for (const [key, value] of Object.entries(filters)) qs.set(key, String(value));
  const listKey = qs.toString();
  const listPath = "/api/emails?" + listKey;
  const detailPath = id ? "/api/emails/" + encodeURIComponent(id) : null;
  const cachedDetail = id ? detailCacheRef.current.get(id) : undefined;

  const list = useResource<MessagePage>(
    listPath,
    initialList && initialListKey ? { key: "/api/emails?" + initialListKey, value: initialList } : undefined,
    { keepPrevious: true },
  );
  const detail = useResource<{ email: FullMessage }>(
    detailPath,
    detailPath && cachedDetail ? { key: detailPath, value: { email: cachedDetail } } : undefined,
  );
  const recipientSuggestions = useResource<{ recipients: string[] }>(
    isCfDomain && activeBox ? "/api/accounts/" + encodeURIComponent(activeBox.id) + "/recipients" : null,
  );

  useEffect(() => {
    if (detail.data?.email) {
      putDetailCache(detail.data.email);
    }
  }, [detail.data?.email, putDetailCache]);

  const items = list.data?.emails || [];
  const total = list.data?.total || 0;
  const count = list.data?.unread || 0;
  const maxPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const emptyMailbox =
    !list.loading &&
    !list.switching &&
    !list.error &&
    total === 0 &&
    !query &&
    !recipientQuery &&
    mode === "all" &&
    Boolean(activeBox);

  useEffect(() => {
    if (!list.data || list.switching || page >= maxPage) return;
    const nextQs = new URLSearchParams(qs);
    nextQs.set("page", String(page + 1));
    prefetchResource<MessagePage>("/api/emails?" + nextQs.toString());
  }, [list.data, list.switching, page, maxPage, listKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const inError =
    activeBox?.status === "error"
      ? activeBox
      : !activeBox
        ? mailboxes.find((a) => a.status === "error")
        : null;
  const reload = useCallback(() => {
    void list.reload();
    void accounts.reload();
  }, [list.reload, accounts.reload]);
  const connected = useMailEvents((revalidate) => {
    reload();
    if (revalidate) {
      detailCacheRef.current.clear();
      if (id) void detail.reload();
    }
  });
  const { sync, syncing } = useSync(reload);

  function setView(box: string, mail: string, push = false) {
    const url = new URL("/admin", window.location.href);
    if (box) url.searchParams.set("accountId", box);
    if (mail) url.searchParams.set("mail", mail);
    if (push) window.history.pushState({ mailview: true }, "", url);
    else window.history.replaceState({ mailview: !!mail && window.history.state?.mailview }, "", url);
    if (!mail) setExpanded(false);
  }
  function open(mail: string) {
    setView(accountId, mail, !id);
  }
  function close() {
    if (window.history.state?.mailview) window.history.back();
    else setView(accountId, "");
    setExpanded(false);
  }
  function reset(nextMode: FilterMode = mode, box = accountId) {
    setView(box, "");
    setPage(1);
    setMode(nextMode);
    if (box !== accountId) setRecipient("");
    setSelected([]);
    setShowFolders(false);
  }
  function resetAll() {
    reset("all", "");
    setSearch("");
    setRecipient("");
  }
  useEffect(() => {
    setSelected([]);
    listEl.current?.scrollTo(0, 0);
  }, [listKey]);
  useEffect(() => {
    if (list.data && page > maxPage) setPage(maxPage);
  }, [list.data, page, maxPage]);
  useEffect(() => {
    if (!id) {
      setExpanded(false);
      return;
    }
    const row = listEl.current?.querySelector<HTMLElement>(`[data-message="${CSS.escape(id)}"]`);
    row?.scrollIntoView({ block: "nearest" });
  }, [id, list.data]);
  useEffect(() => {
    const visible = list.data?.emails;
    if (visible) setSelected((prev) => prev.filter((x) => visible.some((m) => m.id === x)));
  }, [list.data]);
  const allChecked = items.length > 0 && selected.length === items.length;

  const change = useCallback(
    async (mailId: string, patch: FlagPatch) => {
      if (inflightFlagRef.current.has(mailId)) return;
      const listItem = list.data?.emails.find((m) => m.id === mailId);
      const cachedItem = detailCacheRef.current.get(mailId);
      const beforeIsRead = listItem?.isRead ?? cachedItem?.isRead;
      const beforeIsStarred = listItem?.isStarred ?? cachedItem?.isStarred;
      const targetAccountId = listItem?.accountId ?? cachedItem?.accountId;
      const rollbackPatch: FlagPatch = {};
      if (patch.isRead !== undefined && beforeIsRead !== undefined) rollbackPatch.isRead = beforeIsRead;
      if (patch.isStarred !== undefined && beforeIsStarred !== undefined) {
        rollbackPatch.isStarred = beforeIsStarred;
      }

      const applyLocal = (nextPatch: FlagPatch, prevReadVal: boolean | undefined) => {
        const diff =
          nextPatch.isRead === undefined || prevReadVal === undefined || nextPatch.isRead === prevReadVal
            ? 0
            : nextPatch.isRead
              ? -1
              : 1;
        const cached = detailCacheRef.current.get(mailId);
        if (cached) detailCacheRef.current.set(mailId, { ...cached, ...nextPatch });
        list.update((prev) => {
          const before = prev.emails.find((m) => m.id === mailId);
          if (!before) return prev;
          const rowDiff =
            nextPatch.isRead === undefined || nextPatch.isRead === before.isRead
              ? 0
              : nextPatch.isRead
                ? -1
                : 1;
          return {
            ...prev,
            unread: Math.max(0, prev.unread + rowDiff),
            emails: prev.emails.map((m) => (m.id === mailId ? { ...m, ...nextPatch } : m)),
          };
        });
        detail.update((prev) =>
          prev.email.id === mailId ? { email: { ...prev.email, ...nextPatch } } : prev,
        );
        if (diff !== 0 && targetAccountId) {
          accounts.update((prev) => ({
            accounts: prev.accounts.map((a) =>
              a.id === targetAccountId ? { ...a, unreadCount: Math.max(0, a.unreadCount + diff) } : a,
            ),
          }));
        }
      };

      // Optimistic update for instant 0ms feedback.
      applyLocal(patch, beforeIsRead);
      inflightFlagRef.current.add(mailId);
      try {
        await sendJson("/api/emails/" + mailId, patch, "PATCH");
        if (patch.isRead !== undefined && !targetAccountId) {
          void accounts.reload();
        }
        if (
          (patch.isRead !== undefined && mode === "unreadOnly") ||
          (patch.isStarred !== undefined && mode === "starredOnly") ||
          list.refreshing
        ) {
          void list.reload();
        }
      } catch (e) {
        if (Object.keys(rollbackPatch).length > 0) {
          applyLocal(rollbackPatch, patch.isRead ?? beforeIsRead);
        } else {
          void reload();
        }
        toast.error(messageOf(e));
      } finally {
        inflightFlagRef.current.delete(mailId);
      }
    },
    [
      accounts.reload,
      accounts.update,
      detail.update,
      list.data?.emails,
      list.reload,
      list.update,
      list.refreshing,
      mode,
      reload,
      toast,
    ],
  );
  const autoRead = useRef("");
  const mail = detail.data?.email ?? cachedDetail;
  const preview = items.find((m) => m.id === id);
  const currentIdx = id ? items.findIndex((m) => m.id === id) : -1;
  const prevItem = currentIdx > 0 ? items[currentIdx - 1] : undefined;
  const nextItem = currentIdx >= 0 && currentIdx < items.length - 1 ? items[currentIdx + 1] : undefined;
  useEffect(() => {
    if (!id) autoRead.current = "";
    if (mail?.id === id && autoRead.current !== id) {
      autoRead.current = id;
      if (!mail.isRead) void change(id, { isRead: true });
    }
  }, [mail, id, change]);

  async function bulk(action: BulkAction, ids = selected, scope?: EmailFilters, expected?: number) {
    if (bulkBusy) return;
    const isOptimisticFlag =
      action === "markRead" || action === "markUnread" || action === "star" || action === "unstar";
    const snapshotList = list.data;
    const snapshotAccounts = accounts.data;
    const targetIds = new Set(ids);

    if (isOptimisticFlag && ids.length > 0) {
      const optPatch: FlagPatch =
        action === "markRead"
          ? { isRead: true }
          : action === "markUnread"
            ? { isRead: false }
            : action === "star"
              ? { isStarred: true }
              : { isStarred: false };
      const deltas = new Map<string, number>();
      let totalDiff = 0;
      if (optPatch.isRead !== undefined) {
        for (const m of list.data?.emails ?? []) {
          if (!targetIds.has(m.id) || m.isRead === optPatch.isRead) continue;
          const d = optPatch.isRead ? -1 : 1;
          totalDiff += d;
          deltas.set(m.accountId, (deltas.get(m.accountId) ?? 0) + d);
        }
      }
      list.update((prev) => ({
        ...prev,
        unread: Math.max(0, prev.unread + totalDiff),
        emails: prev.emails.map((m) => (targetIds.has(m.id) ? { ...m, ...optPatch } : m)),
      }));
      if (deltas.size > 0) {
        accounts.update((prev) => ({
          accounts: prev.accounts.map((a) => {
            const d = deltas.get(a.id);
            return d ? { ...a, unreadCount: Math.max(0, a.unreadCount + d) } : a;
          }),
        }));
      }
      for (const mid of ids) {
        const c = detailCacheRef.current.get(mid);
        if (c) detailCacheRef.current.set(mid, { ...c, ...optPatch });
      }
      if (id && targetIds.has(id)) {
        detail.update((prev) =>
          targetIds.has(prev.email.id) ? { email: { ...prev.email, ...optPatch } } : prev,
        );
      }
      setSelected([]);
    }

    setBulkBusy(true);
    try {
      const res = await sendJson<{ affected: number }>(
        "/api/emails/bulk",
        action === "markAllRead" ? { action, ...scope, expected } : { action, ids },
      );
      if (action === "markAllRead") {
        detailCacheRef.current.clear();
      } else {
        for (const removedId of ids) detailCacheRef.current.delete(removedId);
      }
      if (action === "delete" && ids.includes(id)) setView(accountId, "");
      else if (mail && (ids.includes(id) || action === "markAllRead")) void detail.reload();
      toast.success(
        action === "delete"
          ? `已删除 ${res.affected} 封邮件`
          : action === "markAllRead"
            ? `已将 ${res.affected} 封邮件标为已读`
            : `已更新 ${res.affected} 封邮件`,
      );
      setSelected([]);
    } catch (e) {
      if (isOptimisticFlag && snapshotList) list.update(() => snapshotList);
      if (isOptimisticFlag && snapshotAccounts) accounts.update(() => snapshotAccounts);
      toast.error(messageOf(e));
    } finally {
      setBulkBusy(false);
      setConfirm(null);
      reload();
    }
  }
  function remove(ids: string[]) {
    setConfirm({
      title: ids.length === 1 ? "删除这封邮件？" : `删除 ${ids.length} 封邮件？`,
      description: "邮件会从 MailHub 移除。启用同步的直连邮箱也将尝试移入回收站。",
      ids,
      action: "delete",
    });
  }
  function markAll() {
    const box = activeBox?.email || "所有邮箱";
    const scope = [
      box,
      folders.find((f) => f.id === mode)?.label,
      isCfDomain && recipientQuery && "收件地址「" + recipientQuery + "」",
      query && "搜索「" + query + "」",
    ]
      .filter(Boolean)
      .join(" · ");
    setConfirm({
      title: `将 ${count} 封邮件标为已读？`,
      description: scope + "\n仅更改 MailHub 中符合条件的未读邮件，包括其他分页。",
      ids: [],
      action: "markAllRead",
      scope: filters,
      expected: count,
    });
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (
        e.metaKey ||
        e.altKey ||
        e.ctrlKey ||
        e.isComposing ||
        document.querySelector("dialog[open],.floating-menu")
      )
        return;
      const target = e.target as HTMLElement;
      if (target.closest("input,textarea,select,[contenteditable=true]")) return;
      if (e.key === "/") {
        e.preventDefault();
        if (id && window.innerWidth < 1024) setView(accountId, "");
        requestAnimationFrame(() => searchEl.current?.focus());
      } else if (e.key === "?") {
        e.preventDefault();
        setShowKeys(true);
      } else if (e.key === "Escape") {
        if (selected.length) setSelected([]);
        else if (id) close();
        else if (search) setSearch("");
      } else if (e.key === "r") {
        e.preventDefault();
        reload();
      } else if (["j", "k", "ArrowUp", "ArrowDown"].includes(e.key)) {
        e.preventDefault();
        const down = e.key === "j" || e.key === "ArrowDown";
        const current = items.findIndex((m) => m.id === id);
        const index =
          current < 0
            ? down
              ? 0
              : items.length - 1
            : Math.max(0, Math.min(items.length - 1, current + (down ? 1 : -1)));
        if (items[index]) open(items[index].id);
      } else if (e.key === "s" && mail) void change(mail.id, { isStarred: !mail.isStarred });
      else if (e.key === "u" && mail) void change(mail.id, { isRead: !mail.isRead });
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const sidebar = (
    <MailFolders
      accounts={mailboxes}
      mode={mode}
      setMode={(v) => reset(v)}
      accountId={accountId}
      onMailbox={(v) => reset(mode, v)}
      live={connected}
    />
  );
  const folderName = folders.find((f) => f.id === mode)!.label;
  const canSync = activeBox
    ? activeBox.status !== "paused" &&
      (isSyncableProvider(activeBox.provider) ||
        (activeBox.provider === "forward_virtual" && Boolean(activeBox.parentCatchAllId)))
    : mailboxes.some((a) => a.status !== "paused" && isSyncableProvider(a.provider));
  if (accounts.data && !mailboxes.length)
    return (
      <div className="flex h-full items-center justify-center bg-white">
        <Empty title="添加第一个邮箱" icon={<Inbox />}>
          <p className="max-w-[22rem] px-3 leading-6">
            接入 Gmail、Outlook、IMAP 或转发地址，在这里统一收信。
          </p>
          <Link className="btn btn-primary mt-2" href="/admin/accounts?add=choose">
            <Plus />
            添加邮箱
          </Link>
        </Empty>
      </div>
    );

  return (
    <div
      className={cn(
        "inbox",
        compact && "is-reading",
        expanded && id && "expanded",
        accountId && !isCfDomain && "single-box",
      )}
    >
      <aside className="inbox-sidebar" aria-label="邮箱和筛选">
        {sidebar}
      </aside>
      {showFolders && (
        <Modal
          title="选择邮箱"
          className="mobile-folder-modal"
          bodyClass="flex flex-col p-0 sm:p-0"
          onClose={() => setShowFolders(false)}
        >
          {sidebar}
        </Modal>
      )}
      <section className="mail-list" aria-label="邮件列表">
        {(list.switching || (list.refreshing && !list.loading)) && (
          <span className="list-progress" aria-hidden />
        )}
        <div className="mail-list-inner">
          <div className="list-head">
            <div className="list-heading">
              <IconButton
                label="选择邮箱"
                className="mailbox-toggle"
                onClick={() => setShowFolders(true)}
              >
                <MenuIcon />
              </IconButton>
              <h1>{folderName}</h1>
              <span className="count-label tabular-nums">{list.loading ? "…" : total}</span>
              {activeBox && (
                <button
                  className="account-chip"
                  onClick={() => reset(mode, "")}
                  aria-label={(activeBox.displayName || activeBox.email) + "，清除邮箱筛选"}
                  title={activeBox.email}
                  data-sensitive=""
                >
                  <span className="truncate">{activeBox.displayName || activeBox.email}</span>
                  <X className="size-3.5" />
                </button>
              )}
            </div>
            <div className="search-field inbox-search">
              <Search />
              <input
                ref={searchEl}
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setSelected([]);
                  setPage(1);
                  if (id) setView(accountId, "");
                }}
                maxLength={300}
                aria-label="搜索邮件"
                placeholder="搜索主题、发件人或正文"
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setSearch("");
                    setPage(1);
                    e.currentTarget.blur();
                  }
                }}
              />
              {search ? (
                <IconButton
                  label="清除搜索"
                  onClick={() => {
                    setSearch("");
                    setPage(1);
                  }}
                >
                  <X />
                </IconButton>
              ) : (
                <kbd>/</kbd>
              )}
            </div>
            <button
              className="btn sync-button"
              title={canSync ? "从邮箱获取新邮件" : "刷新列表"}
              disabled={!!syncing}
              onClick={() => (canSync ? void sync(accountId || undefined) : reload())}
            >
              <RefreshCw className={cn(!!syncing && "animate-spin")} />
              <span>{syncing ? "同步中" : canSync ? "同步邮件" : "刷新"}</span>
            </button>
          </div>
          <div className="quick-folders">
            {folders.map((f) => (
              <button type="button" key={f.id} onClick={() => reset(f.id)} aria-pressed={mode === f.id}>
                {f.short}
              </button>
            ))}
          </div>
          {isCfDomain && !emptyMailbox && (
            <div className="flex flex-wrap items-center gap-2 border-b border-line bg-[#f8faff] px-[var(--gutter)] py-2 text-xs">
              <div className="relative flex min-w-[200px] flex-1 items-center sm:max-w-[280px]">
                <input
                  type="text"
                  list="cf-recipient-list"
                  value={recipient}
                  onChange={(e) => {
                    setRecipient(e.target.value);
                    setSelected([]);
                    setPage(1);
                    if (id) setView(accountId, "");
                  }}
                  maxLength={254}
                  aria-label="按收件地址筛选"
                  placeholder={"按收件地址筛选，如 netflix@" + (activeBox?.displayName || "domain.com")}
                  className="control h-8 min-h-0 bg-white pr-7 text-xs"
                />
                {recipient && (
                  <button
                    type="button"
                    aria-label="清除收件地址筛选"
                    onClick={() => {
                      setRecipient("");
                      setPage(1);
                    }}
                    className="absolute right-1.5 text-quiet hover:text-ink"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
                <datalist id="cf-recipient-list">
                  {(recipientSuggestions.data?.recipients || []).map((addr) => (
                    <option key={addr} value={addr} />
                  ))}
                </datalist>
              </div>
              {!!recipientSuggestions.data?.recipients?.length && (
                <div className="flex flex-wrap items-center gap-1" data-sensitive="">
                  {recipientSuggestions.data.recipients.slice(0, 6).map((addr) => {
                    const active = recipient.trim().toLowerCase() === addr.toLowerCase();
                    return (
                      <button
                        key={addr}
                        type="button"
                        onClick={() => {
                          setRecipient(active ? "" : addr);
                          setSelected([]);
                          setPage(1);
                          if (id) setView(accountId, "");
                        }}
                        className={cn(
                          "max-w-[190px] truncate rounded-md border px-2 py-0.5 text-[11px] transition-colors",
                          active
                            ? "border-accent bg-[#e4ecff] font-medium text-accent"
                            : "border-line bg-white text-quiet hover:border-slate-300 hover:text-ink",
                        )}
                        title={addr}
                      >
                        {addr}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
          {accounts.error && (
            <Feedback error={accounts.error} retry={accounts.reload} className="mx-3 mb-2" />
          )}
          {inError && dismissed !== inError.id && (
            <div className="mx-4 mb-2 flex items-center gap-1 rounded-lg bg-amber-50 pl-3 pr-1 text-xs text-amber-900">
              <Link
                className="flex min-w-0 flex-1 items-center gap-2 py-2"
                href="/admin/accounts?status=error"
              >
                <AlertCircle className="size-4" />
                <span className="min-w-0 flex-1 truncate" data-sensitive="">
                  {inError.email} 同步异常
                </span>
                查看
              </Link>
              <IconButton label="忽略此次提示" onClick={() => setDismissed(inError.id)}>
                <X />
              </IconButton>
            </div>
          )}
          {!emptyMailbox && (
            <div className="list-actions">
              <label className="list-select" title={allChecked ? "取消全选" : "选择本页"}>
                <input
                  type="checkbox"
                  aria-label="选择本页"
                  checked={allChecked}
                  ref={(node) => {
                    if (node) node.indeterminate = !!selected.length && !allChecked;
                  }}
                  onChange={(e) => setSelected(e.target.checked ? items.map((m) => m.id) : [])}
                  disabled={!items.length || bulkBusy}
                />
                <span>{selected.length ? "已选 " + selected.length : "选择本页"}</span>
              </label>
              {selected.length > 0 ? (
                <div className="flex items-center gap-0.5">
                  <IconButton label="标为已读" onClick={() => void bulk("markRead")} disabled={bulkBusy}>
                    <MailOpen />
                  </IconButton>
                  <IconButton label="标为未读" onClick={() => void bulk("markUnread")} disabled={bulkBusy}>
                    <Mail />
                  </IconButton>
                  <IconButton label="添加星标" onClick={() => void bulk("star")} disabled={bulkBusy}>
                    <Star />
                  </IconButton>
                  <IconButton label="取消星标" onClick={() => void bulk("unstar")} disabled={bulkBusy}>
                    <StarOff />
                  </IconButton>
                  <IconButton
                    label="删除所选邮件"
                    onClick={() => remove(selected)}
                    disabled={bulkBusy}
                    className="text-red-600"
                  >
                    <Trash2 />
                  </IconButton>
                  <IconButton label="取消选择" onClick={() => setSelected([])}>
                    <X />
                  </IconButton>
                </div>
              ) : (
                <>
                  {count > 0 && !list.error && query === search.trim() && (
                    <button
                      type="button"
                      className="btn btn-plain btn-sm px-2 text-quiet hover:text-accent"
                      onClick={markAll}
                    >
                      <CheckCheck />
                      <span>全部已读</span>
                    </button>
                  )}
                  <Menu label="列表操作" align="left">
                    <button disabled={!count || !!list.error || query !== search.trim()} onClick={markAll}>
                      <CheckCheck />
                      全部标为已读
                    </button>
                    <button onClick={() => setShowKeys(true)}>
                      <Keyboard />
                      键盘快捷键
                    </button>
                  </Menu>
                  <div className="pager">
                    {list.refreshing && !list.loading && <Spinner className="size-3.5 text-accent" />}
                    <span>
                      {total
                        ? `${(page - 1) * PAGE_SIZE + 1}–${Math.min(page * PAGE_SIZE, total)} / ${total}`
                        : ""}
                    </span>
                    <IconButton
                      label="上一页"
                      disabled={page <= 1 || list.loading}
                      onClick={() => {
                        if (id) setView(accountId, "");
                        setPage(page - 1);
                      }}
                    >
                      <ChevronLeft />
                    </IconButton>
                    <IconButton
                      label="下一页"
                      disabled={page >= maxPage || list.loading}
                      onClick={() => {
                        if (id) setView(accountId, "");
                        setPage(page + 1);
                      }}
                    >
                      <ChevronRight />
                    </IconButton>
                  </div>
                </>
              )}
            </div>
          )}
          {list.error && <Feedback className="mx-4 my-2" error={list.error} retry={list.reload} />}
          <div
            className={cn(
              "mail-items custom-scrollbar transition-opacity duration-150",
              list.switching && "opacity-60",
            )}
            ref={listEl}
            aria-busy={list.loading || list.switching}
          >
            {list.loading ? (
              <SkeletonRows rows={8} avatar className="[&>div]:px-[var(--gutter)]" />
            ) : !items.length && !list.error ? (
              <Empty
                title={
                  query || recipientQuery || mode !== "all"
                    ? "没有匹配的邮件"
                    : isCfDomain
                      ? "等待接收邮件"
                      : "暂无邮件"
                }
              >
                {emptyMailbox && isCfDomain && (
                  <p className="max-w-sm text-[13px] leading-6 text-quiet">
                    发往 <code>{activeBox?.email}</code> 的邮件到达后会自动显示在这里。
                  </p>
                )}
                {emptyMailbox && !isCfDomain && canSync && (
                  <button
                    className="btn btn-primary mt-1"
                    disabled={!!syncing}
                    onClick={() => void sync(accountId || undefined)}
                  >
                    <RefreshCw className={cn(!!syncing && "animate-spin")} />
                    立即同步
                  </button>
                )}
                {(query || recipientQuery || mode !== "all" || accountId) && (
                  <button className="link" onClick={resetAll}>
                    {emptyMailbox ? "查看全部邮箱" : "清除筛选"}
                  </button>
                )}
              </Empty>
            ) : (
              items.map((item) => (
                <MessageRow
                  key={item.id}
                  item={item}
                  active={id === item.id}
                  checked={selected.includes(item.id)}
                  selecting={!!selected.length}
                  disabled={bulkBusy}
                  onSelect={() =>
                    setSelected((prev) =>
                      prev.includes(item.id) ? prev.filter((x) => x !== item.id) : [...prev, item.id],
                    )
                  }
                  onOpen={() => open(item.id)}
                  onPrefetch={() => prefetchEmail(item.id)}
                  onStar={() => void change(item.id, { isStarred: !item.isStarred })}
                />
              ))
            )}
          </div>
        </div>
      </section>
      {id && (
        <MessageReader
          email={mail}
          preview={preview}
          error={detail.error}
          retry={detail.reload}
          close={close}
          expanded={expanded}
          setExpanded={setExpanded}
          busy={bulkBusy}
          change={(patch) => void change(id, patch)}
          remove={() => remove([id])}
          onPrev={prevItem ? () => open(prevItem.id) : undefined}
          onNext={nextItem ? () => open(nextItem.id) : undefined}
        />
      )}
      {showKeys && (
        <Modal title="键盘快捷键" onClose={() => setShowKeys(false)} className="max-w-sm">
          {shortcuts.map(([key, label]) => (
            <div
              key={key}
              className="flex items-center justify-between border-b border-line py-2.5 text-sm last:border-none"
            >
              <span>{label}</span>
              <kbd>{key}</kbd>
            </div>
          ))}
        </Modal>
      )}
      {confirm && (
        <ConfirmDialog
          open
          title={confirm.title}
          description={confirm.description}
          loading={bulkBusy}
          onCancel={() => setConfirm(null)}
          variant={confirm.action === "delete" ? "danger" : "primary"}
          confirmText={confirm.action === "delete" ? "确认删除" : "标为已读"}
          onConfirm={() => bulk(confirm.action, confirm.ids, confirm.scope, confirm.expected)}
        />
      )}
    </div>
  );
}
