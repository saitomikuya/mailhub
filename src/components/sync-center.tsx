"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, TriangleAlert } from "lucide-react";
import { requestJson, sendJson, messageOf, invalidateResources } from "@/lib/client";
import { useToast } from "./toast";
import { Modal, Spinner } from "./ui";
import { endpoint, nothingDue, type SyncResponse } from "./inbox/use-sync";

type Run = {
  runId: string;
  total: number;
  queued: number;
  running: number;
  cancelled: number;
  cancellable: number;
  failed: number;
  retryable: number;
  succeeded: number;
  inserted: number;
  retryAt: string | null;
  online: boolean;
  errors: string[] | null;
};
function Summary({ data }: { data: SyncResponse }) {
  const items = [
    [data.notDue, "尚未到同步时间"],
    [data.cooling, "服务冷却中"],
    [data.paused, "已暂停"],
    [data.blocked, "需要重新授权"],
    [data.passive, "域名或转发地址"],
    [data.queued + data.running, "复用已有任务"],
  ] as const;
  return (
    <div className="space-y-4 text-sm">
      <p>
        本次新增 <strong className="text-accent">{data.added}</strong>{" "}
        个同步任务。后台分批查新，离开页面后仍会继续。
      </p>
      <div className="divide-y divide-line rounded-xl border border-line px-4">
        {items
          .filter(([count]) => count)
          .map(([count, title]) => (
            <div className="flex justify-between gap-2 py-2.5" key={title}>
              <span className="text-quiet">{title}</span>
              <b>{count}</b>
            </div>
          ))}
      </div>
      {!data.total && <p className="hint">{nothingDue(data)}</p>}
    </div>
  );
}

