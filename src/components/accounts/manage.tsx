"use client";

import { useDiscardGuard } from "../confirm-dialog";

import { useState } from "react";
import { AlertTriangle, KeyRound, Save } from "lucide-react";
import { messageOf, sendJson, useResource } from "@/lib/client";
import { PROVIDER_LABELS } from "@/lib/utils";
import {
  extractDomainFromWildcard,
  isCloudflareDomainProvider,
  isPassiveProvider,
} from "@/lib/mail/providers";
import { CopyButton } from "../copy-button";
import { Feedback, Field, Modal, SecretField, Spinner } from "../ui";
import { ProviderIcon } from "../brand";
import { useToast } from "../toast";
import type { Mailbox } from "../inbox/model";
import { NameGroup, ParentSelect } from "./connect";

interface Props {
  box: Mailbox;
  close: () => void;
  done: () => void;
}

export function AccountEdit({ box, accounts, close, done }: { accounts: Mailbox[] } & Props) {
  const toast = useToast();
  const [name, setName] = useState(box.displayName);
  const [group, setGroup] = useState(box.groupName);
  const [notes, setNotes] = useState(box.notes);
  const [interval, setIntervalValue] = useState(String(box.syncIntervalSec));
  const [catchAll, setCatchAll] = useState(box.isCatchAll);
  const [parent, setParent] = useState(box.parentCatchAllId || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const guard = useDiscardGuard(
    name !== box.displayName ||
      group !== box.groupName ||
      notes !== box.notes ||
      interval !== String(box.syncIntervalSec) ||
      parent !== (box.parentCatchAllId || "") ||
      catchAll !== box.isCatchAll,
    close,
  );
  const forward = box.provider === "forward_virtual";
  const cfDomain = isCloudflareDomainProvider(box.provider);
  const childCount = box.childCount ?? accounts.filter((a) => a.parentCatchAllId === box.id).length;
  async function submit() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await sendJson(
        "/api/accounts/" + box.id,
        {
          displayName:
            name.trim() ||
            (cfDomain ? extractDomainFromWildcard(box.email) : box.email.split("@")[0]),
          groupName: group.trim() || (cfDomain ? "Cloudflare 域名" : ""),
          notes: notes.trim(),
          ...(forward
            ? { parentCatchAllId: parent || null }
            : cfDomain
              ? {}
              : { syncIntervalSec: Number(interval), isCatchAll: catchAll }),
        },
        "PATCH",
      );
      toast.success(cfDomain ? "已保存域名设置" : "已保存邮箱设置");
      done();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Modal
        title={cfDomain ? "编辑域名" : "编辑邮箱"}
        onClose={guard.requestClose}
        busy={busy}
        dismiss={false}
        footer={
          <>
            <button className="btn" onClick={guard.requestClose} disabled={busy}>
              取消
            </button>
            <button className="btn btn-primary" form="edit-account" disabled={busy}>
              {busy ? <Spinner /> : <Save />}保存
            </button>
          </>
        }
      >
        <form
          id="edit-account"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          data-sensitive=""
        >
          <fieldset className="min-w-0 space-y-4" disabled={busy}>
            <div className="flex items-center gap-3">
              <ProviderIcon provider={box.provider} email={box.email} className="size-10" />
              <span className="min-w-0">
                <strong className="block break-anywhere text-sm font-semibold">{box.email}</strong>
                <span className="hint">{PROVIDER_LABELS[box.provider]}</span>
              </span>
            </div>
            <NameGroup
              name={name}
              setName={setName}
              group={group}
              setGroup={setGroup}
              accounts={accounts}
              namePlaceholder={cfDomain ? "默认使用域名" : "默认使用邮箱前缀"}
            />
            {forward ? (
              <ParentSelect accounts={accounts} value={parent} setValue={setParent} />
            ) : cfDomain ? null : (
              <>
                <Field label="自动同步间隔（秒）" hint="30 至 3600 秒">
                  <input
                    className="control"
                    required
                    type="number"
                    min={30}
                    max={3600}
                    value={interval}
                    onChange={(e) => setIntervalValue(e.target.value)}
                  />
                </Field>
                <div>
                  <label className="choice">
                    <input
                      type="checkbox"
                      checked={catchAll}
                      disabled={childCount > 0 && box.isCatchAll}
                      onChange={(e) => setCatchAll(e.target.checked)}
                    />
                    用作总收集邮箱
                  </label>
                  {catchAll && (
                    <div className="hint mt-1 pl-6">
                      {childCount
                        ? "已关联 " + childCount + " 个转发地址，解除关联后可关闭。"
                        : "按原收件人分拣到关联的转发地址。"}
                    </div>
                  )}
                </div>
              </>
            )}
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
            <Feedback error={error} />
          </fieldset>
        </form>
      </Modal>
      {guard.dialog}
    </>
  );
}

