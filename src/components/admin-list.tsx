"use client";
import { ChevronLeft, ChevronRight, Activity } from "lucide-react";
import { useRef } from "react";
import { useResource } from "@/lib/client";
import { formatBytes } from "@/lib/utils";
import type { Mailboxes } from "./inbox/model";

export function useAdminList<T>(path: string, page: number, filters: Record<string, string>) {
  const query = new URLSearchParams();
  if (page > 1) query.set("page", String(page));
  for (const [k, v] of Object.entries(filters)) if (v) query.set(k, v);
  const result = useResource<T>(path + (query.size ? "?" + query.toString() : ""), undefined, {
    keepPrevious: true,
  });
  const prev = useRef<T | undefined>(undefined);
  if (result.data) prev.current = result.data;
  return {
    ...result,
    data: result.data || prev.current,
    switching: result.switching || !!result.error,
  };
}

export function Pager({
  data,
  onChange,
  busy,
}: {
  data?: { page?: number; pageSize?: number; matched?: number };
  onChange: (page: number) => void;
  busy?: boolean;
}) {
  const total = data?.matched ?? 0;
  const current = data?.page ?? 1;
  const last = Math.ceil(total / (data?.pageSize || 50));
  if (last < 2) return null;
  const go = (page: number) => {
    onChange(page);
    document.querySelector(".page-view")?.scrollTo({ top: 0 });
  };
  return (
    <nav
      aria-label="列表分页"
      className="flex items-center justify-center gap-2 py-3 text-xs text-quiet"
    >
      <span className="mr-2 tabular-nums">{total.toLocaleString("zh-CN")} 项</span>
      <button
        type="button"
        className="icon-btn"
        aria-label="上一页"
        disabled={busy || current <= 1}
        onClick={() => go(current - 1)}
      >
        <ChevronLeft />
      </button>
      <select
        className="control !w-auto !min-h-10 text-xs"
        disabled={busy}
        aria-label="跳到第几页"
        value={current}
        onChange={(e) => go(Number(e.target.value))}
      >
        {Array.from({ length: last }, (_, i) => (
          <option key={i} value={i + 1}>
            {i + 1} / {last}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="icon-btn"
        aria-label="下一页"
        disabled={busy || current === last}
        onClick={() => go(current + 1)}
      >
        <ChevronRight />
      </button>
    </nav>
  );
}

export function WorkerStatus({ health: h }: { health: NonNullable<Mailboxes["health"]> }) {
  const reasons = {
    cpu: "处理器繁忙",
    io: "磁盘读写繁忙",
    memory: "可用内存较少",
    disk: "可用空间不足",
    database: "数据库繁忙",
    provider: "服务商限流",
    recovering: "正在逐步恢复",
    configured: "按配置运行",
  };
  const reason = h.pressureReason && reasons[h.pressureReason];
  const message = !h.online
    ? "同步服务未连接，请检查 Worker"
    : h.freeBytes != null && h.freeBytes < 512 * 1024 * 1024
      ? "可用空间不足，请及时清理"
      : reason && h.pressureReason !== "configured"
        ? h.pressureReason === "recovering"
          ? "正在逐步恢复同步速度"
          : reason + "，已放慢后台同步"
        : h.ageSec >= 120
          ? "同步排队时间较长，实际间隔可能延长"
          : h.limited
            ? "服务商要求稍候，正在自动退避"
            : null;
  return (
    <details className="mt-4 rounded-xl border border-line bg-white px-4 text-xs text-quiet">
      <summary
        className={
          "flex min-h-11 cursor-pointer flex-wrap items-center gap-2 py-2 " +
          (message ? "text-amber-800" : "")
        }
      >
        <Activity className="size-4" />
        {message || "同步服务正常"}
        <span className="ml-auto tabular-nums">
          {h.running} 运行中 · {h.queued} 排队
        </span>
        <ChevronRight className="size-4" />
      </summary>
      <div className="grid gap-2 border-t border-line py-3 leading-5 sm:grid-cols-2">
        {h.online && h.providerLimit && (
          <span>
            同步与标记最多并行 {h.providerLimit} 项{reason ? " · " + reason : ""}
          </span>
        )}
        <span>
          最长等待 {h.ageSec} 秒 · IMAP 长连接 {h.idle || 0}
        </span>
        <span>
          本分钟 {h.requests} 次请求 · Gmail {h.units} 配额单位
        </span>
        <span>
          登录 {h.logins} · 合并 {h.merged} · 重试 {h.retries} · 限流 {h.limited}（
          {h.requests ? Math.round((h.limited * 100) / h.requests) : 0}%）
        </span>
        <span>
          数据库等待 {h.dbWait} · 文件可用空间{" "}
          {h.freeBytes == null ? "未知" : formatBytes(h.freeBytes)}
        </span>
      </div>
    </details>
  );
}
