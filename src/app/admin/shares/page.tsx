"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ArrowUpRight,
  ChevronRight,
  Clock3,
  FileText,
  History,
  KeyRound,
  Link2,
  LockKeyhole,
  Mail,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Share2,
  Trash2,
} from "lucide-react";
import { cn, formatDateTime, formatRelativeTime } from "@/lib/utils";
import { Pager, useAdminList } from "@/components/admin-list";
import {
  messageOf,
  requestJson,
  sendJson,
  useClock,
  useResource,
  useDebouncedText,
} from "@/lib/client";
import { CopyButton } from "@/components/copy-button";
import { ConfirmDialog } from "@/components/confirm-dialog";
import {
  Empty,
  Feedback,
  IconButton,
  Menu,
  SearchField,
  SkeletonRows,
  Spinner,
} from "@/components/ui";
import { useToast } from "@/components/toast";
import { AccessLog, ShareReady } from "@/components/shares/dialogs";
import dynamic from "next/dynamic";
import {
  permissionLabel,
  windowLabel,
  type Box,
  type EditorSource,
  type Rule,
  type Shares,
  type SourceMail,
} from "@/components/shares/model";

const loadShareEditor = () => import("@/components/shares/editor");
const ShareEditor = dynamic(() => loadShareEditor().then((m) => m.ShareEditor), {
  loading: () => (
    <div className="fixed inset-0 z-50 grid place-items-center bg-slate-900/20">
      <Spinner className="size-6 text-accent" />
    </div>
  ),
});
const templateInfo: Record<string, [string, string, string]> = {
  "netflix-otp": ["Netflix", "验证码与获取代码（隐藏原文）", "bg-red-50 text-red-700"],
  "apple-receipt": ["Apple", "收据与发票", "bg-slate-100 text-slate-800"],
  "openai-otp": ["OpenAI", "ChatGPT 登录验证码", "bg-emerald-50 text-emerald-700"],
  "generic-otp": ["通用验证码", "仅显示验证码摘要", "bg-blue-50 text-blue-700"],
};
type Action = { kind: "rotate" | "delete" | "disable"; rule: Rule };
function isExpired(rule: Rule, now: number) {
  return !!rule.expiresAt && Date.parse(rule.expiresAt) <= now;
}

