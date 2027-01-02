"use client";

import { useEffect, useState } from "react";
import {
  ArrowLeft,
  ChevronDown,
  Clock3,
  FileQuestion,
  LockKeyhole,
  RefreshCw,
  Search,
  ShieldCheck,
} from "lucide-react";
import { cn, formatDateTime } from "@/lib/utils";
import { messageOf } from "@/lib/client";
import type { PublicEmailDTO } from "@/lib/public-share";
import { Brand } from "./brand";
import { Empty, Feedback, SearchField, SecretField, Spinner } from "./ui";
import { type InitialPublicBody, OtpMail, ReceiptMail } from "./public/mail";
import { type Failure, type Feed, type PublicRule, useShare } from "./public/use-share";
import { windowLabel } from "./shares/model";

function Unlock({ unlock }: { unlock: (secret: string) => Promise<void> }) {
  const [passcode, setPasscode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await unlock(passcode);
    } catch (e) {
      setError(messageOf(e));
      setPasscode("");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="panel w-full max-w-[390px] space-y-5 p-6 sm:p-8"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="empty-icon mx-auto">
        <LockKeyhole />
      </div>
      <h1 className="text-center text-xl font-semibold">此分享需要口令</h1>
      <SecretField
        label="访问口令"
        value={passcode}
        setValue={setPasscode}
        maxLength={128}
        required
        placeholder="请输入分享人提供的口令"
      />
      <Feedback error={error} />
      <button
        className="btn btn-primary min-h-11 w-full text-sm"
        disabled={busy || !passcode.trim()}
      >
        {busy && <Spinner />}查看分享
      </button>
    </form>
  );
}

function Refresh({
  refreshing,
  refresh,
  cooldown,
}: {
  refreshing: boolean;
  refresh: () => void;
  cooldown: number;
}) {
  const [remaining, setRemaining] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const left = Math.max(0, Math.ceil((cooldown - Date.now()) / 1000));
      setRemaining(left);
      if (left) timer = setTimeout(tick, 1000);
    };
    tick();
    return () => clearTimeout(timer);
  }, [cooldown]);
  return (
    <button className="btn min-w-24" disabled={refreshing || !!remaining} onClick={refresh}>
      <RefreshCw className={refreshing ? "animate-spin" : ""} />
      {refreshing ? "刷新中" : remaining > 0 ? remaining + " 秒" : "刷新"}
    </button>
  );
}

