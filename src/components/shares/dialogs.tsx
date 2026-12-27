"use client";

import { useState } from "react";
import { ArrowUpRight, Check, Clock3, History, LockKeyhole, RefreshCw } from "lucide-react";
import { cn, formatDateTime } from "@/lib/utils";
import { useResource } from "@/lib/client";
import { CopyButton } from "../copy-button";
import { Empty, Feedback, IconButton, Modal, Spinner } from "../ui";
import { actionLabels, permissionLabel, type Rule } from "./model";

interface LogRow {
  id: string;
  action: string;
  emailSubject: string | null;
  clientIp: string;
  userAgent: string;
  createdAt: string;
}

export function AccessLog({ rule, close }: { rule: Rule; close: () => void }) {
  const [action, setAction] = useState("");
  const { data, error, reload, refreshing, loading } = useResource<{ logs: LogRow[] }>(
    "/api/shares/" + rule.id + "/logs?limit=200",
  );
  const rows = (data?.logs || []).filter((l) => !action || l.action.startsWith(action));
  return (
    <Modal title="访问记录" className="sm:w-[680px]" onClose={close}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">{rule.name}</span>
        <select
          value={action}
          onChange={(e) => setAction(e.target.value)}
          className="control w-32 text-sm"
          aria-label="筛选操作"
        >
          <option value="">全部操作</option>
          <option value="VIEW">访问页面</option>
          <option value="REFRESH">手动刷新</option>
          <option value="DOWNLOAD_">所有下载</option>
          <option value="DOWNLOAD_EML">下载 EML</option>
          <option value="DOWNLOAD_PDF">导出 PDF</option>
          <option value="DOWNLOAD_ATTACHMENT">下载附件</option>
        </select>
        <IconButton label="刷新记录" disabled={refreshing} onClick={() => void reload()}>
          <RefreshCw className={refreshing ? "animate-spin" : ""} />
        </IconButton>
      </div>
      <Feedback error={error} retry={reload} className="mt-3" />
      {loading ? (
        <Spinner className="mx-auto my-8" />
      ) : !rows.length ? (
        <Empty icon={<History />} title="暂无访问记录" />
      ) : (
        <div data-sensitive="">
          <p className="hint mt-3">显示最近 200 条中的 {rows.length} 条</p>
          {rows.map((row) => (
            <details key={row.id} className="mt-3 border-t border-line pt-3">
              <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 text-xs leading-5 text-quiet">
                <span className="tag tag-accent">{actionLabels[row.action] || row.action}</span>
                <span className="break-anywhere">{row.clientIp}</span>
                <time className="ml-auto tabular-nums">{formatDateTime(row.createdAt)}</time>
                {row.emailSubject && <span className="w-full truncate">{row.emailSubject}</span>}
              </summary>
              <div className="hint mt-2 break-anywhere rounded-lg bg-slate-50 p-3">
                {row.userAgent || "无设备信息"}
              </div>
            </details>
          ))}
        </div>
      )}
    </Modal>
  );
}

export function ShareReady({ url, rule, close }: { url: string; rule: Rule; close: () => void }) {
  const active = rule.isActive && (!rule.expiresAt || Date.parse(rule.expiresAt) > Date.now());
  return (
    <Modal
      title={active ? "分享链接已生成" : "链接已更新"}
      onClose={close}
      footer={
        <>
          {active && (
            <a className="btn btn-plain mr-auto" href={url} target="_blank" rel="noreferrer">
              预览
              <ArrowUpRight />
            </a>
          )}
          <button type="button" className="btn" onClick={close}>
            完成
          </button>
          <CopyButton value={url} label="复制链接" variant="primary" size="md" />
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center gap-3">
          <span
            className={cn(
              "grid size-9 shrink-0 place-items-center rounded-full",
              active ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-quiet",
            )}
          >
            <Check className="size-5" />
          </span>
          <div className="min-w-0">
            <p className="break-anywhere text-sm font-semibold">{rule.name}</p>
            <p className="hint">
              {active
                ? (rule.sourceEmailId ? "仅此邮件" : "持续匹配") + " · " + permissionLabel(rule)
                : "当前链接未启用"}
            </p>
          </div>
        </div>
        <div
          className="select-all break-all rounded-xl bg-slate-50 p-3 font-mono text-[13px] text-quiet"
          data-sensitive=""
        >
          {url}
        </div>
        {rule.expiresAt && (
          <p className="hint flex items-center gap-2">
            <Clock3 className="size-4" />
            {formatDateTime(rule.expiresAt)} 到期
          </p>
        )}
        <p className="hint flex items-center gap-2">
          {rule.hasPasscode ? (
            <>
              <LockKeyhole className="size-4" />
              访问需要口令，请单独告知对方。
            </>
          ) : (
            "任何持有此链接的人都可访问，请妥善保管。"
          )}
        </p>
      </div>
    </Modal>
  );
}
