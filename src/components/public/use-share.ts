"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ShareMode } from "@/db/schema";
import type { PublicEmailDTO } from "@/lib/public-share";
import { ApiError, messageOf, requestJson, sendJson } from "@/lib/client";

export interface PublicRule {
  name: string;
  description: string;
  mode: ShareMode;
  single: boolean;
  expiresAt: string | null;
  version: string;
  timeWindowMinutes: number | null;
  allowRawBody: boolean;
  allowActionLinks: boolean;
  allowDownloadEml: boolean;
  allowDownloadPdf: boolean;
  allowDownloadAttachments: boolean;
  refreshCooldownSec: number;
  cooldownRemainingSec: number;
}
export type Feed = { rule: PublicRule; emails: PublicEmailDTO[]; serverTime: number };
type Refreshed = {
  emails: PublicEmailDTO[];
  cooldownRemainingSec: number;
  syncState: "done" | "local" | "queued" | "running" | "paused" | "cooling";
  lastSyncAt?: number;
  version: string;
  serverTime: number;
};
export type Failure = { message: string; status: number };
function errorInfo(e: unknown): Failure {
  return { message: messageOf(e), status: e instanceof ApiError ? e.status : 0 };
}

export function useShare(token: string, initial?: { data?: Feed; failure?: Failure }) {
  const api = "/api/public/" + encodeURIComponent(token);
  const [data, setData] = useState<Feed | undefined>(() => initial?.data);
  const [failure, setFailure] = useState<Failure | undefined>(() => initial?.failure);
  const [notice, setNotice] = useState("");
  const [connected, setConnected] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [offline, setOffline] = useState(false);
  const [connectionAttempt, reconnect] = useState(0);
  const [checked, setChecked] = useState(initial?.data?.serverTime);
  const [refreshing, setRefreshing] = useState(false);
  const [cooldown, setCooldown] = useState(() =>
    initial?.data ? Date.now() + initial.data.rule.cooldownRemainingSec * 1000 : 0,
  );
  const [offset, setOffset] = useState(() =>
    initial?.data ? initial.data.serverTime - Date.now() : 0,
  );
  const seededToken = useRef(initial?.data || initial?.failure ? token : undefined);
  const pending = useRef<AbortController | null>(null);
  const activeRefresh = useRef<AbortController | null>(null);
  const { rule } = data || {};
  const version = rule?.version;
  const clock = useCallback((serverTime: number, seconds: number) => {
    setOffset(serverTime - Date.now());
    setCooldown((current) => Math.max(current, Date.now() + seconds * 1000));
  }, []);
  const clear = useCallback(() => {
    activeRefresh.current?.abort();
    pending.current?.abort();
    setWaiting(false);
    setChecked(undefined);
    setCooldown(0);
    setRefreshing(false);
    setData(undefined);
    setFailure(undefined);
    setNotice("");
  }, []);
  const fail = useCallback(
    (e: unknown) => {
      const info = errorInfo(e);
      if ([401, 403, 404, 410].includes(info.status)) clear();
      setFailure(info);
    },
    [clear],
  );
  const load = useCallback(
    async (silent = false) => {
      pending.current?.abort();
      const ctrl = new AbortController();
      pending.current = ctrl;
      try {
        const next = await requestJson<Feed>(api + "?summary=1" + (silent ? "&silent=1" : ""), {
          signal: ctrl.signal,
        });
        if (ctrl.signal.aborted) return;
        setFailure(undefined);
        setChecked(next.serverTime);
        setData(next);
        clock(next.serverTime, next.rule.cooldownRemainingSec);
      } catch (e) {
        if (!ctrl.signal.aborted) fail(e);
      }
    },
    [api, fail, clock],
  );
  useEffect(() => {
    if (seededToken.current === token) {
      seededToken.current = undefined;
      return () => {
        pending.current?.abort();
        activeRefresh.current?.abort();
      };
    }
    clear();
    void load();
    return () => {
      pending.current?.abort();
      activeRefresh.current?.abort();
    };
  }, [load, clear, token]);
  useEffect(() => {
    if (!version) return;
    const events = new EventSource(api + "/stream");
    let connectedOnce = false;
    let again: ReturnType<typeof setTimeout> | undefined;
    let invalidated = false;
    const revalidate = () => {
      if (invalidated) return;
      invalidated = true;
      events.close();
      clear();
      void load(true);
    };
    const schedule = () => {
      if (!again && !document.hidden)
        again = setTimeout(() => {
          again = undefined;
          void load(true);
        }, 480);
    };
    let deadlineTimer: ReturnType<typeof setTimeout>;
    let reconnectTimer: ReturnType<typeof setTimeout>;
    events.addEventListener("connected", (evt) => {
      const info = JSON.parse(evt.data);
      if (info.version !== version) {
        revalidate();
        return;
      }
      clearTimeout(deadlineTimer);
      const ttl = info.deadline - (info.serverTime ?? Date.now());
      if (info.deadline && ttl < 2000000000)
        deadlineTimer = setTimeout(revalidate, Math.max(0, ttl + 50));
      setConnected(true);
      setOffline(false);
      if (connectedOnce) schedule();
      connectedOnce = true;
    });
    events.addEventListener("new_email", schedule);
    events.addEventListener("revalidate", revalidate);
    events.addEventListener("rule_changed", revalidate);
    events.onerror = () => {
      setConnected(false);
      setOffline(true);
      if (events.readyState === EventSource.CLOSED) {
        schedule();
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => reconnect((n) => n + 1), 65000 + Math.random() * 5000);
      }
    };
    const resume = () => {
      if (!document.hidden) schedule();
    };
    const disconnect = () => {
      setOffline(true);
      setConnected(false);
    };
    window.addEventListener("online", resume);
    window.addEventListener("offline", disconnect);
    // Spread periodic reconciliation after a shared outage or mass page load.
    // Rule changes and access deadlines still invalidate the page immediately.
    let check: ReturnType<typeof setTimeout>;
    const reconcile = () => {
      check = setTimeout(
        () => {
          if (!document.hidden && !invalidated) void load(true);
          if (!invalidated) reconcile();
        },
        80000 + Math.random() * 20000,
      );
    };
    reconcile();
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pageshow", resume);
    return () => {
      setConnected(false);
      clearTimeout(again);
      clearTimeout(reconnectTimer);
      clearTimeout(deadlineTimer);
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", disconnect);
      clearTimeout(check);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("pageshow", resume);
      events.close();
    };
  }, [api, clear, load, version, connectionAttempt]);

  // Expiry is enforced on the server for every request. Also clear an open page
  // without waiting for a new message or an SSE heartbeat.
  useEffect(() => {
    if (!data) return;
    const { rule, emails } = data;
    let timer: ReturnType<typeof setTimeout>;
    function expire() {
      const now = Date.now() + offset;
      const end = rule.expiresAt ? Date.parse(rule.expiresAt) : Infinity;
      if (end <= now) {
        pending.current?.abort();
        clear();
        setFailure({ status: 410, message: "分享链接已到期" });
        return;
      }
      const ttl = (rule.timeWindowMinutes || 0) * 60_000;
      const remaining = ttl ? emails.filter((e) => Date.parse(e.receivedAt) + ttl > now) : emails;
      if (remaining.length < emails.length) {
        setData((prev) => (prev && prev === data ? { ...prev, emails: remaining } : prev));
        return;
      }
      const deadline = Math.min(
        end,
        ...remaining.map((e) => (ttl ? Date.parse(e.receivedAt) + ttl : Infinity)),
      );
      if (Number.isFinite(deadline))
        timer = setTimeout(expire, Math.min(2_000_000_000, Math.max(1, deadline - now + 2)));
    }
    const resume = () => {
      if (!document.hidden) {
        clearTimeout(timer);
        expire();
      }
    };
    expire();
    document.addEventListener("visibilitychange", resume);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [data, offset, clear]);
  useEffect(() => {
    if (!notice || waiting) return;
    const t = setTimeout(() => setNotice(""), 4500);
    return () => clearTimeout(t);
  }, [notice, waiting]);

  useEffect(() => {
    if (!waiting || !version) return;
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;
    async function check() {
      if (ctrl.signal.aborted) return;
      if (document.hidden) {
        timer = setTimeout(check, 10000);
        return;
      }
      try {
        const info = await requestJson<
          Pick<Refreshed, "syncState" | "version" | "lastSyncAt"> & {
            retryAt?: number;
            serverTime: number;
            waitingForWorker?: boolean;
          }
        >(api + "/refresh", { signal: ctrl.signal });
        if (ctrl.signal.aborted) return;
        if (info.version !== version) {
          clear();
          await load(true);
          return;
        }
        if (info.syncState === "running" || info.syncState === "queued") {
          setNotice(
            info.waitingForWorker
              ? "查新服务暂未连接，恢复后将继续"
              : info.retryAt && info.retryAt > info.serverTime
                ? "邮箱服务要求稍候，稍后将自动重试"
                : info.syncState === "queued"
                  ? "已排队，新邮件会自动显示"
                  : "正在查新",
          );
          timer = setTimeout(check, Math.min(30000, 4000 * ++attempts));
          return;
        }
        setWaiting(false);
        if (info.retryAt)
          setCooldown((t) => Math.max(t, Date.now() + info.retryAt! - info.serverTime));
        setNotice(
          info.syncState === "paused"
            ? "暂时无法查新，请联系分享人"
            : info.syncState === "cooling"
              ? "邮箱服务要求稍候，将自动重试"
              : info.syncState === "done"
                ? "查新完成"
                : "已刷新列表",
        );
        await load(true);
      } catch (e) {
        if (!ctrl.signal.aborted) {
          setWaiting(false);
          fail(e);
        }
      }
    }
    timer = setTimeout(check, 3500);
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [waiting, api, version, clear, load, fail]);

  async function refresh() {
    if (!data || refreshing || waiting || cooldown > Date.now()) return;
    const ctrl = new AbortController();
    activeRefresh.current = ctrl;
    setRefreshing(true);
    setNotice("");
    setFailure(undefined);
    try {
      const next = await sendJson<Refreshed>(
        api + "/refresh?summary=1",
        undefined,
        "POST",
        ctrl.signal,
      );
      if (ctrl.signal.aborted) return;
      if (next.version !== data.rule.version) {
        clear();
        await load(true);
        return;
      }
      clock(next.serverTime, next.cooldownRemainingSec);
      setChecked(next.serverTime);
      setData((prev) =>
        prev?.rule.version === next.version && prev.serverTime <= next.serverTime
          ? { ...prev, serverTime: next.serverTime, emails: next.emails }
          : prev,
      );
      setWaiting(next.syncState === "queued" || next.syncState === "running");
      setNotice(
        {
          queued: "已排队，新邮件会自动显示",
          running: "正在查新",
          local: "已刷新列表，来信会自动显示",
          cooling: "正在冷却，请稍后再查",
          paused: "暂时无法查新，请联系分享人",
          done: "查新完成",
        }[next.syncState],
      );
    } catch (e) {
      if (!ctrl.signal.aborted) fail(e);
    } finally {
      if (!ctrl.signal.aborted) setRefreshing(false);
    }
  }
  async function unlock(passcode: string) {
    await sendJson(api + "/unlock", { passcode });
    await load();
  }
  return {
    api,
    data,
    connected,
    refreshing,
    refresh,
    cooldown,
    unlock,
    notice,
    load,
    failure,
    waiting,
    offline,
    checked,
  };
}
