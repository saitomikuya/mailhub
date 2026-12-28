"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronRight,
  Inbox,
  KeyRound,
  MailPlus,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { cn, formatDateTime, formatRelativeTime, PROVIDER_LABELS } from "@/lib/utils";
import {
  extractDomainFromWildcard,
  isCloudflareDomainProvider,
  isPassiveProvider,
  isSyncableProvider,
} from "@/lib/mail/providers";
import { messageOf, sendJson, useResource } from "@/lib/client";
import dynamic from "next/dynamic";
import type { ConnectKind } from "@/components/accounts/connect";
import { validKind } from "@/components/accounts/providers";
import type { Mailbox, Mailboxes } from "@/components/inbox/model";
import { useSync } from "@/components/inbox/use-sync";
import { ProviderIcon } from "@/components/brand";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Empty, Feedback, IconButton, Menu, SearchField, SkeletonRows, Spinner } from "@/components/ui";
import { useToast } from "@/components/toast";

const loadConnect = () => import("@/components/accounts/connect");
const loadImport = () => import("@/components/accounts/import");
const loadManage = () => import("@/components/accounts/manage");

const modalFallback = () => (
  <div className="fixed inset-0 z-50 grid place-items-center bg-slate-900/20">
    <Spinner className="size-6 text-accent" />
  </div>
);

const ConnectMailbox = dynamic(() => loadConnect().then((m) => m.ConnectMailbox), {
  loading: modalFallback,
});
const BatchImport = dynamic(() => loadImport().then((m) => m.BatchImport), {
  loading: modalFallback,
});
const AccountEdit = dynamic(() => loadManage().then((m) => m.AccountEdit), {
  loading: modalFallback,
});
const ProblemDetails = dynamic(() => loadManage().then((m) => m.ProblemDetails), {
  loading: modalFallback,
});
const RenewImap = dynamic(() => loadManage().then((m) => m.RenewImap), {
  loading: modalFallback,
});

type Task = { kind: "edit" | "renew" | "details" | "delete" | "pause" | "retry"; box: Mailbox };
function hasProblem(a: Mailbox) {
  return a.status === "error" || a.failedChanges > 0;
}
const statusChoices = [
  ["", "全部状态"],
  ["active", "正常"],
  ["error", "需处理"],
  ["paused", "已暂停"],
];

