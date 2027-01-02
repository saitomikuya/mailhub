"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  Cloud,
  Globe2,
  LockKeyhole,
  RefreshCw,
  Save,
} from "lucide-react";
import { SETUP_GUIDE_SECTIONS } from "@/lib/docs";
import type { getSettingsOverview, SettingKey } from "@/lib/settings";
import { analyzeBaseUrl } from "@/lib/settings-validation";
import { cn } from "@/lib/utils";
import { messageOf, sendJson, useResource } from "@/lib/client";
import { PasswordForm } from "@/components/settings/password";
import { CopyAddress, WebhookTest } from "@/components/settings/connection";
import { ProviderIcon } from "@/components/brand";
import { CopyButton } from "@/components/copy-button";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useToast } from "@/components/toast";
import { Feedback, Field, Modal, SecretField, Spinner } from "@/components/ui";

type Overview = Awaited<ReturnType<typeof getSettingsOverview>>;
type Patch = Partial<Record<SettingKey, string>>;
type Payload = Patch & { generateWebhookSecret?: boolean; clearKeys?: SettingKey[] };
type Confirmation = { title: string; text: string; action: string; payload: Payload };
const labels = {
  appBaseUrl: "站点地址",
  googleClientId: "Google Client ID",
  googleClientSecret: "Google Client Secret",
  microsoftClientId: "Microsoft Client ID",
  microsoftClientSecret: "Microsoft Client Secret",
  microsoftTenantId: "Tenant ID",
  inboundWebhookSecret: "Webhook 密钥",
};
const names = {
  site: "站点地址",
  gmail: "Gmail",
  outlook: "Outlook",
  webhook: "Cloudflare Webhook",
  security: "登录密码",
};
type Section = keyof typeof names;
const fields: Record<Section, SettingKey[]> = {
  site: ["appBaseUrl"],
  gmail: ["googleClientId", "googleClientSecret"],
  outlook: ["microsoftClientId", "microsoftClientSecret", "microsoftTenantId"],
  webhook: ["inboundWebhookSecret"],
  security: [],
};
const sources = { db: "已保存", env: "来自环境变量", none: "未设置" };