export default function SharesPage() {
  const toast = useToast();
  const params = useSearchParams();
  const [page, setPage] = useState(1);
  const [account, setAccount] = useState(params.get("account") || "");
  const now = useClock(15_000);
  const [editor, setEditor] = useState<EditorSource | null>(null);
  const [detail, setDetail] = useState<Rule | null>(null);
  const [logs, setLogs] = useState<Rule | null>(null);
  const [pending, setPending] = useState<Action | null>(null);
  const [busy, setBusy] = useState("");
  const [filter, setFilter] = useState("");
  const [q, setQ] = useState("");
  const [sourceId, setSourceId] = useState<string>();
  const previous = useRef<string>("");
  const term = useDebouncedText(q, 180);
  const shares = useAdminList<Shares>("/api/shares", page, { q: term, status: filter, account });
  const accounts = useResource<{ accounts: Box[] }>(editor ? "/api/accounts?compact=1" : null);
  const boxes = accounts.data?.accounts ?? [];
  const rules = shares.data?.rules ?? [];
  const base = shares.data?.appBaseUrl ?? "";
  const loading = shares.loading;
  const ready = !!shares.data?.accountCount;
  const matches = rules;
  const stale = shares.switching || q.trim() !== term;
  useEffect(() => {
    if (!ready) return;
    const origin = params.get("fromEmailId");
    const key = params.toString();
    if (!key) {
      previous.current = "";
      return;
    }
    if (previous.current === key) return;
    previous.current = key;
    if (params.has("account")) {
      setAccount(params.get("account") || "");
      setPage(1);
    }
    if (origin) setSourceId(origin);
    else if (params.get("new") === "1") setEditor({});
    window.history.replaceState({}, "", "/admin/shares");
  }, [params, ready]);
  useEffect(() => {
    if (!sourceId) return;
    const ctrl = new AbortController();
    requestJson<{ email: SourceMail }>(
      "/api/emails/" + encodeURIComponent(sourceId) + "?summary=1",
      {
        signal: ctrl.signal,
      },
    )
      .then(({ email }) => {
        if (!ctrl.signal.aborted) setEditor({ source: email });
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) toast.error(messageOf(e));
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setSourceId(undefined);
      });
    return () => ctrl.abort();
  }, [sourceId, toast]);
  function saved(rule: Rule, created: boolean) {
    setEditor(null);
    if (created) {
      setDetail(rule);
      setFilter("");
      setAccount("");
      setPage(1);
      setQ("");
    } else toast.success("已更新分享");
    void shares.reload();
  }
  async function edit(rule: Rule) {
    if (!rule.sourceEmailId) {
      setEditor({ rule });
      return;
    }
    setBusy(rule.id);
    try {
      const { email } = await requestJson<{ email: SourceMail }>(
        "/api/emails/" + rule.sourceEmailId + "?summary=1",
      );
      setEditor({ rule, source: email });
    } catch (e) {
      toast.error(messageOf(e));
    } finally {
      setBusy("");
    }
  }
  async function update(rule: Rule, kind: Action["kind"] | "enable") {
    if (busy) return;
    setBusy(rule.id);
    const path = "/api/shares/" + rule.id;
    try {
      if (kind === "rotate") {
        const result = await sendJson<{ rule: Rule }>(
          path + "/rotate",
          undefined,
          "POST",
          undefined,
          rule.updatedAt,
        );
        setDetail(result.rule);
      } else if (kind === "delete") {
        await sendJson(path, undefined, "DELETE", undefined, rule.updatedAt);
        toast.success("已删除分享");
      } else {
        await sendJson(path, { isActive: kind === "enable" }, "PATCH", undefined, rule.updatedAt);
        toast.success(kind === "enable" ? "已启用分享" : "已停用分享");
      }
      void shares.reload();
    } catch (e) {
      toast.error(messageOf(e));
      void shares.reload();
    } finally {
      setBusy("");
      setPending(null);
    }
  }
  const templates = (
    <div className="grid grid-cols-1 gap-2.5 min-[360px]:grid-cols-2 lg:grid-cols-4">
      {shares.data?.presets.map((p) => {
        const [label, hint, style] = templateInfo[p.id] || [
          p.label,
          p.description,
          "bg-slate-50 text-slate-700",
        ];
        return (
          <button
            key={p.id}
            type="button"
            disabled={!ready}
            onClick={() => setEditor({ preset: p })}
            className="panel flex items-center gap-3 px-4 py-4 text-left transition hover:border-[#a2b9fa] hover:shadow-sm min-[360px]:flex-col min-[360px]:items-start sm:flex-row sm:items-center lg:py-5"
          >
            <span
              className={cn(
                "grid size-10 shrink-0 place-items-center rounded-xl text-lg font-bold",
                style,
              )}
            >
              {p.id === "generic-otp" ? (
                <KeyRound className="size-5" />
              ) : (
                <span aria-hidden>{label[0]}</span>
              )}
            </span>
            <span className="min-w-0 flex-1">
              <strong className="block text-sm font-semibold">{label}</strong>
              <span className="hint mt-1 block leading-4">{hint}</span>
            </span>
            <ChevronRight className="hidden size-4 text-slate-400 sm:block" />
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="page-view custom-scrollbar">
      <div className="page-inner">
        <header className="page-heading">
          <h1>公开分享{shares.data && <span className="count-label">{shares.data.total}</span>}</h1>
          <button
            className="btn btn-primary"
            onClick={() => setEditor({})}
            disabled={!ready || !!sourceId}
          >
            {sourceId ? <Spinner /> : <Plus />}新建分享
          </button>
        </header>
        <Feedback
          className="mb-4"
          error={shares.error || accounts.error}
          retry={() => {
            void accounts.reload();
            void shares.reload();
          }}
        />
        {loading && (
          <div className="panel">
            <SkeletonRows rows={3} avatar />
          </div>
        )}
        {!loading && shares.data && !ready && (
          <div className="panel">
            <Empty title="先接入一个邮箱" icon={<Mail />}>
              <Link href="/admin/accounts?add=choose" className="btn btn-primary">
                <Plus />
                添加邮箱
              </Link>
            </Empty>
          </div>
        )}
        {ready &&
          (!shares.data?.total ? (
            <section>
              <h2 className="mb-3 text-sm font-medium text-quiet">从模板开始</h2>
              {templates}
              <div className="panel mt-6">
                <Empty icon={<Share2 />} title="暂无分享">
                  <p className="max-w-sm text-[13px] leading-6 text-quiet">
                    想只分享一封邮件？在收件箱中打开它，点击「分享」。
                  </p>
                  <Link className="link" href="/admin">
                    前往收件箱
                    <ChevronRight className="size-4" />
                  </Link>
                </Empty>
              </div>
            </section>
          ) : (
            <details className="mb-5 rounded-xl">
              <summary className="w-fit text-[13px] font-medium text-quiet">从模板开始</summary>
              <div className="mt-3">{templates}</div>
            </details>
          ))}
        {!!shares.data?.total && (
          <>
            <div className="mb-4 flex flex-wrap items-center gap-3">
              <SearchField
                value={q}
                onChange={(v) => {
                  setPage(1);
                  setQ(v);
                }}
                className="sm:w-[320px]"
                label="搜索分享"
                placeholder="搜索名称、说明或邮箱"
              />
              <select
                value={filter}
                onChange={(e) => {
                  setPage(1);
                  setFilter(e.target.value);
                }}
                className="control w-36 text-[13px]"
                aria-label="按状态筛选"
              >
                <option value="">全部状态</option>
                <option value="enabled">分享中</option>
                <option value="paused">已停用</option>
                <option value="expired">已过期</option>
                <option value="review">建议复核 ({shares.data.reviewCount})</option>
                <option value="removed">来源已移除</option>
              </select>
              {account && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setPage(1);
                    setAccount("");
                  }}
                >
                  仅关联分享 ×
                </button>
              )}
              {shares.data.reviewCount > 0 && !filter && !q && !account && (
                <button
                  className="link text-amber-800"
                  onClick={() => {
                    setPage(1);
                    setFilter("review");
                  }}
                >
                  {shares.data.reviewCount} 项建议复核
                </button>
              )}
              <IconButton
                className="ml-auto"
                label="刷新分享列表"
                disabled={shares.refreshing}
                onClick={() => void shares.reload()}
              >
                <RefreshCw className={shares.refreshing ? "animate-spin" : ""} />
              </IconButton>
            </div>
            <div
              className="panel divide-y divide-line aria-busy:opacity-60"
              inert={stale}
              aria-busy={stale}
            >
              {!matches.length && (
                <Empty title="没有匹配的分享">
                  <button
                    className="link"
                    onClick={() => {
                      setFilter("");
                      setAccount("");
                      setPage(1);
                      setQ("");
                    }}
                  >
                    清除筛选
                  </button>
                </Empty>
              )}
              {matches.map((rule) => {
                const expired = isExpired(rule, now);
                const active = rule.isActive && !expired && !rule.removed;
                const otp = rule.mode === "OTP";
                const url = base + "/s/" + rule.token;
                const summary = rule.removed
                  ? "来源已移除"
                  : rule.accountIds.length > 1
                    ? (rule.liveCount ?? rule.accountIds.length) +
                      " 个邮箱" +
                      ((rule.liveCount ?? 0) < rule.accountIds.length ? " · 部分来源已移除" : "")
                    : rule.firstEmail || "来源已移除";
                const wl = rule.whitelistConfig || {};
                const filterTags = [
                  ...(wl.senderDomains || []).slice(0, 2),
                  ...(wl.senderEmails || []).slice(0, 2),
                  ...(wl.recipientEmails || []).slice(0, 2).map((r) => "收件:" + r),
                ].slice(0, 3);
                return (
                  <article
                    key={rule.id}
                    data-sensitive=""
                    className="flex flex-wrap items-center gap-4 p-4 sm:p-5 md:flex-nowrap"
                  >
                    <div
                      className={cn(
                        "hidden size-11 shrink-0 items-center justify-center rounded-xl sm:flex",
                        otp ? "bg-[#eaf0ff] text-[#3459ce]" : "bg-emerald-50 text-emerald-700",
                      )}
                    >
                      {otp ? <KeyRound className="size-5" /> : <FileText className="size-5" />}
                    </div>
                    <div className="min-w-0 flex-auto md:flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="break-anywhere text-base font-semibold">{rule.name}</h2>
                        <span className={cn("tag", active && "tag-ok", expired && "tag-warn")}>
                          {rule.removed
                            ? "来源已移除"
                            : expired
                              ? "已过期"
                              : active
                                ? "分享中"
                                : "已停用"}
                        </span>
                        {rule.hasPasscode && (
                          <span className="tag">
                            <LockKeyhole className="size-3.5" />
                            口令
                          </span>
                        )}
                      </div>
                      <p className="hint mt-1.5 break-anywhere">
                        {summary} ·{" "}
                        {rule.sourceEmailId ? "单封邮件" : windowLabel(rule.timeWindowMinutes)} ·{" "}
                        {permissionLabel(rule)}
                      </p>
                      {rule.review && !rule.removed && (
                        <p className="mt-1.5 break-anywhere text-xs leading-5 text-amber-800">
                          {[
                            !rule.expiresAt && !rule.hasPasscode ? "长期有效且无口令" : "",
                            rule.allowDownloadEml ? "可下载原件" : "",
                            rule.allowDownloadAttachments ? "可下载附件" : "",
                            !rule.sourceEmailId && wl.recipientScope === "domain"
                              ? "整个域名"
                              : !rule.sourceEmailId &&
                                  !wl.recipientScope &&
                                  !wl.recipientEmails?.length
                                ? "请核对收件范围"
                                : "",
                          ]
                            .filter(Boolean)
                            .join(" · ") || "请核对收件范围"}
                        </p>
                      )}
                      {filterTags.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {filterTags.map((tagText) => (
                            <span
                              key={tagText}
                              className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600"
                            >
                              {tagText}
                            </span>
                          ))}
                        </div>
                      )}
                      {rule.description && (
                        <p className="hint mt-1 line-clamp-2 break-anywhere">{rule.description}</p>
                      )}
                      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                        <button
                          type="button"
                          className="inline-flex items-center gap-1.5 text-xs text-quiet hover:text-accent"
                          onClick={() => setLogs(rule)}
                        >
                          <History className="size-3.5" />
                          {rule.accessCount} 条记录
                          {rule.lastAccessAt ? " · " + formatRelativeTime(rule.lastAccessAt) : ""}
                        </button>
                        {rule.expiresAt && (
                          <span className="hint inline-flex items-center gap-1">
                            <Clock3 className="size-3.5" />
                            {formatDateTime(rule.expiresAt)} 到期
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex w-full items-center gap-1 sm:w-auto sm:gap-1.5">
                      {rule.removed ? (
                        <Link href="/admin/accounts" className="btn btn-sm">
                          查看邮箱
                        </Link>
                      ) : active ? (
                        <>
                          <CopyButton
                            label="复制链接"
                            value={url}
                            className="min-h-9 bg-[#ebf1ff] px-3 text-[#264fc2] hover:bg-[#e3ecff]"
                          />
                          <a
                            href={url}
                            target="_blank"
                            rel="noreferrer"
                            title="打开分享页"
                            aria-label="打开分享页"
                            className="icon-btn"
                          >
                            <ArrowUpRight />
                          </a>
                        </>
                      ) : (
                        <button
                          className="btn btn-sm"
                          disabled={!!busy}
                          onClick={() => (expired ? void edit(rule) : void update(rule, "enable"))}
                        >
                          {expired ? <Clock3 /> : <Play />}
                          {expired ? "修改到期时间" : "启用分享"}
                        </button>
                      )}
                      <IconButton
                        className="ml-auto"
                        label="编辑分享"
                        disabled={!!busy || !!(rule.removed && rule.sourceEmailId)}
                        onClick={() => void edit(rule)}
                      >
                        {busy === rule.id ? <Spinner /> : <Pencil />}
                      </IconButton>
                      <Menu label="更多分享操作">
                        <button onClick={() => setLogs(rule)}>
                          <History />
                          访问记录
                        </button>
                        {rule.isActive && (
                          <button onClick={() => setPending({ kind: "disable", rule })}>
                            <Pause />
                            停用分享
                          </button>
                        )}
                        <button onClick={() => setPending({ kind: "rotate", rule })}>
                          <Link2 />
                          更换链接
                        </button>
                        <hr />
                        <button
                          className="text-red-700"
                          onClick={() => setPending({ kind: "delete", rule })}
                        >
                          <Trash2 />
                          删除分享
                        </button>
                      </Menu>
                    </div>
                  </article>
                );
              })}
            </div>
            <Pager data={shares.data} onChange={setPage} busy={stale} />
          </>
        )}
      </div>
      {editor && accounts.loading && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-900/10">
          <Spinner />
        </div>
      )}
      {editor && accounts.data && (
        <ShareEditor start={editor} boxes={boxes} onClose={() => setEditor(null)} onSaved={saved} />
      )}
      {logs && (
        <AccessLog
          rule={logs}
          close={() => {
            setLogs(null);
            void shares.reload();
          }}
        />
      )}
      {detail && (
        <ShareReady url={base + "/s/" + detail.token} rule={detail} close={() => setDetail(null)} />
      )}
      {pending && (
        <ConfirmDialog
          open
          loading={!!busy}
          variant={pending.kind === "delete" ? "danger" : "warning"}
          title={
            pending.kind === "disable"
              ? "停用分享？"
              : pending.kind === "delete"
                ? "删除分享？"
                : "更换链接？"
          }
          description={
            pending.rule.name +
            "\n" +
            (pending.kind === "disable"
              ? "链接将停止访问，可以随时重新启用。"
              : pending.kind === "delete"
                ? "链接与访问记录将一并删除，无法恢复。原邮件会保留。"
                : "当前链接立即失效，其他设置会保留。")
          }
          confirmText={
            pending.kind === "disable"
              ? "确认停用"
              : pending.kind === "delete"
                ? "确认删除"
                : "更换链接"
          }
          onCancel={() => setPending(null)}
          onConfirm={() => update(pending.rule, pending.kind)}
        />
      )}
    </div>
  );
}
