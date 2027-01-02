"use client";

import Link from "next/link";
import { useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useDiscardGuard } from "../confirm-dialog";
import { BookOpen, ChevronRight, Cloud, ExternalLink, FileUp } from "lucide-react";
import { cn } from "@/lib/utils";
import { messageOf, sendJson } from "@/lib/client";
import { SETUP_GUIDE_SECTIONS } from "@/lib/docs";
import { analyzeBaseUrl } from "@/lib/settings-validation";
import { IMAP_PRESETS, inferProvider, type PresetKey } from "@/lib/import";
import {
  cloudflareDomainEmail,
  isSyncableProvider,
  isValidDomainName,
  normalizeCloudflareDomain,
} from "@/lib/mail/providers";
import { CopyButton } from "../copy-button";
import { ProviderIcon } from "../brand";
import type { Mailbox, Mailboxes } from "../inbox/model";
import { Field, Feedback, Modal, SecretField, Spinner } from "../ui";
import { useToast } from "../toast";

import { providers, type ConnectKind } from "./providers";
export type { ConnectKind } from "./providers";
export function ConnectMailbox({
  kind,
  setKind,
  data,
  close,
  done,
  reauth,
}: {
  kind: ConnectKind;
  setKind: (tab: ConnectKind) => void;
  data: Mailboxes;
  close: () => void;
  done: () => void;
  reauth?: Mailbox;
}) {
  const [busy, setBusy] = useState(false);
  const adding = kind === "forward" || kind === "imap" || kind === "cf";
  const [dirty, setDirty] = useState(false);
  const next = useRef<() => void>(close);
  const router = useRouter();
  const guard = useDiscardGuard(dirty, () => {
    setDirty(false);
    next.current();
  });
  const leave = (fn: () => void) => {
    next.current = fn;
    guard.requestClose();
  };
  const back = () => leave(() => setKind("choose"));
  const title = reauth
    ? "重新授权"
    : kind === "choose"
      ? "添加邮箱"
      : providers.find(([k]) => k === kind)![1];
  return (
    <>
      <Modal
        title={title}
        busy={busy}
        onClose={() => leave(close)}
        dismiss={!adding}
        footer={
          kind === "choose" ? null : (
            <>
              <button
                type="button"
                className="btn btn-plain mr-auto"
                disabled={busy}
                onClick={reauth ? close : back}
              >
                {reauth ? "取消" : "更换方式"}
              </button>
              {adding ? (
                <button
                  form={kind === "cf" ? "new-cf-domain" : "new-mailbox"}
                  className="btn btn-primary"
                  disabled={busy}
                >
                  {busy && <Spinner />}
                  {busy
                    ? "正在添加"
                    : kind === "cf"
                      ? "添加域名"
                      : kind === "forward"
                        ? "添加转发地址"
                        : "添加邮箱"}
                </button>
              ) : kind === "gmail" || kind === "outlook" ? (
                <ConnectOAuth kind={kind} data={data} reauth={reauth} />
              ) : (
                <button className="btn btn-primary" onClick={close}>
                  完成
                </button>
              )}
            </>
          )
        }
        bodyClass={kind === "choose" ? "p-3 sm:p-3" : undefined}
      >
        {kind === "choose" && (
          <div className="space-y-3 p-1">
            {[
              { label: "直连自动同步", keys: ["gmail", "outlook", "imap"] as const },
              { label: "域名与转发收信", keys: ["cf", "forward"] as const },
            ].map((section) => (
              <div key={section.label}>
                <div className="px-3 pb-1 pt-1 text-[11px] font-medium text-quiet">
                  {section.label}
                </div>
                {providers
                  .filter(([key]) => (section.keys as readonly string[]).includes(key))
                  .map(([key, name, desc]) => {
                    const needsSetup =
                      (key === "gmail" && !data.oauthConfigured.gmail) ||
                      (key === "outlook" && !data.oauthConfigured.outlook) ||
                      ((key === "cf" || key === "forward") && !data.webhookConfigured);
                    return (
                      <button
                        type="button"
                        key={key}
                        className="flex w-full items-center gap-3.5 rounded-xl px-3 py-2.5 text-left hover:bg-slate-50 sm:py-3"
                        onClick={() => setKind(key)}
                      >
                        {key === "cf" ? (
                          <span
                            className={cn(
                              "grid size-10 shrink-0 place-items-center rounded-xl",
                              key === "cf"
                                ? "bg-orange-50 text-orange-600"
                                : "bg-slate-100 text-slate-600",
                            )}
                          >
                            {key === "cf" ? (
                              <Cloud className="size-5" />
                            ) : (
                              <FileUp className="size-5" />
                            )}
                          </span>
                        ) : (
                          <ProviderIcon provider={key} className="size-10 rounded-xl" />
                        )}
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="flex items-center gap-2">
                            <strong className="text-sm font-semibold">{name}</strong>
                            {needsSetup && (
                              <span className="tag tag-warn px-1.5 py-0 text-[10px]">需先配置</span>
                            )}
                          </span>
                          <span className="text-xs text-quiet">{desc}</span>
                        </span>
                        <ChevronRight className="size-4 text-slate-400" />
                      </button>
                    );
                  })}
              </div>
            ))}
            <details className="fold">
              <summary>批量导入</summary>
              <button type="button" className="btn w-full" onClick={() => setKind("import")}>
                <FileUp />从 CSV 或 JSON 导入
              </button>
            </details>
          </div>
        )}
        {(kind === "gmail" || kind === "outlook") && (
          <ConnectOAuth kind={kind} data={data} reauth={reauth} body />
        )}
        <div
          onClickCapture={(event) => {
            const link = (event.target as HTMLElement).closest("a");
            if (
              !dirty ||
              !link ||
              link.target === "_blank" ||
              link.origin !== location.origin ||
              link.pathname !== "/admin/settings"
            )
              return;
            event.preventDefault();
            event.stopPropagation();
            leave(() => router.push(link.pathname + link.search + link.hash));
          }}
        >
          {kind === "cf" && (
            <CloudflareDomainForm
              setDirty={setDirty}
              data={data}
              busy={busy}
              setBusy={setBusy}
              done={done}
            />
          )}
          {(kind === "forward" || kind === "imap") && (
            <AddressForm
              key={kind}
              setDirty={setDirty}
              kind={kind}
              busy={busy}
              setBusy={setBusy}
              data={data}
              done={done}
            />
          )}
        </div>
      </Modal>
      {guard.dialog}
    </>
  );
}