export default function AccountsPage() {
  const toast = useToast();
  const params = useSearchParams();
  const { data, loading, error, reload } = useResource<Mailboxes>("/api/accounts");
  const { sync, syncing } = useSync(reload);
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("");
  const [status, setStatus] = useState("");
  const [tab, setTab] = useState<ConnectKind | null>(null);
  const [task, setTask] = useState<Task | null>(null);
  const [busy, setBusy] = useState(false);
  const handled = useRef("");
  const list = data?.accounts || [];
  const groups = Array.from(new Set(list.map((a) => a.groupName).filter(Boolean)));
  const issues = list.filter(hasProblem).length;
  const validGroup = groups.includes(group) ? group : "";
  const visible = list.filter((a) => {
    if (validGroup && a.groupName !== validGroup) return false;
    if (status === "error" ? !hasProblem(a) : status && a.status !== status) return false;
    if (status === "active" && hasProblem(a)) return false;
    const term = query.trim().toLowerCase();
    return (
      !term ||
      [a.email, a.displayName, a.groupName, a.notes, PROVIDER_LABELS[a.provider]].some((v) =>
        v.toLowerCase().includes(term),
      )
    );
  });
  const linked = list.filter((a) => isSyncableProvider(a.provider) && a.status !== "paused");
  const reset = () => {
    setQuery("");
    setGroup("");
    setStatus("");
  };
  function close() {
    setTask(null);
    setTab(null);
  }
  function done() {
    close();
    void reload();
  }
  function connect(v: ConnectKind) {
    setTask(null);
    setTab(v);
  }
  function authorize(box: Mailbox) {
    setTask({ kind: "renew", box });
    if (box.provider !== "imap") setTab(box.provider === "gmail_oauth" ? "gmail" : "outlook");
  }

  useEffect(() => {
    const qs = params.toString();
    if (!qs) {
      handled.current = "";
      return;
    }
    if (handled.current === qs) return;
    handled.current = qs;
    const err = params.get("error"),
      ok = params.get("success"),
      add = params.get("add");
    if (err) toast.error(err.slice(0, 250));
    if (ok) toast.success(ok.slice(0, 250));
    if (params.get("status") === "error") setStatus("error");
    if (validKind(add)) setTab(add);
    window.history.replaceState({}, "", "/admin/accounts");
  }, [params, toast]);
  useEffect(() => {
    const timer = setTimeout(() => {
      void loadConnect();
      void loadManage();
      void loadImport();
    }, 200);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    const update = () => {
      if (!document.hidden) void reload();
    };
    const interval = setInterval(update, 30_000);
    document.addEventListener("visibilitychange", update);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", update);
    };
  }, [reload]);

  async function execute({ box, kind }: Task) {
    if (busy) return;
    setBusy(true);
    const path = "/api/accounts/" + box.id;
    try {
      if (kind === "delete") {
        await sendJson(path, undefined, "DELETE");
        toast.success(isCloudflareDomainProvider(box.provider) ? "已移除域名" : "已移除邮箱");
      } else if (kind === "retry") {
        await sendJson(path + "/retry", { expected: box.failedChanges });
        toast.success("已安排重试");
      } else if (kind === "pause") {
        const resume = box.status === "paused";
        const isCf = isCloudflareDomainProvider(box.provider);
        await sendJson(path, { status: resume ? "active" : "paused" }, "PATCH");
        toast.success(
          isCf
            ? resume
              ? "已恢复域名收信"
              : "已暂停域名收信"
            : resume
              ? "已恢复自动同步"
              : "已暂停自动同步",
        );
      }
      done();
    } catch (e) {
      toast.error(messageOf(e));
      done();
    } finally {
      setBusy(false);
    }
  }
  const current = task?.box;
  const currentIsCf = !!current && isCloudflareDomainProvider(current.provider);
  const impactNotes = current
    ? [
        current.totalCount > 0
          ? `将永久删除 MailHub 中该${currentIsCf ? "域名" : "邮箱"}下的 ${current.totalCount} 封邮件及附件。`
          : `将从 MailHub 移除该${currentIsCf ? "域名" : "邮箱"}配置。`,
        current.shareRuleNames && current.shareRuleNames.length > 0
          ? `关联的 ${current.shareRuleNames.length} 个公开分享将受影响：${current.shareRuleNames.join("、")}。`
          : "",
        currentIsCf ? "不影响 Cloudflare 侧路由配置。" : "原邮箱中的邮件会保留。",
      ]
        .filter(Boolean)
        .join("\n")
    : "";
  const dialog =
    task &&
    current &&
    (task.kind === "delete"
      ? {
          title: currentIsCf ? "移除 Cloudflare 域名？" : "移除邮箱？",
          label: "确认移除",
          text: impactNotes,
        }
      : task.kind === "pause"
        ? currentIsCf
          ? {
              title: "暂停域名收信？",
              label: "暂停收信",
              text: "暂停后，新推送到此域名的邮件将直接忽略（不入库），已存邮件仍可查看。",
            }
          : {
              title: "暂停同步？",
              label: "暂停同步",
              text: "暂停后不再主动拉取新邮件或向原邮箱写入标记，已存邮件仍可查看。",
            }
        : task.kind === "retry"
          ? {
              title: "重试 " + current.failedChanges + " 项远端操作？",
              label: "重试",
              text: "将再次向原邮箱提交失败的已读、星标或移入回收站操作。",
            }
          : null);

  return (
    <div className="page-view custom-scrollbar">
      <div className="page-inner">
        <header className="page-heading">
          <h1>邮箱管理{data && <span className="count-label">{list.length}</span>}</h1>
          <div className="flex items-center gap-2">
            {linked.length > 0 && (
              <button
                className="btn"
                aria-label="全部同步"
                title="从所有邮箱获取新邮件"
                disabled={!!syncing}
                onClick={() => void sync()}
              >
                <RefreshCw className={syncing === "all" ? "animate-spin" : ""} />
                <span className="hidden sm:inline">全部同步</span>
              </button>
            )}
            <button className="btn btn-primary" onClick={() => connect("choose")} disabled={!data}>
              <Plus />
              添加邮箱
            </button>
          </div>
        </header>
        <Feedback error={error} retry={reload} className="mb-4" />
        {loading && (
          <div className="panel">
            <SkeletonRows rows={4} avatar />
          </div>
        )}
        {data && !list.length && (
          <div className="panel">
            <Empty title="接入第一个邮箱" icon={<MailPlus />}>
              <p>可直接授权 Gmail 或 Outlook，也可使用 IMAP 和转发地址。</p>
              <button className="btn btn-primary" onClick={() => connect("choose")}>
                选择接入方式
                <ChevronRight />
              </button>
            </Empty>
          </div>
        )}
        {list.length > 0 && (
          <>
            <div className="mb-4 flex flex-wrap items-center gap-2 sm:gap-3">
              <SearchField
                value={query}
                onChange={setQuery}
                label="搜索邮箱"
                placeholder="搜索邮箱、名称或备注"
                className="w-full sm:w-[320px]"
              />
              <select
                aria-label="按分组筛选"
                value={validGroup}
                onChange={(e) => setGroup(e.target.value)}
                className="control w-1/3 flex-1 text-[13px] sm:w-36 sm:flex-none"
              >
                <option value="">全部分组</option>
                {groups.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
              <select
                aria-label="按状态筛选"
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className="control w-1/3 flex-1 text-[13px] sm:w-36 sm:flex-none"
              >
                {statusChoices.map(([id, label]) => (
                  <option value={id} key={id}>
                    {label}
                    {id === "error" && issues ? " (" + issues + ")" : ""}
                  </option>
                ))}
              </select>
              {query || status || validGroup ? (
                <button className="btn btn-plain px-2 text-accent" onClick={reset}>
                  重置
                </button>
              ) : issues > 0 ? (
                <button className="link text-amber-800" onClick={() => setStatus("error")}>
                  <AlertTriangle className="size-4" />
                  {issues} 项需处理
                </button>
              ) : null}
              <span className="hint ml-auto hidden tabular-nums lg:block">
                {visible.reduce((n, a) => n + a.unreadCount, 0)} 封未读 · 共{" "}
                {visible.reduce((n, a) => n + a.totalCount, 0)} 封
              </span>
            </div>
            <section
              className="panel divide-y divide-line max-lg:[&>div:nth-child(2)]:border-t-0"
              aria-label="已接入的邮箱"
            >
              {!visible.length ? (
                <Empty title="没有匹配的邮箱">
                  <button className="link" onClick={reset}>
                    清除筛选
                  </button>
                </Empty>
              ) : (
                <>
                  <div className="hidden items-center gap-4 bg-[#fbfcfe] px-5 py-3 text-xs font-medium text-quiet first:rounded-t-[15px] lg:flex">
                    <span className="min-w-0 flex-1">邮箱</span>
                    <span className="w-28">分组</span>
                    <span className="w-24">同步状态</span>
                    <span className="w-24 text-center">未读 / 全部</span>
                    <span className="w-28">最近同步</span>
                    <span className="w-28 text-right">操作</span>
                  </div>
                  {visible.map((box) => {
                    const virtual = box.provider === "forward_virtual";
                    const cfDomain = isCloudflareDomainProvider(box.provider);
                    const passive = isPassiveProvider(box.provider);
                    const name = box.displayName.trim();
                    const domain = cfDomain ? extractDomainFromWildcard(box.email) : "";
                    const hasLabel = cfDomain
                      ? true
                      : name &&
                        name.toLowerCase() !== box.email.toLowerCase() &&
                        name !== box.email.split("@")[0];
                    const titleText = cfDomain ? name || domain : name;
                    const paused = box.status === "paused";
                    const problem = hasProblem(box);
                    const canSync = !paused && (!passive || (virtual && box.parentCatchAllId));
                    const tag = problem ? (
                      <button
                        className="tag tag-error hover:underline"
                        onClick={() => setTask({ kind: "details", box })}
                      >
                        <AlertTriangle className="size-3.5" />
                        查看异常
                      </button>
                    ) : paused ? (
                      <span className="tag tag-warn">已暂停</span>
                    ) : box.pendingChanges ? (
                      <span className="tag tag-accent">{box.pendingChanges} 项待写入</span>
                    ) : (cfDomain || (virtual && !box.parentCatchAllId)) && !data?.webhookConfigured ? (
                      <Link href="/admin/settings#webhook" className="tag tag-warn">
                        待配置
                      </Link>
                    ) : (
                      <span className="tag tag-ok">
                        <span className="size-1.5 rounded-full bg-emerald-600" />
                        {cfDomain
                          ? "接收中"
                          : virtual && !box.parentCatchAllId
                            ? "直收"
                            : box.lastSyncAt
                              ? "正常"
                              : "待同步"}
                      </span>
                    );
                    return (
                      <div
                        key={box.id}
                        className="flex flex-wrap items-center gap-x-3 gap-y-3 px-4 py-4 last:rounded-b-[15px] hover:bg-[#fcfdff] lg:flex-nowrap lg:gap-4 lg:px-5 lg:py-5"
                        data-sensitive=""
                      >
                        <Link
                          href={"/admin?accountId=" + box.id}
                          className="group flex min-w-0 flex-1 items-center gap-3"
                          title={"打开 " + box.email}
                        >
                          <span className="sr-only">打开邮箱 </span>
                          <ProviderIcon provider={box.provider} email={box.email} className="size-10 rounded-xl" />
                          <span className="min-w-0">
                            <span className="flex items-center gap-1.5">
                              <strong className="min-w-0 truncate text-[15px] font-semibold group-hover:text-accent">
                                {hasLabel ? titleText : box.email}
                              </strong>
                              {cfDomain && (
                                <span className="tag shrink-0 bg-orange-50 px-1.5 py-0.5 text-orange-700 max-sm:!hidden">
                                  Cloudflare 域名
                                </span>
                              )}
                              {box.isCatchAll && (
                                <span className="tag tag-accent shrink-0 px-1.5 py-0.5 max-sm:!hidden">
                                  总收集
                                </span>
                              )}
                              {box.shareRuleNames && box.shareRuleNames.length > 0 && (
                                <Link
                                  href="/admin/shares"
                                  onClick={(e) => e.stopPropagation()}
                                  title={"关联分享：" + box.shareRuleNames.join("、")}
                                  className="tag shrink-0 bg-[#eef3ff] px-1.5 py-0.5 text-[#2951c9] hover:bg-[#e1ebff] max-sm:!hidden"
                                >
                                  关联 {box.shareRuleNames.length} 个分享
                                </Link>
                              )}
                            </span>
                            {hasLabel && (
                              <span className="mt-1 block truncate text-[13px] text-quiet">
                                {box.email}
                              </span>
                            )}
                            {box.notes && (
                              <span title={box.notes} className="mt-1 block truncate text-xs text-quiet">
                                {box.notes}
                              </span>
                            )}
                          </span>
                        </Link>
                        <div className="order-last flex w-full flex-wrap items-center gap-x-3 gap-y-2 text-xs text-quiet lg:contents">
                          <span
                            className="max-w-24 truncate lg:w-28 lg:max-w-none lg:text-[13px]"
                            title={box.groupName}
                          >
                            {box.groupName || "未分组"}
                          </span>
                          {box.isCatchAll && <span className="tag tag-accent sm:!hidden">总收集</span>}
                          <div className="lg:w-24">{tag}</div>
                          <span
                            className="tabular-nums lg:w-24 lg:text-center lg:text-[13px]"
                            title="未读 / 全部"
                          >
                            <strong
                              className={cn("font-semibold", box.unreadCount > 0 && "text-accent")}
                            >
                              {box.unreadCount}
                            </strong>{" "}
                            / {box.totalCount}
                          </span>
                          <span
                            className="lg:w-28 lg:text-[13px]"
                            title={box.lastSyncAt ? formatDateTime(box.lastSyncAt) : undefined}
                          >
                            {box.lastSyncAt
                              ? formatRelativeTime(box.lastSyncAt)
                              : passive
                                ? "等待收信"
                                : "暂未同步"}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center justify-end gap-0.5 lg:w-28">
                          {canSync && (
                            <IconButton
                              label="同步此邮箱"
                              disabled={!!syncing}
                              onClick={() => void sync(box.id)}
                            >
                              <RefreshCw
                                className={syncing === box.id || syncing === "all" ? "animate-spin" : ""}
                              />
                            </IconButton>
                          )}
                          <IconButton
                            className="max-sm:!hidden"
                            label="编辑邮箱"
                            onClick={() => setTask({ kind: "edit", box })}
                          >
                            <Pencil />
                          </IconButton>
                          <Menu label="更多邮箱操作">
                            <Link href={"/admin?accountId=" + box.id}>
                              <Inbox />
                              查看邮件
                            </Link>
                            <button
                              className="sm:!hidden"
                              onClick={() => setTask({ kind: "edit", box })}
                            >
                              <Pencil />
                              {cfDomain ? "编辑域名" : "编辑邮箱"}
                            </button>
                            {!passive && (
                              <button onClick={() => authorize(box)}>
                                <KeyRound />
                                {box.provider === "imap" ? "更新 IMAP 授权" : "重新授权"}
                              </button>
                            )}
                            {(!virtual || paused) && (
                              <button
                                disabled={busy || !!syncing}
                                onClick={() =>
                                  paused
                                    ? void execute({ kind: "pause", box })
                                    : setTask({ kind: "pause", box })
                                }
                              >
                                {paused ? <Play /> : <Pause />}
                                {cfDomain
                                  ? paused
                                    ? "恢复收信"
                                    : "暂停收信"
                                  : paused
                                    ? "恢复同步"
                                    : "暂停同步"}
                              </button>
                            )}
                            {box.failedChanges > 0 && !paused && (
                              <button onClick={() => setTask({ kind: "retry", box })}>
                                <RotateCcw />
                                重试失败的标记
                              </button>
                            )}
                            <hr />
                            <button
                              className="text-red-700"
                              onClick={() => setTask({ kind: "delete", box })}
                            >
                              <Trash2 />
                              {cfDomain ? "移除域名" : "移除邮箱"}
                            </button>
                          </Menu>
                        </div>
                      </div>
                    );
                  })}
                </>
              )}
            </section>
          </>
        )}
      </div>
      {data &&
        tab &&
        (tab === "import" ? (
          <BatchImport back={() => connect("choose")} close={close} reload={reload} />
        ) : (
          <ConnectMailbox
            kind={tab}
            setKind={connect}
            close={close}
            done={() => {
              reset();
              done();
            }}
            data={data}
            reauth={current}
          />
        ))}
      {task?.kind === "edit" && <AccountEdit box={task.box} accounts={list} close={close} done={done} />}
      {task?.kind === "renew" && task.box.provider === "imap" && (
        <RenewImap box={task.box} close={close} done={done} />
      )}
      {task?.kind === "details" && (
        <ProblemDetails
          box={task.box}
          close={close}
          authorize={() => authorize(task.box)}
          retry={() => setTask({ kind: "retry", box: task.box })}
        />
      )}
      {task && dialog && (
        <ConfirmDialog
          open
          title={dialog.title}
          description={task.box.email + "\n" + dialog.text}
          confirmText={dialog.label}
          loading={busy}
          variant={task.kind === "delete" ? "danger" : "warning"}
          onCancel={close}
          onConfirm={() => execute(task)}
        />
      )}
    </div>
  );
}