function GuideCallout({
  href,
  text,
  compact = false,
}: {
  href: string;
  text: string;
  compact?: boolean;
}) {
  if (compact) {
    return (
      <div className="flex justify-end pt-1">
        <a
          className="link text-xs text-quiet hover:text-accent"
          href={href}
          target="_blank"
          rel="noreferrer"
        >
          <BookOpen className="size-3.5" />
          配置说明
          <ArrowUpRight className="size-3" />
        </a>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-100 bg-[#f5f8ff] px-3.5 py-2.5 text-[13px] text-slate-700">
      <span className="flex min-w-0 items-center gap-2">
        <BookOpen className="size-4 shrink-0 text-accent" />
        <span className="break-anywhere">{text}</span>
      </span>
      <a className="link shrink-0" href={href} target="_blank" rel="noreferrer">
        查看配置手册
        <ArrowUpRight className="size-3.5" />
      </a>
    </div>
  );
}

function SettingsGroup({
  name,
  expanded,
  toggle,
  state,
  dirty,
  icon,
  children,
}: {
  name: Section;
  expanded: boolean;
  toggle: () => void;
  state?: string;
  dirty: boolean;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="panel scroll-mt-5" id={name}>
      <h2>
        <button
          className="flex min-h-[72px] w-full items-center gap-3 rounded-[15px] px-4 py-3 text-left hover:bg-slate-50 sm:gap-4 sm:px-5"
          onClick={toggle}
          aria-expanded={expanded}
          aria-controls={"settings-" + name}
        >
          {icon}
          <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span className="break-anywhere text-[15px] font-semibold">{names[name]}</span>
            {dirty ? (
              <span className="tag tag-warn">未保存</span>
            ) : (
              state && (
                <span
                  className={cn(
                    "tag",
                    state === "已配置" && "tag-ok",
                    state === "请检查" && "tag-warn",
                  )}
                >
                  {state === "已配置" && <Check className="size-3.5" />}
                  {state}
                </span>
              )
            )}
          </span>
          <ChevronDown
            className={cn("size-4 text-quiet transition-transform", expanded && "rotate-180")}
          />
        </button>
      </h2>
      <div
        id={"settings-" + name}
        hidden={!expanded}
        className="space-y-4 border-t border-line p-4 sm:p-6"
      >
        {expanded && children}
      </div>
    </section>
  );
}

export default function SettingsPage() {
  const router = useRouter();
  const back = useSearchParams().get("returnTo");
  const destination = back && ["gmail", "outlook", "forward", "cf"].includes(back) ? back : "";
  const returnUrl = "/admin/accounts?add=" + destination;
  const overview = useResource<Overview>("/api/settings");
  const toast = useToast();
  const [open, setOpen] = useState<Section | null>("site");
  const [draft, setDraft] = useState<Patch>({});
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [generated, setGenerated] = useState("");
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const data = overview.data;
  const dirty = Object.keys(draft).length > 0;
  const select = useCallback((tab: Section | null) => {
    setOpen(tab);
    if (tab)
      requestAnimationFrame(() => {
        const section = document.getElementById(tab);
        if (section) {
          const r = section.getBoundingClientRect();
          if (r.top < 64 || r.bottom > window.innerHeight - 30)
            section.scrollIntoView({ block: "start" });
        }
      });
  }, []);
  useEffect(() => {
    const fromHash = () => {
      const id = location.hash.slice(1).replace(/^section-/, "");
      if (Object.hasOwn(names, id)) select(id as Section);
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, [select, overview.loading]);
  useEffect(() => {
    if (!dirty) return;
    function before(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = true;
    }
    function follow(e: MouseEvent) {
      const a = (e.target as Element).closest("a");
      if (
        !a ||
        a.target === "_blank" ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        a.pathname === location.pathname
      )
        return;
      if (!window.confirm("有未保存的设置，确定离开？")) {
        e.preventDefault();
        e.stopPropagation();
      }
    }
    window.addEventListener("beforeunload", before);
    document.addEventListener("click", follow, true);
    return () => {
      window.removeEventListener("beforeunload", before);
      document.removeEventListener("click", follow, true);
    };
  }, [dirty]);

  function original(k: SettingKey) {
    const field = data?.[k];
    return field && "value" in field ? field.value : "";
  }
  function change(k: SettingKey, value: string) {
    setError("");
    setDraft((old) => {
      const next = { ...old };
      if (value === original(k)) delete next[k];
      else next[k] = value;
      return next;
    });
  }
  async function save(payload: Payload) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await sendJson<Overview & { generatedWebhookSecret?: string }>(
        "/api/settings",
        payload,
        "PUT",
      );
      const { generatedWebhookSecret, ...updated } = result;
      overview.update(() => updated);
      setDraft((old) => {
        const next = { ...old };
        for (const key of Object.keys(labels) as SettingKey[]) {
          if (
            key in payload ||
            payload.clearKeys?.includes(key) ||
            (key === "inboundWebhookSecret" && payload.generateWebhookSecret)
          )
            delete next[key];
        }
        return next;
      });
      if (generatedWebhookSecret) setGenerated(generatedWebhookSecret);
      else {
        toast.success("设置已生效");
        const complete =
          destination === "gmail"
            ? updated.status.gmailOAuthReady
            : destination === "outlook"
              ? updated.status.outlookOAuthReady
              : updated.status.webhookReady;
        if (
          destination &&
          complete &&
          analyzeBaseUrl(updated.callbacks.baseUrl).valid &&
          Object.keys(draft).every((key) => key in payload)
        )
          router.push(returnUrl);
      }
      setVersion((n) => n + 1);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }
  function saveDraft() {
    const patch: Patch = {};
    for (const key of Object.keys(draft) as SettingKey[]) {
      const raw = draft[key]?.trim() || "";
      if (!raw) {
        setError(labels[key] + " 不能为空。如需移除，请点击「清除」。");
        return;
      }
      if (key === "appBaseUrl") {
        const check = analyzeBaseUrl(raw);
        if (!check.valid) {
          select("site");
          setError(check.error || "请检查站点地址");
          return;
        }
        patch[key] = check.normalized;
      } else patch[key] = raw;
    }
    const replacesWebhook = !!patch.inboundWebhookSecret && data?.status.webhookReady;
    if (
      replacesWebhook ||
      patch.appBaseUrl ||
      patch.googleClientSecret ||
      patch.microsoftClientSecret
    ) {
      const messages = [
        patch.appBaseUrl && "站点地址将影响授权回调、分享链接与 Webhook，请核对域名。",
        (patch.googleClientSecret || patch.microsoftClientSecret) &&
          "新应用凭据将用于邮箱授权和同步。",
        replacesWebhook && "请同时更新 Cloudflare Worker 密钥，否则新邮件将无法送达。",
      ].filter(Boolean);
      setConfirm({
        title: "保存这些修改？",
        text: messages.join("\n"),
        action: "确认保存",
        payload: patch,
      });
    } else void save(patch);
  }

  if (!data)
    return (
      <div className="page-view custom-scrollbar">
        <div className="page-inner max-w-[910px]">
          <header className="page-heading">
            <h1>系统设置</h1>
          </header>
          {overview.loading ? (
            <div className="space-y-3" aria-hidden="true">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="panel flex h-[72px] items-center gap-4 px-5">
                  <span className="skeleton size-9 shrink-0 rounded-[10px]" />
                  <span className="skeleton h-4 w-40" />
                </div>
              ))}
            </div>
          ) : (
            <Feedback error={overview.error} retry={overview.reload} />
          )}
        </div>
      </div>
    );
  const base = analyzeBaseUrl(data.callbacks.baseUrl);
  const mismatch = !!base.origin && base.origin !== window.location.origin;
  const validation = analyzeBaseUrl(draft.appBaseUrl ?? data.appBaseUrl.value);
  const state: Record<Section, string> = {
    site:
      !base.valid || mismatch || base.warnings.length
        ? "请检查"
        : data.appBaseUrl.value
          ? "已配置"
          : "自动识别",
    gmail: data.status.gmailOAuthReady ? "已配置" : "未配置",
    outlook: data.status.outlookOAuthReady ? "已配置" : "未配置",
    webhook: data.status.webhookReady ? "已配置" : "未配置",
    security: "",
  };
  function group(name: Section, content: ReactNode) {
    const Icon = name === "site" ? Globe2 : name === "security" ? LockKeyhole : Cloud;
    return (
      <SettingsGroup
        key={name}
        name={name}
        expanded={open === name}
        dirty={fields[name].some((k) => k in draft)}
        icon={
          name === "gmail" || name === "outlook" ? (
            <ProviderIcon provider={name} className="size-9" />
          ) : (
            <span
              className={cn(
                "grid size-9 shrink-0 place-items-center rounded-[10px]",
                name === "webhook"
                  ? "bg-orange-50 text-orange-700"
                  : name === "site"
                    ? "bg-[#ecf2ff] text-accent"
                    : "bg-slate-100 text-quiet",
              )}
            >
              <Icon className="size-[19px]" />
            </span>
          )
        }
        state={state[name]}
        toggle={() => {
          const next = open === name ? null : name;
          window.history.replaceState({}, "", location.pathname + (next ? "#" + next : ""));
          select(next);
        }}
      >
        {content}
      </SettingsGroup>
    );
  }
  function input(k: SettingKey, title: string, placeholder?: string) {
    const field = data![k];
    const value = draft[k] ?? original(k);
    const limit =
      k === "microsoftTenantId"
        ? 120
        : k === "appBaseUrl"
          ? 512
          : k === "inboundWebhookSecret"
            ? 300
            : 500;
    return (
      <div className="min-w-0 space-y-1.5" data-sensitive={k === "appBaseUrl" ? undefined : ""}>
        {"value" in field ? (
          <Field label={title}>
            <input
              className="control"
              type={k === "appBaseUrl" ? "url" : "text"}
              spellCheck={false}
              autoComplete="off"
              placeholder={placeholder}
              maxLength={Math.min(k.endsWith("Id") ? 300 : 512, limit)}
              disabled={busy}
              value={value}
              onChange={(e) => change(k, e.target.value)}
            />
          </Field>
        ) : (
          <fieldset disabled={busy}>
            <SecretField
              label={title}
              value={value}
              maxLength={limit}
              setValue={(v) => change(k, v)}
              autoComplete="new-password"
              placeholder={field.configured ? "已配置 · 留空保持不变" : placeholder || "请输入密钥"}
            />
          </fieldset>
        )}
        <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs text-quiet">
          <span>
            {k === "microsoftTenantId" && field.source === "none"
              ? "默认 common"
              : sources[field.source]}
            {"masked" in field && field.masked ? " · " + field.masked : ""}
          </span>
          {field.source === "db" && (
            <button
              disabled={busy}
              className="rounded-md border border-transparent px-1.5 py-0.5 text-xs font-medium text-quiet hover:border-red-200 hover:bg-red-50 hover:text-red-700"
              onClick={() =>
                setConfirm({
                  title: "清除已保存的值？",
                  text:
                    "将删除已保存的 " +
                    labels[k] +
                    "。若服务器环境变量中有配置将改用它，否则相关功能会停用。",
                  action: "清除",
                  payload: { clearKeys: [k] },
                })
              }
            >
              清除<span className="sr-only">{labels[k]}</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="page-view custom-scrollbar">
      <div className="page-inner max-w-[910px]">
        <header className="page-heading flex flex-wrap items-center justify-between gap-3">
          <h1>系统设置</h1>
          <a
            className="link shrink-0"
            href={SETUP_GUIDE_SECTIONS.overview}
            target="_blank"
            rel="noreferrer"
          >
            <BookOpen className="size-4" />
            外部服务配置手册
            <ArrowUpRight className="size-3.5" />
          </a>
        </header>
        <div className="space-y-3">
          {destination && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-blue-50 p-3 text-[13px] text-blue-900">
              <span>{generated ? "请先复制新密钥，再继续接入。" : "完成配置后继续添加邮箱。"}</span>
              <Link href={returnUrl} className="link">
                返回接入流程
              </Link>
            </div>
          )}
          {mismatch && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl bg-amber-50 p-4 text-[13px] leading-5 text-amber-900">
              <AlertTriangle className="size-4" />
              <span className="flex-1 break-anywhere">
                当前访问地址与已保存的站点地址不同，授权后可能无法返回。
              </span>
              <a className="link" href={base.origin + "/admin/settings"}>
                打开正式地址
                <ArrowUpRight className="size-3.5" />
              </a>
            </div>
          )}
          {group(
            "site",
            <>
              {input("appBaseUrl", "公开访问地址", window.location.origin)}
              {original("appBaseUrl") !== window.location.origin && (
                <button
                  className="link"
                  disabled={busy}
                  onClick={() => change("appBaseUrl", window.location.origin)}
                >
                  使用当前地址
                </button>
              )}
              <Feedback error={validation.error} />
              {validation.warnings.map((w) => (
                <p key={w} className="hint text-amber-800">
                  {w}
                </p>
              ))}
              <details className="fold">
                <summary>隐私政策与服务条款</summary>
                <div>
                  <CopyAddress label="隐私政策" value={data.callbacks.privacyPolicyUrl} open />
                  <CopyAddress label="服务条款" value={data.callbacks.termsOfServiceUrl} open />
                </div>
              </details>
              <GuideCallout
                href={SETUP_GUIDE_SECTIONS.site}
                compact={state.site === "已配置"}
                text="不知道如何配置 HTTPS 域名反向代理（Caddy / Nginx）？"
              />
            </>,
          )}
          {(["gmail", "outlook"] as const).map((kind) =>
            group(
              kind,
              <>
                <CopyAddress
                  label="回调地址"
                  value={
                    kind === "gmail"
                      ? data.callbacks.gmailCallbackUrl
                      : data.callbacks.outlookCallbackUrl
                  }
                />
                <div className="grid gap-4 sm:grid-cols-2">
                  {input(
                    kind === "gmail" ? "googleClientId" : "microsoftClientId",
                    "Client ID",
                    "应用 ID",
                  )}
                  {input(
                    kind === "gmail" ? "googleClientSecret" : "microsoftClientSecret",
                    "Client Secret",
                    "应用密钥",
                  )}
                </div>
                {kind === "outlook" && (
                  <details
                    className="fold"
                    open={draft.microsoftTenantId !== undefined || undefined}
                  >
                    <summary>租户设置</summary>
                    <div>{input("microsoftTenantId", "Tenant ID", "common")}</div>
                  </details>
                )}
                {state[kind] === "已配置" && !mismatch && (
                  <Link href={"/admin/accounts?add=" + kind} className="link">
                    接入 {names[kind]} 邮箱
                    <ArrowUpRight className="size-3.5" />
                  </Link>
                )}
                <GuideCallout
                  href={SETUP_GUIDE_SECTIONS[kind]}
                  compact={state[kind] === "已配置"}
                  text={
                    kind === "gmail"
                      ? "不会创建 Google Cloud OAuth 应用，或遇到 7 天授权过期？"
                      : "查看 Microsoft 应用注册、目录与密钥轮换步骤"
                  }
                />
              </>,
            ),
          )}
          {group(
            "webhook",
            <>
              <CopyAddress label="Webhook 地址" value={data.callbacks.cloudflareWebhookUrl} />
              <div className="space-y-3">
                {input("inboundWebhookSecret", "Webhook 密钥", "至少 16 位，或自动生成")}
                <button
                  className="btn btn-sm"
                  disabled={busy || !!draft.inboundWebhookSecret}
                  onClick={() => {
                    const payload = { generateWebhookSecret: true };
                    if (data.status.webhookReady)
                      setConfirm({
                        title: "重新生成 Webhook 密钥？",
                        text: "旧密钥将立即失效。生成后请同步更新 Cloudflare Worker 的 INBOUND_WEBHOOK_SECRET。",
                        action: "确认生成",
                        payload,
                      });
                    else void save(payload);
                  }}
                >
                  <RefreshCw />
                  {data.status.webhookReady ? "重新生成密钥" : "生成密钥"}
                </button>
              </div>
              <WebhookTest
                key={version}
                ready={data.status.webhookReady}
                url={data.callbacks.cloudflareWebhookUrl}
                dirty={!!draft.inboundWebhookSecret || draft.appBaseUrl !== undefined}
              />
              <GuideCallout
                href={SETUP_GUIDE_SECTIONS.webhook}
                compact={state.webhook === "已配置"}
                text="不会部署 Cloudflare Email Worker 或绑定收信路由规则？"
              />
            </>,
          )}
          {group("security", <PasswordForm />)}
        </div>
        {(dirty || error) && (
          <div className="panel sticky bottom-3 z-10 mt-5 space-y-2 p-3 shadow-lg sm:px-5">
            <Feedback error={error} />
            {dirty && (
              <div className="flex items-center justify-end gap-2">
                <span className="hint mr-auto hidden sm:block">
                  {Object.keys(draft).length} 项修改待保存
                </span>
                <button
                  className="btn btn-plain"
                  disabled={busy}
                  onClick={() => {
                    setDraft({});
                    setError("");
                  }}
                >
                  放弃修改
                </button>
                <button className="btn btn-primary" disabled={busy} onClick={saveDraft}>
                  {busy ? <Spinner /> : <Save />}保存修改
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      {confirm && (
        <ConfirmDialog
          open
          variant="warning"
          title={confirm.title}
          description={confirm.text}
          confirmText={confirm.action}
          onCancel={() => setConfirm(null)}
          loading={busy}
          onConfirm={() => save(confirm.payload)}
        />
      )}
      {generated && (
        <Modal
          title="已生成 Webhook 密钥"
          onClose={() => setGenerated("")}
          dismiss={false}
          footer={
            <button className="btn" onClick={() => setGenerated("")}>
              关闭
            </button>
          }
        >
          <p className="text-sm leading-6">
            密钥仅显示一次。请复制到 Cloudflare Worker 的 INBOUND_WEBHOOK_SECRET。
          </p>
          <code
            data-sensitive=""
            className="my-4 block break-all rounded-xl bg-slate-50 p-4 text-sm"
          >
            {generated}
          </code>
          <CopyButton label="复制密钥" value={generated} variant="primary" size="md" />
        </Modal>
      )}
    </div>
  );
}
