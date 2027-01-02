"use client";

import { useEffect, useRef, useState } from "react";
import { messageOf, sendJson } from "@/lib/client";
import type { SyncSummary } from "@/lib/mail/queue";
import { useToast } from "../toast";

export type SyncResponse = SyncSummary & { runId: string | null };
export const endpoint = "/api/accounts/sync-all";
export function nothingDue(res: SyncResponse) {
  if (res.blocked) return "有邮箱需要重新授权，请在邮箱管理中处理";
  if (res.cooling && res.retryAt)
    return "邮箱正在冷却，" + new Date(res.retryAt).toLocaleTimeString("zh-CN") + " 后可再试";
  if (res.notDue) return "已按计划同步，暂时无需重复查新";
  return "没有需要主动同步的邮箱";
}
export function useSync(onComplete: () => void) {
  const toast = useToast();
  const [syncing, setSyncing] = useState("");
  const locked = useRef(false);
  useEffect(() => {
    window.addEventListener("mailhub:sync-end", onComplete);
    return () => window.removeEventListener("mailhub:sync-end", onComplete);
  }, [onComplete]);
  async function sync(id?: string) {
    if (locked.current) return;
    if (!id) {
      window.dispatchEvent(new CustomEvent("mailhub:sync-all"));
      return;
    }
    locked.current = true;
    setSyncing(id);
    try {
      const result = await sendJson<SyncResponse>("/api/accounts/" + id + "/sync");
      if (!result.runId) toast.info(nothingDue(result));
      else {
        toast.info(result.added ? "已加入后台同步" : "正在同步，无需重复提交");
        window.dispatchEvent(new CustomEvent("mailhub:track", { detail: result.runId }));
      }
    } catch (e) {
      toast.error(messageOf(e));
    } finally {
      locked.current = false;
      setSyncing("");
    }
  }
  return { sync, syncing };
}