function ReceiptList({
  api,
  rule,
  emails,
  initialBody,
}: {
  api: string;
  rule: PublicRule;
  emails: PublicEmailDTO[];
  initialBody?: InitialPublicBody;
}) {
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState("");
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const media = window.matchMedia("(min-width:1024px)");
    const update = () => setWide(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const term = q.trim().toLowerCase();
  const rows = emails.filter((m) => {
    const summary = m.extractedData?.receiptSummary;
    return (
      !term ||
      [
        m.subject,
        m.fromAddress,
        m.fromName,
        m.snippet,
        summary?.orderId,
        summary?.amount,
        summary?.date,
      ].some((v) => v?.toLowerCase().includes(term))
    );
  });
  const current = rows.find((m) => m.id === selected);
  if (rule.single)
    return <ReceiptMail api={api} mail={emails[0]} rule={rule} initialBody={initialBody} />;
  const mail = current || rows[0];
  return (
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[325px_minmax(0,1fr)]">
      <section
        className={cn("panel min-w-0 p-3 lg:sticky lg:top-5", !!current && "hidden lg:block")}
      >
        <SearchField
          value={q}
          onChange={setQ}
          label="搜索分享邮件"
          placeholder="搜索主题、发件人或订单号"
        />
        <div
          className="custom-scrollbar mt-3 space-y-1 lg:max-h-[calc(100dvh-170px)] lg:overflow-y-auto"
          data-sensitive=""
        >
          {rows.map((row) => (
            <button
              key={row.id}
              type="button"
              className={cn(
                "block w-full rounded-xl p-3 text-left hover:bg-slate-50",
                row.id === mail.id && "lg:bg-[#ecf2ff] lg:hover:bg-[#ecf2ff]",
              )}
              onClick={() => {
                setSelected(row.id);
                if (window.innerWidth < 1024) window.scrollTo({ top: 0 });
              }}
              aria-current={mail.id === row.id}
            >
              <span className="line-clamp-2 break-anywhere text-sm font-semibold leading-5">
                {row.subject || "（无主题）"}
              </span>
              <span className="hint mt-1 block truncate">{row.fromName || row.fromAddress}</span>
              <span className="hint mt-1.5 flex items-center justify-between gap-2">
                <time className="text-[11px] tabular-nums" suppressHydrationWarning>
                  {formatDateTime(row.receivedAt)}
                </time>
                <strong className="truncate text-ink">
                  {row.extractedData?.receiptSummary?.amount}
                </strong>
              </span>
            </button>
          ))}
          {!rows.length && (
            <Empty title="没有匹配的邮件" icon={<Search />}>
              <button className="link" onClick={() => setQ("")}>
                清除搜索
              </button>
            </Empty>
          )}
        </div>
      </section>
      {mail && (current || wide) && (
        <div className={cn("min-w-0", !current && "hidden lg:block")}>
          <button className="btn btn-sm mb-3 lg:hidden" onClick={() => setSelected("")}>
            <ArrowLeft />
            返回列表
          </button>
          <ReceiptMail key={mail.id} mail={mail} rule={rule} api={api} initialBody={initialBody} />
        </div>
      )}
    </div>
  );
}

export function PublicShareClient({
  token,
  initialData,
  initialFailure,
  initialBody,
}: {
  token: string;
  initialData?: Feed;
  initialFailure?: Failure;
  initialBody?: InitialPublicBody;
}) {
  const {
    api,
    data,
    unlock,
    failure,
    notice,
    refresh,
    refreshing,
    cooldown,
    load,
    connected,
    offline,
    checked,
    waiting,
  } = useShare(token, { data: initialData, failure: initialFailure });
  const { rule, emails } = data || {};
  useEffect(() => {
    document.title = rule ? rule.name + " · MailHub" : "邮件分享 · MailHub";
  }, [rule?.name]);
  if (!data || !rule || !emails) {
    const invalid = failure && [403, 404, 410].includes(failure.status);
    return (
      <main className="auth-screen flex-col gap-6 text-ink">
        <Brand />
        {failure?.status === 401 ? (
          <Unlock unlock={unlock} />
        ) : !failure ? (
          <Spinner className="size-6 text-accent" />
        ) : (
          <div className="panel w-full max-w-[420px]">
            <Empty title={invalid ? "分享链接已失效" : "暂时无法打开分享"} icon={<FileQuestion />}>
              <p className="hint">{invalid ? "请向分享人获取有效链接。" : failure.message}</p>
              <button className="btn" onClick={() => void load()}>
                <RefreshCw />
                重新加载
              </button>
            </Empty>
          </div>
        )}
      </main>
    );
  }
  const otp = rule.mode === "OTP";
  return (
    <main className="min-h-dvh bg-[#f6f8fc] text-ink">
      <div
        className={cn(
          "mx-auto w-full px-4 pb-16 pt-5 sm:px-7 sm:pt-7",
          otp ? "max-w-[710px]" : rule.single ? "max-w-[920px]" : "max-w-[1230px]",
        )}
      >
        <header className="flex items-center justify-between gap-2">
          <Brand className="text-lg [&>.brand-symbol]:size-8" />
          {rule.single ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-quiet">
              <ShieldCheck className="size-4" />
              单封分享
            </span>
          ) : (
            <span className="inline-flex items-center gap-2 text-xs text-quiet">
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  connected ? "bg-emerald-600" : "bg-amber-600",
                )}
              />
              {offline ? "连接中断，正在恢复" : connected ? "实时更新" : "连接中"}
            </span>
          )}
        </header>
        <div
          className="mb-5 mt-8 flex items-start justify-between gap-3 sm:mt-10"
          data-sensitive=""
        >
          <div className="min-w-0">
            <h1 className="break-anywhere text-[22px] font-semibold leading-snug tracking-tight sm:text-[26px]">
              {rule.name}
            </h1>
            {rule.description && (
              <p className="mt-2 whitespace-pre-wrap break-anywhere text-sm leading-6 text-quiet">
                {rule.description}
              </p>
            )}
            {(rule.expiresAt || !rule.single) && (
              <div className="hint mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                {!rule.single && (
                  <span>
                    {windowLabel(rule.timeWindowMinutes)} · {emails.length} 封
                    {checked && (
                      <span suppressHydrationWarning>
                        {" "}
                        · 列表更新于 {new Date(checked).toLocaleTimeString("zh-CN")}
                      </span>
                    )}
                  </span>
                )}
                {rule.expiresAt && (
                  <span className="inline-flex items-center gap-1.5">
                    <Clock3 className="size-3.5" />
                    <span suppressHydrationWarning>{formatDateTime(rule.expiresAt)}</span> 到期
                  </span>
                )}
              </div>
            )}
          </div>
          {!rule.single && (
            <Refresh refreshing={refreshing || waiting} cooldown={cooldown} refresh={refresh} />
          )}
        </div>
        <Feedback error={failure?.message} retry={() => void load(true)} className="mb-4" />
        {notice && (
          <div className="mb-4 rounded-xl bg-blue-50 p-3 text-[13px] text-blue-900" role="status">
            {notice}
          </div>
        )}
        {!emails.length ? (
          <div className="panel">
            <Empty
              title={rule.single ? "这封邮件已不可用" : otp ? "暂未收到验证码" : "暂无新邮件"}
              icon={
                rule.single ? undefined : (
                  <span className="relative flex size-6 items-center justify-center">
                    <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400/50" />
                    <span className="relative inline-flex size-3 rounded-full bg-emerald-500" />
                  </span>
                )
              }
            >
              {!rule.single && (
                <p className="hint max-w-sm leading-6">
                  {offline ? "网络恢复后会重新检查。" : "收到后会自动显示。"}
                </p>
              )}
            </Empty>
          </div>
        ) : otp ? (
          <section key={rule.version}>
            <OtpMail key={emails[0].id} mail={emails[0]} rule={rule} api={api} latest />
            {emails.length > 1 && (
              <details className="mt-4">
                <summary className="flex list-none items-center justify-center gap-1.5 py-3 text-[13px] font-medium text-quiet hover:text-accent">
                  较早的邮件 ({emails.length - 1})<ChevronDown className="size-4" />
                </summary>
                <div className="mt-2 space-y-3">
                  {emails.slice(1).map((m) => (
                    <OtpMail key={m.id} mail={m} rule={rule} api={api} />
                  ))}
                </div>
              </details>
            )}
          </section>
        ) : (
          <ReceiptList
            key={rule.version}
            api={api}
            rule={rule}
            emails={emails}
            initialBody={initialBody}
          />
        )}
      </div>
    </main>
  );
}
