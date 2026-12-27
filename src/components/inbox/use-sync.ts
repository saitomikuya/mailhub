"use client";

import { useState } from "react";
import { messageOf, sendJson } from "@/lib/client";
import { useToast } from "../toast";

type SyncResponse = { inserted: number; total?: number; failed?: number; busy?: number | boolean };

export function useSync(onComplete: () => void) {
  const toast = useToast();
  const [syncing, setSyncing] = useState("");
  async function sync(id?: string) {
    if (syncing) return;
    setSyncing(id || "all");
    try {
      const res = await sendJson<SyncResponse>(
        id ? `/api/accounts/${id}/sync` : "/api/accounts/sync-all",
      );
      if (res.failed) toast.error(`${res.failed} 个邮箱同步失败，请在邮箱管理中查看`);
      else if (res.total === 0) toast.info("没有可同步的直连邮箱");
      else if (res.busy) toast.info("邮箱正在同步，新邮件将自动显示");
      else if (res.inserted > 0) toast.success(`收到 ${res.inserted} 封新邮件`);
      else toast.success("邮件已是最新");
    } catch (e) {
      toast.error(messageOf(e));
    } finally {
      setSyncing("");
      onComplete();
    }
  }
  return { sync, syncing };
}