export function RenewImap({ box, close, done }: Props) {
  const toast = useToast();
  const path = "/api/accounts/" + box.id + "/credentials";
  const { data, error, reload } = useResource<{
    username: string;
    host: string;
    port: number;
    authMode: string;
  }>(path);
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const guard = useDiscardGuard(!!secret, close);
  async function submit() {
    if (busy) return;
    setBusy(true);
    setFailure("");
    try {
      await sendJson(path, { secret });
      toast.success("已验证连接并更新授权");
      done();
    } catch (e) {
      setFailure(messageOf(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Modal
        title="更新 IMAP 授权"
        busy={busy}
        onClose={guard.requestClose}
        footer={
          <>
            <button className="btn" disabled={busy} onClick={guard.requestClose}>
              取消
            </button>
            <button
              className="btn btn-primary"
              form="renew-imap"
              disabled={busy || !data || !secret.trim()}
            >
              {busy ? <Spinner /> : <KeyRound />}验证并保存
            </button>
          </>
        }
      >
        <Feedback error={error} retry={reload} />
        {!data && !error ? (
          <Spinner />
        ) : (
          data && (
            <form
              id="renew-imap"
              className="space-y-4"
              data-sensitive=""
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              <p className="break-anywhere text-sm">
                {data.username}
                <span className="hint block">
                  {data.host}:{data.port}
                </span>
              </p>
              <SecretField
                label={data.authMode === "password" ? "新授权码或密码" : "新 Refresh Token"}
                value={secret}
                setValue={setSecret}
                required
                autoComplete="new-password"
                maxLength={8192}
              />
              <Feedback error={failure} />
            </form>
          )
        )}
      </Modal>
      {guard.dialog}
    </>
  );
}

export function ProblemDetails({
  box,
  close,
  authorize,
  retry,
  done,
}: {
  done: () => void;
  box: Mailbox;
  close: () => void;
  authorize: () => void;
  retry: () => void;
}) {
  const error = box.lastError || "";
  const [acknowledging, setAcknowledging] = useState(false);
  const [issue, setIssue] = useState("");
  async function acknowledge() {
    if (acknowledging || !box.syncWarning) return;
    setAcknowledging(true);
    try {
      await sendJson("/api/accounts/" + box.id, { acknowledgeWarning: box.syncWarning }, "PATCH");
      done();
    } catch (e) {
      setIssue(messageOf(e));
    } finally {
      setAcknowledging(false);
    }
  }
  const oauth = box.provider === "gmail_oauth" || box.provider === "outlook_oauth";
  return (
    <Modal
      title="同步详情"
      onClose={close}
      footer={
        <>
          {box.failedChanges > 0 && (
            <button className="btn" disabled={box.status === "paused"} onClick={retry}>
              重试失败的标记
            </button>
          )}
          {box.syncWarning && (
            <button className="btn" disabled={acknowledging} onClick={() => void acknowledge()}>
              已核对，清除提醒
            </button>
          )}
          {!isPassiveProvider(box.provider) && (!box.syncWarning || !!error || box.authBlocked) && (
            <button className="btn btn-primary" onClick={authorize}>
              <KeyRound />
              {oauth ? "重新授权" : "更新授权"}
            </button>
          )}
        </>
      }
    >
      <div className="space-y-4 text-sm leading-6" data-sensitive="">
        <strong className="break-anywhere font-semibold">{box.email}</strong>
        {box.failedChanges > 0 && (
          <p className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-amber-900">
            <AlertTriangle className="mt-1 size-4" />
            {box.failedChanges} 封邮件的本地标记未能同步到原邮箱。请先检查授权与回收站设置，再重试。
          </p>
        )}
        {box.retryAt && Date.parse(box.retryAt) > Date.now() && (
          <p>将于 {new Date(box.retryAt).toLocaleString("zh-CN")} 后自动重试。</p>
        )}
        {issue && (
          <p role="alert" className="text-red-700">
            {issue}
          </p>
        )}
        {box.syncWarning && (
          <p className="rounded-xl bg-amber-50 p-3 text-amber-900">{box.syncWarning}</p>
        )}
        {error && (
          <>
            <p>
              {/invalid_grant|expired|token|auth/i.test(error)
                ? "授权可能已失效，请更新账号授权后重试。"
                : "请检查邮箱服务、网络连接与授权状态。"}
            </p>
            {box.provider === "gmail_oauth" && /invalid_grant/.test(error) && (
              <p className="hint">若授权频繁失效，请检查 Google 应用是否仍处于测试状态。</p>
            )}
            <div className="rounded-lg bg-slate-50 p-3">
              <pre className="mb-3 whitespace-pre-wrap break-anywhere text-xs leading-5 text-quiet">
                {error}
              </pre>
              <CopyButton value={error} label="复制错误信息" />
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