export function SyncCenter() {
  const toast = useToast();
  const [preview, setPreview] = useState<SyncResponse | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [tracking, setTracking] = useState("");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const asking = useRef(false);
  const showPreview = useCallback(async () => {
    if (asking.current) return;
    asking.current = true;
    try {
      setPreview(await requestJson<SyncResponse>(endpoint + "?preview=1"));
    } catch (e) {
      toast.error(messageOf(e));
    } finally {
      asking.current = false;
    }
  }, [toast]);
  useEffect(() => {
    const track = (e: Event) => setTracking((e as CustomEvent<string>).detail);
    window.addEventListener("mailhub:sync-all", showPreview);
    window.addEventListener("mailhub:track", track);
    return () => {
      window.removeEventListener("mailhub:sync-all", showPreview);
      window.removeEventListener("mailhub:track", track);
    };
  }, [showPreview]);

  useEffect(() => {
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let reading = false;
    let done = false;
    let current = tracking;
    async function read() {
      if (ctrl.signal.aborted || done || reading || document.hidden) return;
      clearTimeout(timer);
      reading = true;
      try {
        const { run: next } = await requestJson<{ run: Run | null }>(
          endpoint + (current ? "?run=" + current : ""),
          { signal: ctrl.signal },
        );
        if (ctrl.signal.aborted) return;
        setIssue("");
        if (!next) {
          done = true;
          setRun(null);
          setOpen(false);
          return;
        }
        current = next.runId;
        setRun(next);
        if (!next.queued && !next.running) {
          done = true;
          invalidateResources("/api/accounts");
          invalidateResources("/api/emails");
          window.dispatchEvent(new Event("mailhub:sync-end"));
          if (next.failed) toast.error(next.failed + " 个邮箱同步失败，请查看同步进度");
          else if (!next.cancelled)
            toast.success(
              next.inserted ? "收到 " + next.inserted + " 封新邮件" : "同步完成，暂无新邮件",
            );
          return;
        }
        timer = setTimeout(
          read,
          next.queued > 100 ? 4500 : next.retryAt && !next.running ? 8000 : 2200,
        );
      } catch (e) {
        if (!ctrl.signal.aborted) {
          setIssue(messageOf(e));
          timer = setTimeout(read, 10000);
        }
      } finally {
        reading = false;
      }
    }
    void read();
    document.addEventListener("visibilitychange", read);
    return () => {
      ctrl.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", read);
    };
  }, [tracking, toast]);

  async function action(op: "start" | "retry" | "cancel") {
    if (busy) return;
    setBusy(true);
    try {
      if (op === "cancel") {
        const res = await sendJson<{ run: Run }>(
          endpoint,
          { runId: run?.runId, action: op },
          "PATCH",
        );
        setRun(res.run);
        toast.info(
          res.run.cancelled
            ? "已取消尚未开始的请求，其他人发起的任务会继续"
            : "任务已开始，无法取消",
        );
        return;
      }
      const res =
        op === "start"
          ? await sendJson<SyncResponse>(endpoint)
          : await sendJson<SyncResponse>(endpoint, { runId: run?.runId, action: op }, "PATCH");
      setPreview(null);
      if (res.runId) {
        if (res.runId !== run?.runId) setRun(null);
        setTracking(res.runId);
        setOpen(true);
      } else {
        toast.info(nothingDue(res));
        setOpen(false);
      }
    } catch (e) {
      toast.error(messageOf(e));
    } finally {
      setBusy(false);
    }
  }
  const active = run && !!(run.queued + run.running);
  const finished = run ? run.total - run.queued - run.running : 0;
  // A single-mailbox request can finish while a larger run is still active.
  // Resume that run after the current result has been dismissed.
  useEffect(() => {
    if (tracking && !open && run?.runId === tracking && !active && !run.failed) setTracking("");
  }, [tracking, open, run, active]);
  const close = () => {
    setOpen(false);
    if (!active) {
      setRun(null);
      setTracking("");
    }
  };
  return (
    <>
      {run && (active || run.failed > 0) && (
        <button
          type="button"
          className="inline-flex min-h-11 min-w-9 items-center justify-center gap-1.5 text-xs font-medium text-accent md:mr-3"
          aria-label="同步进度"
          onClick={() => setOpen(true)}
        >
          {active ? (
            <RefreshCw className="size-4 animate-spin" />
          ) : (
            <TriangleAlert className="size-4 text-amber-600" />
          )}
          <span className="hidden tabular-nums lg:inline">
            {active ? finished + " / " + run.total : "同步异常"}
          </span>
        </button>
      )}
      {preview && (
        <Modal
          title="同步全部邮箱"
          className="max-w-[440px]"
          busy={busy}
          onClose={() => setPreview(null)}
          footer={
            <>
              <button className="btn" disabled={busy} onClick={() => setPreview(null)}>
                {preview.total ? "取消" : "知道了"}
              </button>
              {!!preview.total && (
                <button
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => void action("start")}
                >
                  {busy && <Spinner />}
                  {preview.added ? "同步 " + preview.added + " 个邮箱" : "查看进度"}
                </button>
              )}
            </>
          }
        >
          <Summary data={preview} />
        </Modal>
      )}
      {open && !preview && (
        <Modal
          title="同步进度"
          className="max-w-[460px]"
          busy={busy}
          onClose={close}
          footer={
            <>
              {run && run.cancellable > 0 && (
                <button className="btn" disabled={busy} onClick={() => void action("cancel")}>
                  取消排队
                </button>
              )}
              {run && !active && run.retryable > 0 && (
                <button className="btn" disabled={busy} onClick={() => void action("retry")}>
                  仅重试失败项
                </button>
              )}
              <button className="btn btn-primary" disabled={busy} onClick={close}>
                {active ? "收起" : "完成"}
              </button>
            </>
          }
        >
          {issue && (
            <p className="hint" role="alert">
              {issue}，正在重新连接
            </p>
          )}
          {!run ? (
            <Spinner />
          ) : (
            <div className="space-y-4 text-sm">
              <div className="flex justify-between font-medium" aria-live="polite">
                <span>
                  已结束 {finished} / {run.total}
                </span>
                <span>新增 {run.inserted} 封</span>
              </div>
              <progress
                className="h-2 w-full accent-blue-600"
                value={finished}
                max={run.total}
                aria-label="同步完成比例"
              />
              <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-3 text-center text-quiet">
                <span>运行中 {run.running}</span>
                <span>排队 {run.queued}</span>
                <span>失败 {run.failed}</span>
              </div>
              {run.cancelled > 0 && <p className="hint">已取消 {run.cancelled} 个</p>}
              {active && !run.online && (
                <p className="text-amber-700">同步服务暂未就绪，任务已保留。请检查 Worker 状态。</p>
              )}
              {run.retryAt && (
                <p className="hint">
                  部分邮箱需等待至 {new Date(run.retryAt).toLocaleString("zh-CN")} 后重试。
                </p>
              )}
              {run.failed > 0 && (
                <div className="break-anywhere text-quiet">
                  {run.errors?.join("、")}{" "}
                  <Link
                    href="/admin/accounts?filter=attention"
                    className="text-accent"
                    onClick={close}
                  >
                    去处理
                  </Link>
                </div>
              )}
            </div>
          )}
        </Modal>
      )}
    </>
  );
}
