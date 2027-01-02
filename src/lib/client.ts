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

// An SSE session-ended event or an unrelated 401 may arrive before the
// logout response clears the cookie. Complete that POST and navigate once.
let logoutRequest: Promise<unknown> | undefined;
let leaving = false;
export function redirectToLogin() {
  if (leaving) return;
  leaving = true;
  invalidateResources();
  const go = () => window.location.replace("/login");
  if (logoutRequest) void logoutRequest.then(go, go);
  else go();
}

export async function logoutAdmin() {
  logoutRequest ??= sendJson("/api/auth/logout");
  try {
    await logoutRequest;
    redirectToLogin();
  } finally {
    logoutRequest = undefined;
  }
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
  if (response.status === 401 && window.location.pathname.startsWith("/admin")) redirectToLogin();
  if (!response.ok || !data)
    throw new ApiError(data?.error || "请求失败，请稍后重试", response.status);
  if (init.method && init.method !== "GET" && !path.startsWith("/api/public/")) {
    if (path.startsWith("/api/emails/")) {
      if (path !== "/api/emails/bulk" || data.proof == null) {
        invalidateResources("/api/emails");
        invalidateResources("/api/accounts");
      }
    } else if (!path.endsWith("/test")) invalidateResources();
  }
  return data as T;
}

// One opaque identifier per open page, never reused as an authentication token.
export const inboxViewId =
  typeof window !== "undefined" ? window.crypto?.randomUUID?.() : undefined;

export function sendJson<T = { ok: boolean }>(
  path: string,
  body?: unknown,
  method = "POST",
  signal?: AbortSignal,
  version?: string,
) {
  return requestJson<T>(path, {
    method,
    signal,
    headers: {
      "Content-Type": "application/json",
      ...(version ? { "X-MailHub-Version": version } : {}),
      ...(inboxViewId && path.startsWith("/api/emails/") ? { "X-MailHub-View": inboxViewId } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const RESOURCE_CACHE_LIMIT = 32;
type Entry = { value: unknown; at: number };
type Pending = {
  promise: Promise<unknown>;
  ctrl: AbortController;
  subscribers: number;
  prefetch: boolean;
};
const resourceCache = new Map<string, Entry>();
const pendingReads = new Map<string, Pending>();

function cacheable(key: string) {
  return (
    typeof window !== "undefined" &&
    /^\/api\/(emails|accounts|shares|settings)(\?|$|\/[0-9a-f-]+$)/.test(key)
  );
}

function cacheSet(key: string, value: unknown) {
  if (!cacheable(key)) return;
  resourceCache.delete(key);
  resourceCache.set(key, { value, at: Date.now() });
  while (resourceCache.size > RESOURCE_CACHE_LIMIT) {
    resourceCache.delete(resourceCache.keys().next().value!);
  }
}

export function invalidateResources(prefix = "") {
  for (const key of resourceCache.keys()) {
    if (key.startsWith(prefix)) resourceCache.delete(key);
  }
  // Detach in-flight reads. A mutation must not repopulate the cache with
  // an older response. Consumers that still need data can request it again.
  for (const [key, entry] of pendingReads) {
    if (key.startsWith(prefix)) {
      pendingReads.delete(key);
      if (!entry.subscribers) entry.ctrl.abort();
    }
  }
}

function readShared(key: string, prefetch: boolean): Pending {
  const existing = pendingReads.get(key);
  if (existing && !existing.ctrl.signal.aborted) return existing;
  const ctrl = new AbortController();
  const entry: Pending = {
    ctrl,
    subscribers: 0,
    prefetch,
    promise: requestJson(key, { signal: ctrl.signal })
      .then((value) => {
        if (pendingReads.get(key) === entry) cacheSet(key, value);
        return value;
      })
      .finally(() => {
        if (pendingReads.get(key) === entry) pendingReads.delete(key);
      }),
  };
  pendingReads.set(key, entry);
  return entry;
}

export function prefetchResource(path: string | null | undefined) {
  if (!path || !cacheable(path) || document.hidden || pendingReads.has(path)) return;
  const conn = (
    navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }
  ).connection;
  if (
    conn?.saveData ||
    /2g|3g/.test(conn?.effectiveType ?? "") ||
    matchMedia("(pointer: coarse)").matches
  )
    return;
  const entry = resourceCache.get(path);
  if (entry && Date.now() - entry.at < 5_000) return;
  if ([...pendingReads.values()].filter((e) => e.prefetch).length >= 2) return;
  void readShared(path, true).promise.catch(() => undefined);
}

type ResourceState<T> = { key: string; value?: T; error?: string };
function cached<T>(path: string | null): ResourceState<T> | undefined {
  const entry = path && resourceCache.get(path);
  if (path && entry && Date.now() - entry.at < 5_000) return { key: path, value: entry.value as T };
}

export function useResource<T>(
  path: string | null,
  initial?: { key: string; value: T },
  options?: { keepPrevious?: boolean },
) {
  const [result, setResult] = useState<ResourceState<T> | undefined>(() =>
    initial?.key === path ? initial : cached<T>(path),
  );
  const seeded = useRef(initial?.key === path ? initial : undefined);
  const [refreshing, setRefreshing] = useState(false);
  const latest = useRef(path);
  latest.current = path;
  const pending = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    const key = latest.current;
    pending.current?.abort();
    if (!key) return;
    const ctrl = new AbortController();
    pending.current = ctrl;
    setRefreshing(true);
    const entry = cacheable(key) ? readShared(key, false) : undefined;
    const release = () => {
      if (entry && --entry.subscribers === 0 && !entry.prefetch) entry.ctrl.abort();
    };
    if (entry) {
      entry.subscribers++;
      ctrl.signal.addEventListener("abort", release, { once: true });
    }
    try {
      const value = entry
        ? ((await entry.promise) as T)
        : await requestJson<T>(key, { signal: ctrl.signal });
      if (!ctrl.signal.aborted && latest.current === key) setResult({ key, value });
    } catch (error) {
      if (ctrl.signal.aborted || latest.current !== key) return;
      const drop = error instanceof ApiError && [401, 403, 404, 410].includes(error.status);
      if (drop) resourceCache.delete(key);
      setResult((prev) => ({
        key,
        value: !drop && prev?.key === key ? prev.value : undefined,
        error: messageOf(error),
      }));
    } finally {
      if (!ctrl.signal.aborted) {
        ctrl.signal.removeEventListener("abort", release);
        if (entry) entry.subscribers--;
        setRefreshing(false);
      }
    }
  }, []);
  useEffect(() => {
    let mounted = true;
    const seed = seeded.current;
    seeded.current = undefined;
    setRefreshing(false);
    if (!path) setResult(undefined);
    else if (seed?.key === path) cacheSet(path, seed.value);
    else {
      const warm = cached<T>(path);
      if (warm) setResult(warm);
      else
        queueMicrotask(() => {
          if (mounted) void load();
        });
    }
    return () => {
      mounted = false;
      pending.current?.abort();
    };
  }, [load, path]);
  const update = useCallback((fn: (current: T) => T) => {
    const key = latest.current;
    setResult((prev) => {
      if (!key || prev?.key !== key || prev.value === undefined) return prev;
      const value = fn(prev.value);
      cacheSet(key, value);
      return { ...prev, value };
    });
  }, []);
  const current = result?.key === path ? result : cached<T>(path);
  const previous = options?.keepPrevious && path && !current ? result?.value : undefined;
  const data = current?.value ?? previous;
  return {
    data,
    error: current?.error,
    refreshing,
    update,
    reload: load,
    loading: Boolean(path && data === undefined && !current?.error),
    switching: previous !== undefined,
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