function ConnectOAuth({
  kind,
  data,
  body,
  reauth,
}: {
  kind: "gmail" | "outlook";
  data: Mailboxes;
  body?: boolean;
  reauth?: Mailbox;
}) {
  const name = kind === "gmail" ? "Google" : "Microsoft";
  const configured = data.oauthConfigured[kind];
  const base = analyzeBaseUrl(data.appBaseUrl);
  const mismatch = !!base.origin && base.origin !== window.location.origin;
  const ready = base.valid && configured && !mismatch;
  const authorize =
    "/api/oauth/" +
    kind +
    "/start" +
    (reauth ? "?loginHint=" + encodeURIComponent(reauth.email) : "");
  if (!body) {
    if (ready)
      return (
        <a href={authorize} className="btn btn-primary">
          前往 {name}
          <ExternalLink />
        </a>
      );
    if (mismatch)
      return (
        <a href={base.origin + "/admin/accounts?add=" + kind} className="btn btn-primary">
          切换到正式地址
        </a>
      );
    return (
      <Link
        href={"/admin/settings?returnTo=" + kind + "#" + (base.valid ? kind : "site")}
        className="btn btn-primary"
      >
        前往设置
      </Link>
    );
  }
  return (
    <div className="flex flex-col items-center gap-3 text-center">
      <ProviderIcon provider={kind} className="size-14 rounded-2xl" />
      <h3 className="break-anywhere text-base font-semibold" data-sensitive="">
        {reauth?.email || "使用 " + name + " 账号授权"}
      </h3>
      <p className="max-w-sm break-anywhere text-sm leading-6 text-quiet">
        {mismatch
          ? "当前域名与回调地址不同，请在 " + base.origin + " 上完成授权。"
          : !base.valid
            ? "请先检查站点地址。"
            : !configured
              ? "首次接入需在系统设置中填写 " + name + " 应用凭据。"
              : reauth
                ? "请选择上方账号，授权后保留原有邮件和分组。"
                : "选择要接入的邮箱并同意授权，返回后会自动开始同步。"}
      </p>
      {(mismatch || !base.valid) && (
        <Link href={"/admin/settings?returnTo=" + kind + "#site"} className="link">
          检查站点设置
        </Link>
      )}
      {!configured && (
        <a href={SETUP_GUIDE_SECTIONS[kind]} target="_blank" rel="noreferrer" className="link">
          <BookOpen className="size-4" />
          不知道如何获取凭据？查看配置手册
          <ExternalLink className="size-3.5" />
        </a>
      )}
    </div>
  );
}

