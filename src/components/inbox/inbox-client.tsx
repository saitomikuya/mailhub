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
import {
  messageOf,
  prefetchResource,
  invalidateResources,
  sendJson,
  useDebouncedText,
  useResource,
} from "@/lib/client";
import { isCloudflareDomainProvider, isSyncableProvider } from "@/lib/mail/providers";
import { cn } from "@/lib/utils";
import type { EmailFilters } from "@/lib/email-filters";
import "@/app/admin/inbox.css";

const PAGE_SIZE = 30;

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
type RowFlags = Pick<FullMessage, "isRead" | "isStarred" | "revision">;
type Confirmation = {
  title: string;
  description: string;
  ids: string[];
  action: BulkAction;
  key: string;
  list?: MessagePage;
  body: object;
};

type InboxAccountsResponse = Awaited<
  ReturnType<typeof import("@/lib/inbox-data").getInboxAccounts>
>;

export function AdminInboxClient({
  initialAccounts,
  initialList,
  initialListKey,
  initialDetail,
}: {
  initialAccounts?: InboxAccountsResponse;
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
  const [cursor, setCursor] = useState<{ filter: string; page: number; value?: string }>();
  const [countFor, setCountFor] = useState("");

  const accountId = params.get("accountId") || "";
  const id = params.get("mail") || "";
  const compact = Boolean(id);
  const inboxPath = (key: string) =>
    ACCOUNTS_PATH + (key ? "&selected=" + encodeURIComponent(key) : "");
  const accounts = useResource<InboxAccountsResponse>(
    inboxPath(accountId),
    initialAccounts
      ? { key: inboxPath(initialAccounts.selected), value: initialAccounts }
      : undefined,
    { keepPrevious: true },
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
  const filterKey = JSON.stringify(filters);
  if (cursor?.filter === filterKey && cursor.page === page && cursor.value)
    qs.set("cursor", cursor.value);
  if (query && countFor !== filterKey) qs.set("count", "defer");
  const listKey = qs.toString();
  const listPath = "/api/emails?" + listKey;
  const detailPath = id ? "/api/emails/" + encodeURIComponent(id) : null;

  const list = useResource<MessagePage>(
    listPath,
    initialList && initialListKey
      ? { key: "/api/emails?" + initialListKey, value: initialList }
      : undefined,
    { keepPrevious: true },
  );
  const detail = useResource<{ email: FullMessage }>(
    detailPath,
    detailPath && initialDetail?.id === id
      ? { key: detailPath, value: { email: initialDetail } }
      : undefined,
  );
  const recipientUrl =
    isCfDomain && activeBox
      ? "/api/accounts/" + encodeURIComponent(activeBox.id) + "/recipients"
      : null;
  const recentRecipients = useResource<{ recipients: string[] }>(recipientUrl);
  const addressPrefix = recipientQuery.trim().toLowerCase();
  const matchingRecipients = useResource<{ recipients: string[] }>(
    recipientUrl && addressPrefix.length >= 2 && !addressPrefix.includes("@")
      ? recipientUrl + "?prefix=" + encodeURIComponent(addressPrefix)
      : null,
  );
  const recipientOptions =
    matchingRecipients.data?.recipients ?? recentRecipients.data?.recipients ?? [];

  const items = list.data?.emails || [];
  const total = list.data?.total || 0;
  const count = list.data?.unread || 0;
  const precise = list.data?.precise !== false;
  const maxPage = precise
    ? Math.max(1, Math.ceil(total / PAGE_SIZE))
    : page + (list.data?.hasNext ? 1 : 0);
  function turnPage(next: number) {
    if (locked || next < 1 || next > maxPage) return;
    if (id) setView(accountId, "");
    const value =
      next === page + 1
        ? list.data?.nextCursor
        : next === page - 1
          ? list.data?.prevCursor
          : undefined;
    setCursor({ filter: filterKey, page: next, value });
    setSelected([]);
    setPage(next);
  }
  const emptyMailbox =
    !list.loading &&
    !list.switching &&
    !list.error &&
    total === 0 &&
    !query &&
    !recipientQuery &&
    mode === "all" &&
    Boolean(activeBox);

  const inError =
    activeBox?.status === "error"
      ? activeBox
      : !activeBox
        ? mailboxes.find((a) => a.status === "error")
        : null;
  const reload = useCallback(() => {
    invalidateResources("/api/emails");
    invalidateResources("/api/accounts");
    void list.reload();
    void accounts.reload();
  }, [list.reload, accounts.reload]);
  const connected = useMailEvents((revalidate) => {
    reload();
    if (revalidate) {
      setConfirm(null);
      if (id) void detail.reload();
    }
  });
  const { sync, syncing } = useSync(reload);

  function setView(box: string, mail: string, push = false) {
    const url = new URL("/admin", window.location.href);
    if (box) url.searchParams.set("accountId", box);
    if (mail) url.searchParams.set("mail", mail);
    if (push) window.history.pushState({ mailview: true }, "", url);
    else
      window.history.replaceState({ mailview: !!mail && window.history.state?.mailview }, "", url);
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
    setCursor(undefined);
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
    if (list.data && !list.switching && page > maxPage) setPage(maxPage);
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

  // Retain the reading order when an automatic read removes an item from
  // the unread filter. New list arrivals must not move the user's cursor.
  const readingOrder = useRef<{ key: string; ids: string[] }>({ key: "", ids: [] });
  const mail = detail.data?.email;
  const preview = items.find((m) => m.id === id);
  if (
    !id ||
    readingOrder.current.key !== filterKey ||
    (!readingOrder.current.ids.includes(id) && preview)
  ) {
    readingOrder.current = { key: filterKey, ids: items.map((m) => m.id) };
  }
  const order = readingOrder.current.ids;
  const currentIdx = id ? order.indexOf(id) : -1;
  const previousId = order[currentIdx - 1];
  const nextId = currentIdx < 0 ? undefined : order[currentIdx + 1];

  // Keep one writer per message. Edits while a request is in flight update
  // the optimistic view immediately and merge into the next write.
  const writers = useRef(
    new Map<
      string,
      {
        pending: FlagPatch;
        saved: RowFlags;
        visible: RowFlags;
        accountId: string;
      }
    >(),
  );
  const [writing, setWriting] = useState(false);
  const savingBulk = useRef(false);
  const scopeKey = JSON.stringify([listKey, search.trim(), recipient.trim(), id]);
  const activeScope = useRef(scopeKey);
  activeScope.current = scopeKey;
  const stale = Boolean(
    !list.data ||
      list.loading ||
      list.switching ||
      list.error ||
      query !== search.trim() ||
      recipient.trim() !== recipientQuery ||
      (accountId && !activeBox) ||
      accounts.switching,
  );
  const locked = stale || bulkBusy;
  const batchLocked = locked || writing || list.refreshing;
  const activeList = useRef(list.data);
  activeList.current = list.data;

  useEffect(() => {
    setConfirm(null);
    setSelected([]);
  }, [scopeKey]);
  useEffect(() => {
    if (confirm && (confirm.key !== scopeKey || confirm.list !== list.data || stale)) {
      setConfirm(null);
    }
  }, [confirm, scopeKey, list.data, stale]);

  async function change(mailId: string, patch: FlagPatch) {
    if (savingBulk.current || stale) return;
    const row = items.find((m) => m.id === mailId) ?? (mail?.id === mailId ? mail : undefined);
    if (!row) return;
    const running = writers.current.get(mailId);
    const flags = { isRead: row.isRead, isStarred: row.isStarred, revision: row.revision };
    const task = running ?? { pending: {}, saved: flags, visible: flags, accountId: row.accountId };
    const paint = (next: RowFlags) => {
      const diff = Number(task.visible.isRead) - Number(next.isRead);
      task.visible = next;
      list.update((prev) => {
        const before = prev.emails.find((m) => m.id === mailId);
        if (!before) return prev;
        return {
          ...prev,
          unread: Math.max(0, prev.unread + Number(before.isRead) - Number(next.isRead)),
          emails: prev.emails.map((m) => (m.id === mailId ? { ...m, ...next } : m)),
        };
      });
      detail.update((prev) =>
        prev.email.id === mailId ? { email: { ...prev.email, ...next } } : prev,
      );
      if (diff)
        accounts.update((prev) => ({
          ...prev,
          unread: Math.max(0, (prev.unread ?? 0) + diff),
          accounts: prev.accounts.map((a) =>
            a.id !== task.accountId ? a : { ...a, unreadCount: Math.max(0, a.unreadCount + diff) },
          ),
        }));
    };
    Object.assign(task.pending, patch);
    paint({ ...task.visible, ...patch });
    if (running) return;
    writers.current.set(mailId, task);
    setWriting(true);
    let failed = false;
    try {
      while (Object.keys(task.pending).length) {
        const update = task.pending;
        task.pending = {};
        try {
          const result = await sendJson<{ revisions?: { revision: string }[] }>(
            "/api/emails/" + mailId,
            update,
            "PATCH",
          );
          task.saved = {
            ...task.saved,
            ...update,
            revision: result.revisions?.[0]?.revision ?? task.saved.revision,
          };
        } catch (e) {
          failed = true;
          toast.error(messageOf(e));
        }
        paint({ ...task.saved, ...task.pending });
      }
    } finally {
      writers.current.delete(mailId);
      if (!writers.current.size) {
        setWriting(false);
        if (
          failed ||
          mode === "unreadOnly" ||
          mode === "starredOnly" ||
          list.refreshing ||
          activeScope.current !== scopeKey
        )
          reload();
        if (failed) void detail.reload();
      }
    }
  }

  const autoRead = useRef("");
  useEffect(() => {
    if (!id) autoRead.current = "";
    if (!locked && mail?.id === id && autoRead.current !== id) {
      autoRead.current = id;
      if (!mail.isRead) void change(id, { isRead: true });
    }
  });

  async function commit(plan: Confirmation) {
    if (
      savingBulk.current ||
      writers.current.size ||
      stale ||
      plan.key !== activeScope.current ||
      plan.list !== activeList.current
    ) {
      setConfirm(null);
      return;
    }
    setBulkBusy(true);
    savingBulk.current = true;
    const { action, ids } = plan;
    try {
      const res = await sendJson<{ affected: number; queued: number }>(
        "/api/emails/bulk",
        plan.body,
      );
      if (activeScope.current === plan.key) {
        if (action === "delete" && ids.includes(id)) setView(accountId, "");
        else if (id && (ids.includes(id) || action === "markAllRead")) void detail.reload();
        setSelected([]);
      }
      const title =
        action === "delete" ? "已移除" : action === "markAllRead" ? "已标为已读" : "已更新";
      toast.success(
        !res.affected
          ? "所选邮件已是该状态"
          : title +
              " " +
              res.affected +
              " 封" +
              (res.queued ? " · " + res.queued + " 封等待写回" : " · 仅本地"),
      );
    } catch (e) {
      toast.error(messageOf(e));
      if (id) void detail.reload();
    } finally {
      setBulkBusy(false);
      savingBulk.current = false;
      setConfirm(null);
      reload();
    }
  }

  async function bulk(action: BulkAction, ids = selected, fromReader = false) {
    if (batchLocked || writers.current.size || savingBulk.current) return;
    const all = action === "markAllRead";
    const rows = fromReader && mail ? [mail] : items.filter((m) => ids.includes(m.id));
    if (!all && (!ids.length || rows.length !== ids.length)) return;
    const scope = fromReader ? { accountId: rows[0].accountId } : filters;
    const body = all
      ? { action, ...scope, expected: list.data?.precise === false ? undefined : count }
      : { action, ...scope, ids: rows.map((m) => m.id), revisions: rows.map((m) => m.revision) };
    const description = fromReader
      ? rows[0].accountEmail + " · " + (rows[0].subject || "无主题")
      : [
          activeBox?.email || "所有邮箱",
          folders.find((f) => f.id === mode)?.label,
          isCfDomain && recipientQuery && "投递至 " + recipientQuery,
          query && "搜索「" + query + "」",
          all ? "所有分页" : "仅当前页选中项",
        ]
          .filter(Boolean)
          .join(" · ");
    const current = list.data;
    savingBulk.current = true;
    setBulkBusy(true);
    let result: { proof: string; remote: number; affected: number };
    try {
      result = await sendJson("/api/emails/bulk", { ...body, preview: true });
    } catch (e) {
      toast.error(messageOf(e));
      reload();
      if (id) void detail.reload();
      return;
    } finally {
      savingBulk.current = false;
      setBulkBusy(false);
    }
    if (scopeKey !== activeScope.current || current !== activeList.current) return;
    const plan = {
      key: scopeKey,
      list: current,
      action,
      ids,
      body: { ...body, proof: result.proof },
      title: all
        ? "将 " + result.affected + " 封邮件标为已读？"
        : "删除 " + result.affected + " 封邮件？",
      description:
        description +
        "\n" +
        (all
          ? "仅更新 MailHub，原邮箱保持不变。"
          : result.remote
            ? "从 MailHub 移除，其中 " + result.remote + " 封将尝试移入原邮箱回收站。"
            : "仅从 MailHub 移除，无法在这里撤销。"),
    };
    if (all || action === "delete") setConfirm(plan);
    else await commit(plan);
  }
  function markAll() {
    void bulk("markAllRead", []);
  }
  function remove(ids: string[], reader = false) {
    void bulk("delete", ids, reader);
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
      if (locked && !["Escape", "r", "/"].includes(e.key)) return;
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
      summary={accounts.data}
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
    : accounts.data?.active;
  if (accounts.data && !accounts.data.total)
    return (
      <div className="flex h-full items-center justify-center bg-white">
        <Empty title="添加第一个邮箱" icon={<Inbox />}>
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
              {precise ? (
                <span className="count-label tabular-nums">{list.loading ? "…" : total}</span>
              ) : (
                <button
                  className="count-label tabular-nums"
                  title="统计全部结果"
                  aria-label="统计全部结果"
                  onClick={() => setCountFor(filterKey)}
                >
                  {total}+
                </button>
              )}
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
              title="刷新列表"
              disabled={list.refreshing || list.loading}
              onClick={reload}
            >
              <RefreshCw className={cn(list.refreshing && "animate-spin")} />
              <span>刷新列表</span>
            </button>
          </div>
          <div className="quick-folders">
            {folders.map((f) => (
              <button
                type="button"
                key={f.id}
                onClick={() => reset(f.id)}
                aria-pressed={mode === f.id}
              >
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
                  placeholder="输入地址开头，选择完整地址"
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
                  {recipientOptions.map((addr) => (
                    <option key={addr} value={addr} />
                  ))}
                </datalist>
              </div>
              {!!recentRecipients.data?.recipients?.length && (
                <div className="flex flex-wrap items-center gap-1" data-sensitive="">
                  {recentRecipients.data.recipients.slice(0, 6).map((addr) => {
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
                  disabled={!items.length || batchLocked}
                />
                <span>{selected.length ? "已选 " + selected.length : "选择本页"}</span>
              </label>
              {selected.length > 0 ? (
                <div className="flex items-center gap-0.5">
                  <IconButton
                    label="标为已读"
                    onClick={() => void bulk("markRead")}
                    disabled={batchLocked}
                  >
                    <MailOpen />
                  </IconButton>
                  <IconButton
                    label="标为未读"
                    onClick={() => void bulk("markUnread")}
                    disabled={batchLocked}
                  >
                    <Mail />
                  </IconButton>
                  <IconButton
                    label="添加星标"
                    onClick={() => void bulk("star")}
                    disabled={batchLocked}
                  >
                    <Star />
                  </IconButton>
                  <IconButton
                    label="取消星标"
                    onClick={() => void bulk("unstar")}
                    disabled={batchLocked}
                  >
                    <StarOff />
                  </IconButton>
                  <IconButton
                    label="删除所选邮件"
                    onClick={() => remove(selected)}
                    disabled={batchLocked}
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
                  {count > 0 && !list.error && (
                    <button
                      type="button"
                      className="mark-all btn btn-plain btn-sm px-2 text-quiet hover:text-accent"
                      disabled={batchLocked}
                      onClick={markAll}
                    >
                      <CheckCheck />
                      <span>将筛选结果标为已读</span>
                    </button>
                  )}
                  <Menu label="列表操作" align="left">
                    {canSync && (
                      <button
                        disabled={!!syncing || stale}
                        onClick={() => void sync(accountId || undefined)}
                      >
                        <RefreshCw />
                        {accountId ? "同步此邮箱" : "同步全部邮箱"}
                      </button>
                    )}
                    <button disabled={batchLocked || (!count && precise)} onClick={markAll}>
                      <CheckCheck />
                      将筛选结果标为已读
                    </button>
                    <button onClick={() => setShowKeys(true)}>
                      <Keyboard />
                      键盘快捷键
                    </button>
                  </Menu>
                  <div className="pager">
                    {precise && maxPage > 1 && (
                      <form
                        className="jump-page"
                        onSubmit={(e) => {
                          e.preventDefault();
                          const form = e.currentTarget;
                          const n = Number(new FormData(form).get("page"));
                          if (Number.isSafeInteger(n) && n > 0 && n <= maxPage) turnPage(n);
                          form.reset();
                        }}
                      >
                        <input
                          name="page"
                          className="control text-center"
                          aria-label="跳转到页码"
                          type="number"
                          min="1"
                          max={maxPage}
                          placeholder={String(page)}
                        />
                      </form>
                    )}
                    {list.refreshing && !list.loading && (
                      <Spinner className="size-3.5 text-accent" />
                    )}
                    <span className="pager-long">
                      {total
                        ? `${(page - 1) * PAGE_SIZE + 1}–${Math.min(page * PAGE_SIZE, total)} / ${total}${precise ? "" : "+"}`
                        : ""}
                    </span>
                    <span className="pager-short" aria-label={"当前第 " + page + " 页"}>
                      {precise ? page + " / " + maxPage : "第 " + page + " 页"}
                    </span>
                    <IconButton
                      label="上一页"
                      disabled={page <= 1 || locked}
                      onClick={() => turnPage(page - 1)}
                    >
                      <ChevronLeft />
                    </IconButton>
                    <IconButton
                      label="下一页"
                      disabled={page >= maxPage || locked}
                      onClick={() => turnPage(page + 1)}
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
            inert={locked || undefined}
            aria-busy={locked}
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
                  disabled={locked}
                  onSelect={() =>
                    setSelected((prev) =>
                      prev.includes(item.id)
                        ? prev.filter((x) => x !== item.id)
                        : [...prev, item.id],
                    )
                  }
                  onOpen={() => open(item.id)}
                  onPrefetch={() => prefetchResource("/api/emails/" + item.id)}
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
          busy={locked}
          change={(patch) => void change(id, patch)}
          remove={() => remove([id], true)}
          onPrev={previousId && !locked ? () => open(previousId) : undefined}
          onNext={nextId && !locked ? () => open(nextId) : undefined}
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
      {confirm && !stale && confirm.key === scopeKey && confirm.list === list.data && (
        <ConfirmDialog
          open
          title={confirm.title}
          description={confirm.description}
          loading={bulkBusy}
          onCancel={() => setConfirm(null)}
          variant={confirm.action === "delete" ? "danger" : "primary"}
          confirmText={confirm.action === "delete" ? "确认删除" : "标为已读"}
          onConfirm={() => commit(confirm)}
        />
      )}
    </div>
  );
}
