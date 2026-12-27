"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export function messageOf(error: unknown) {
  return error instanceof Error ? error.message : "请求失败，请重试";
}

export async function requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  const ctrl = new AbortController();
  const cancel = () => ctrl.abort();
  if (init.signal?.aborted) cancel();
  else init.signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, init.method && init.method !== "GET" ? 120_000 : 25_000);
  let data;
  try {
    response = await fetch(path, { cache: "no-store", ...init, signal: ctrl.signal });
    data = await response.json().catch(() => null);
    if (ctrl.signal.aborted) throw new Error("aborted");
  } catch (error) {
    if (init.signal?.aborted) throw error;
    if (ctrl.signal.aborted) throw new ApiError("请求超时，请刷新后重试", 0);
    throw new ApiError("网络连接失败，请检查网络后重试", 0);
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener("abort", cancel);
  }
  if (response.status === 401 && window.location.pathname.startsWith("/admin")) {
    window.location.replace("/login");
  }
  if (!response.ok || !data) throw new ApiError(data?.error || "请求失败，请稍后重试", response.status);
  return data as T;
}

// One opaque identifier per open page, never reused as an authentication token.
export const inboxViewId = typeof window !== "undefined" ? window.crypto?.randomUUID?.() : undefined;

export function sendJson<T = { ok: boolean }>(
  path: string,
  body?: unknown,
  method = "POST",
  signal?: AbortSignal,
) {
  return requestJson<T>(path, {
    method,
    signal,
    headers: {
      "Content-Type": "application/json",
      ...(inboxViewId && path.startsWith("/api/emails/") ? { "X-MailHub-View": inboxViewId } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const RESOURCE_CACHE_LIMIT = 40;
const resourceCache = new Map<string, unknown>();

function cacheSet(key: string, value: unknown) {
  if (resourceCache.has(key)) resourceCache.delete(key);
  resourceCache.set(key, value);
  while (resourceCache.size > RESOURCE_CACHE_LIMIT) {
    const oldest = resourceCache.keys().next().value;
    if (oldest === undefined) break;
    resourceCache.delete(oldest);
  }
}

// Keep data on a quiet refresh, but never show the old mailbox under a new filter.
export function useResource<T>(path: string | null, initial?: { key: string; value: T }) {
  const [result, setResult] = useState<{ key: string; value?: T; error?: string } | undefined>(() => {
    if (initial && initial.key === path) {
      cacheSet(initial.key, initial.value);
      return initial;
    }
    if (path && resourceCache.has(path)) {
      return { key: path, value: resourceCache.get(path) as T };
    }
    return undefined;
  });
  const [refreshing, setRefreshing] = useState(false);
  const seededKey = useRef<string | undefined>(
    initial && initial.key === path ? initial.key : undefined,
  );
  const pending = useRef<AbortController | null>(null);
  const latest = useRef(path);
  latest.current = path;
  const load = useCallback(async () => {
    const key = latest.current;
    pending.current?.abort();
    if (!key) return;
    const ctrl = new AbortController();
    pending.current = ctrl;
    setRefreshing(true);
    try {
      const value = await requestJson<T>(key, { signal: ctrl.signal });
      if (!ctrl.signal.aborted && latest.current === key) {
        cacheSet(key, value);
        setResult({ key, value });
      }
    } catch (error) {
      if (!ctrl.signal.aborted && latest.current === key) {
        const dropCached =
          error instanceof ApiError && [401, 403, 404, 410].includes(error.status);
        if (dropCached) resourceCache.delete(key);
        setResult((prev) => ({
          key,
          value:
            !dropCached
              ? prev?.key === key
                ? prev.value
                : resourceCache.has(key)
                  ? (resourceCache.get(key) as T)
                  : undefined
              : undefined,
          error: messageOf(error),
        }));
      }
    } finally {
      if (!ctrl.signal.aborted) setRefreshing(false);
    }
  }, []);
  useEffect(() => {
    let mounted = true;
    if (path && seededKey.current === path) {
      seededKey.current = undefined;
      return () => {
        mounted = false;
        pending.current?.abort();
      };
    }
    if (path)
      queueMicrotask(() => {
        if (mounted) void load();
      });
    else {
      setResult(undefined);
      setRefreshing(false);
    }
    return () => {
      mounted = false;
      pending.current?.abort();
    };
  }, [load, path]);
  const update = useCallback((fn: (current: T) => T) => {
    const key = latest.current;
    setResult((prev) => {
      if (prev?.key === key && prev.value) {
        const next = fn(prev.value);
        if (key) cacheSet(key, next);
        return { ...prev, value: next };
      }
      return prev;
    });
  }, []);
  const current: { key: string; value?: T; error?: string } | undefined =
    result?.key === path
      ? result
      : initial && initial.key === path
        ? initial
        : path && resourceCache.has(path)
          ? { key: path, value: resourceCache.get(path) as T }
          : undefined;
  return {
    data: current?.value,
    error: current?.error,
    loading: Boolean(path && !current),
    refreshing,
    reload: load,
    update,
  };
}

export function useDebouncedText(value: string, delay = 250) {
  const [text, setText] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setText(value.trim()), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return value.trim() ? text : "";
}

export function useClock(period = 30_000) {
  const [time, setTime] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setTime(Date.now());
    const interval = setInterval(tick, period);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [period]);
  return time;
}