export function ParentSelect({
  accounts,
  value,
  setValue,
}: {
  accounts: Mailbox[];
  value: string;
  setValue: (v: string) => void;
}) {
  const choices = accounts.filter((a) => isSyncableProvider(a.provider) && a.isCatchAll);
  return (
    <Field
      label="总收集邮箱"
      hint={
        choices.length
          ? "从关联邮箱收取转发邮件，或仅通过 Webhook 接收。"
          : "如需分拣转发邮件，请先在直连邮箱的编辑页开启总收集。"
      }
    >
      <select className="control" value={value} onChange={(e) => setValue(e.target.value)}>
        <option value="">不关联 · Webhook 直收</option>
        {choices.map((a) => (
          <option key={a.id} value={a.id}>
            {a.email}
            {a.status === "paused" ? "（已暂停）" : ""}
          </option>
        ))}
        {value && !choices.some((a) => a.id === value) && (
          <option disabled value={value}>
            关联已失效，请重新选择
          </option>
        )}
      </select>
    </Field>
  );
}

export function NameGroup({
  name,
  setName,
  group,
  setGroup,
  accounts,
  namePlaceholder = "默认使用邮箱前缀",
}: {
  name: string;
  setName: (s: string) => void;
  group: string;
  setGroup: (s: string) => void;
  accounts: Mailbox[];
  namePlaceholder?: string;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="显示名称">
        <input
          className="control"
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={namePlaceholder}
        />
      </Field>
      <Field label="分组">
        <input
          className="control"
          list="existing-groups"
          maxLength={60}
          value={group}
          onChange={(e) => setGroup(e.target.value)}
          placeholder="选择或新建分组"
        />
        <datalist id="existing-groups">
          {Array.from(new Set(accounts.map((a) => a.groupName).filter(Boolean))).map((g) => (
            <option key={g} value={g} />
          ))}
        </datalist>
      </Field>
    </div>
  );
}

function AddressForm({
  setDirty,
  kind,
  busy,
  setBusy,
  data,
  done,
}: {
  kind: "forward" | "imap";
  setDirty: (v: boolean) => void;
  busy: boolean;
  setBusy: (v: boolean) => void;
  data: Mailboxes;
  done: () => void;
}) {
  const toast = useToast();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [group, setGroup] = useState("");
  const [parent, setParent] = useState("");
  const [explicitHost, setExplicitHost] = useState<string>();
  const [port, setPort] = useState("993");
  const [secure, setSecure] = useState(true);
  const [username, setUsername] = useState("");
  const [token, setToken] = useState(false);
  const [secret, setSecret] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [tenantId, setTenantId] = useState("");
  const [provider, setProvider] = useState("");
  const [testFirst, setTestFirst] = useState(true);
  const [catchAll, setCatchAll] = useState(false);
  const [error, setError] = useState("");
  const preset = inferProvider(email);
  const inferred = preset ? IMAP_PRESETS[preset].host : "";
  const host = explicitHost ?? inferred;
  const oauthProvider = provider || (preset === "gmail" ? "gmail" : "outlook");
  const forward = kind === "forward";
  const modified = !!(
    email ||
    name ||
    group ||
    parent ||
    explicitHost ||
    port !== "993" ||
    !secure ||
    username ||
    token ||
    secret ||
    clientId ||
    clientSecret ||
    tenantId ||
    provider ||
    !testFirst ||
    catchAll
  );
  useLayoutEffect(() => setDirty(modified), [setDirty, modified]);
  async function submit() {
    if (busy) return;
    setError("");
    setBusy(true);
    const base = { email: email.trim(), displayName: name.trim(), groupName: group.trim() };
    try {
      await sendJson(
        "/api/accounts",
        forward
          ? {
              ...base,
              provider: "forward_virtual",
              parentCatchAllId: parent || null,
            }
          : {
              ...base,
              provider: "imap",
              host: host.trim(),
              port: Number(port),
              secure,
              username: username.trim() || email.trim(),
              testFirst,
              isCatchAll: catchAll,
              ...(token
                ? {
                    authMode: "xoauth2",
                    oauthProvider,
                    clientId,
                    clientSecret,
                    tenantId,
                    refreshToken: secret,
                  }
                : { authMode: "password", password: secret }),
            },
      );
      toast.success(forward ? "已添加转发地址" : "邮箱已添加，正在同步");
      done();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      id="new-mailbox"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      autoComplete="off"
    >
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        <Field label={forward ? "转发地址" : "邮箱地址"}>
          <input
            className="control"
            type="email"
            autoComplete="off"
            required
            maxLength={254}
            value={email}
            placeholder="name@example.com"
            onChange={(e) => {
              setEmail(e.target.value);
              if (!explicitHost) setExplicitHost(undefined);
            }}
          />
        </Field>
        {forward ? (
          <>
            <ParentSelect accounts={data.accounts} value={parent} setValue={setParent} />
            {!parent && !data.webhookConfigured && (
              <Link className="link" href="/admin/settings?returnTo=forward#webhook">
                配置 Webhook
              </Link>
            )}
            <details className="fold">
              <summary>名称与分组（可选）</summary>
              <div>
                <NameGroup
                  name={name}
                  setName={setName}
                  group={group}
                  setGroup={setGroup}
                  accounts={data.accounts}
                />
              </div>
            </details>
          </>
        ) : (
          <>
            <Field
              label="IMAP 服务器"
              hint={
                inferred && explicitHost === undefined
                  ? "已识别 " + IMAP_PRESETS[preset!].label
                  : undefined
              }
            >
              <input
                className="control"
                list="imap-presets"
                value={host}
                onChange={(e) => setExplicitHost(e.target.value)}
                maxLength={253}
                required
                placeholder="imap.example.com"
              />
              <datalist id="imap-presets">
                {(Object.keys(IMAP_PRESETS) as PresetKey[]).map((k) => (
                  <option key={k} value={IMAP_PRESETS[k].host}>
                    {IMAP_PRESETS[k].label}
                  </option>
                ))}
              </datalist>
            </Field>
            <div className="segmented">
              <button
                type="button"
                aria-pressed={!token}
                onClick={() => {
                  if (token) {
                    setToken(false);
                    setSecret("");
                    setClientSecret("");
                  }
                }}
              >
                授权码或密码
              </button>
              <button
                type="button"
                aria-pressed={token}
                onClick={() => {
                  if (!token) {
                    setToken(true);
                    setSecret("");
                  }
                }}
              >
                XOAUTH2
              </button>
            </div>
            {token && (
              <Field label="授权服务">
                <select
                  value={oauthProvider}
                  className="control"
                  onChange={(e) => {
                    setProvider(e.target.value);
                    setSecret("");
                    setClientId("");
                    setClientSecret("");
                    setTenantId("");
                  }}
                >
                  <option value="outlook">Outlook</option>
                  <option value="gmail">Gmail</option>
                </select>
              </Field>
            )}
            <SecretField
              key={token ? "token" : "password"}
              label={token ? "Refresh Token" : "授权码或应用专用密码"}
              required
              maxLength={8192}
              value={secret}
              setValue={setSecret}
              autoComplete="new-password"
            />
            {preset === "outlook" && !token && (
              <p className="hint">Outlook 建议直接使用 Microsoft 授权，或切换到 XOAUTH2。</p>
            )}
            {token && (
              <details className="fold">
                <summary>自定义 OAuth 应用</summary>
                <div>
                  <p className="hint">留空使用系统设置中的凭据。</p>
                  <Field label="Client ID">
                    <input
                      value={clientId}
                      className="control"
                      onChange={(e) => setClientId(e.target.value)}
                    />
                  </Field>
                  <SecretField
                    label="Client Secret"
                    value={clientSecret}
                    setValue={setClientSecret}
                  />
                  {oauthProvider === "outlook" && (
                    <Field label="Tenant ID">
                      <input
                        value={tenantId}
                        className="control"
                        onChange={(e) => setTenantId(e.target.value)}
                      />
                    </Field>
                  )}
                </div>
              </details>
            )}
            <details className="fold">
              <summary>连接选项与分组</summary>
              <div>
                <Field label="登录用户名">
                  <input
                    value={username}
                    className="control"
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder={email || "默认使用邮箱地址"}
                  />
                </Field>
                <div className="flex items-end gap-4">
                  <Field label="端口" className="w-32">
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      required
                      className="control"
                      value={port}
                      onChange={(e) => setPort(e.target.value)}
                    />
                  </Field>
                  <label className="choice mb-2.5">
                    <input
                      type="checkbox"
                      checked={secure}
                      onChange={(e) => {
                        setSecure(e.target.checked);
                        if (["143", "993"].includes(port))
                          setPort(e.target.checked ? "993" : "143");
                      }}
                    />
                    直接使用 TLS
                  </label>
                </div>
                <NameGroup
                  name={name}
                  setName={setName}
                  group={group}
                  setGroup={setGroup}
                  accounts={data.accounts}
                />
                <label className="choice">
                  <input
                    type="checkbox"
                    checked={catchAll}
                    onChange={(e) => setCatchAll(e.target.checked)}
                  />
                  用作总收集邮箱
                </label>
                <label className="choice">
                  <input
                    type="checkbox"
                    checked={testFirst}
                    onChange={(e) => setTestFirst(e.target.checked)}
                  />
                  添加前测试连接
                </label>
              </div>
            </details>
          </>
        )}
        <Feedback error={error} />
      </fieldset>
    </form>
  );
}

const CF_WORKER_SNIPPET = `export default {
  async email(message, env) {
    const webhookUrl = env.MAILHUB_WEBHOOK_URL;
    const secret = env.INBOUND_WEBHOOK_SECRET;

    if (!webhookUrl || !secret) {
      message.setReject("MailHub webhook not configured");
      return;
    }

    const rawBytes = await new Response(message.raw).arrayBuffer();

    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "message/rfc822",
        "X-Webhook-Secret": secret,
        "X-Envelope-From": message.from || "",
        "X-Envelope-To": message.to || "",
      },
      body: rawBytes,
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      console.error(\`MailHub webhook failed (\${response.status}): \${errText}\`);
      throw new Error(\`MailHub webhook returned \${response.status}\`);
    }
  },
};`;

function CloudflareDomainForm({
  setDirty,
  data,
  busy,
  setBusy,
  done,
}: {
  setDirty: (v: boolean) => void;
  data: Mailboxes;
  busy: boolean;
  setBusy: (v: boolean) => void;
  done: () => void;
}) {
  const toast = useToast();
  const [domainInput, setDomainInput] = useState("");
  const [name, setName] = useState("");
  const [group, setGroup] = useState("Cloudflare 域名");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const modified = !!(domainInput || name || notes || group !== "Cloudflare 域名");
  useLayoutEffect(() => setDirty(modified), [setDirty, modified]);
  const normalized = normalizeCloudflareDomain(domainInput);
  const valid = !domainInput.trim() || isValidDomainName(normalized);

  async function submit() {
    if (busy) return;
    if (!isValidDomainName(normalized)) {
      setError("域名格式不正确，例如 moestar.org");
      return;
    }
    setError("");
    setBusy(true);
    try {
      await sendJson("/api/accounts", {
        provider: "cloudflare_domain",
        domain: normalized,
        displayName: name.trim(),
        groupName: group.trim() || "Cloudflare 域名",
        notes: notes.trim(),
      });
      toast.success("已添加 Cloudflare 域名 " + normalized);
      done();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      {!data.webhookConfigured && (
        <Link className="link" href="/admin/settings?returnTo=cf#webhook">
          先配置接收邮件的 Webhook
        </Link>
      )}
      <form
        id="new-cf-domain"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        autoComplete="off"
      >
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          <Field
            label="域名"
            hint={
              normalized && valid
                ? "将统一接收 " + cloudflareDomainEmail(normalized) + " 的所有邮件"
                : "例如 moestar.org（自动去除 *@、@ 或 https://）"
            }
          >
            <input
              className="control"
              type="text"
              autoComplete="off"
              required
              maxLength={253}
              value={domainInput}
              placeholder="moestar.org"
              onChange={(e) => {
                setDomainInput(e.target.value);
                setError("");
              }}
            />
          </Field>
          <details className="fold">
            <summary>名称、分组与备注（可选）</summary>
            <div>
              <NameGroup
                name={name}
                setName={setName}
                group={group}
                setGroup={setGroup}
                accounts={data.accounts}
                namePlaceholder="默认使用域名"
              />
              <Field label="备注">
                <textarea
                  rows={2}
                  className="control resize-y"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  maxLength={300}
                  placeholder="可选"
                />
              </Field>
            </div>
          </details>
          <Feedback error={error} />
        </fieldset>
      </form>
      <details className="fold">
        <summary>查看 Cloudflare Worker 配置说明与代码</summary>
        <div className="space-y-4 pt-1 text-sm leading-6 text-slate-700">
          <p>
            在 Cloudflare Email Routing 创建 Email Worker 并粘贴下方代码，再将目标域名收件规则（如
            Catch-All）指向该 Worker。
          </p>
          <div className="rounded-xl bg-slate-50 p-4 text-xs">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <code>MAILHUB_WEBHOOK_URL</code>
              <CopyButton value={data.cloudflareWebhookUrl} label="复制地址" size="xs" />
            </div>
            <code className="block break-anywhere leading-5 text-quiet">
              {data.cloudflareWebhookUrl}
            </code>
            <div className="mb-1 mt-5 flex flex-wrap items-center gap-2">
              <code>INBOUND_WEBHOOK_SECRET</code>
              {data.webhookConfigured ? (
                <span className="tag tag-ok">已配置</span>
              ) : (
                <span className="tag tag-warn">待配置</span>
              )}
            </div>
            <p className="hint">在 Worker 中添加同名机密，使用 MailHub 的 Webhook 密钥。</p>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
              <Link href="/admin/settings?returnTo=cf#webhook" className="link">
                密钥与连接测试
                <ChevronRight className="size-3.5" />
              </Link>
              <a
                href={SETUP_GUIDE_SECTIONS.webhook}
                target="_blank"
                rel="noreferrer"
                className="link"
              >
                <BookOpen className="size-4" />
                查看 Cloudflare 完整配置手册
                <ExternalLink className="size-3.5" />
              </a>
            </div>
          </div>
          <CopyButton
            label="复制 Worker 代码"
            size="md"
            variant="primary"
            value={CF_WORKER_SNIPPET}
          />
          <pre className="custom-scrollbar max-h-60 overflow-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100">
            {CF_WORKER_SNIPPET}
          </pre>
        </div>
      </details>
    </div>
  );
}
