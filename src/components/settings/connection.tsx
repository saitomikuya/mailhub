"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowUpRight, CheckCircle, Cloud, PlayCircle } from "lucide-react";
import { sendJson, messageOf } from "@/lib/client";
import { CopyButton } from "../copy-button";
import { Feedback, Spinner } from "../ui";

export function CopyAddress({
  label,
  value,
  open = false,
}: {
  label: string;
  value: string;
  open?: boolean;
}) {
  return (
    <div className="rounded-xl border border-line bg-[#f8faff] px-3.5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {open ? (
          <a href={value} className="link" target="_blank" rel="noreferrer">
            {label}
            <ArrowUpRight className="size-3.5" />
          </a>
        ) : (
          <span className="text-[13px] font-medium text-slate-700">{label}</span>
        )}
        <CopyButton
          value={value}
          variant="ghost"
          size="xs"
          label={"复制" + (/^[A-Za-z]/.test(label) ? " " : "") + label}
        />
      </div>
      <div className="mt-1 break-anywhere font-mono text-[13px] leading-5 text-quiet">{value}</div>
    </div>
  );
}

type WebhookResult = { ok: boolean; status: number; elapsedMs: number; error?: string };
export function WebhookTest({
  url,
  ready,
  dirty,
}: {
  url: string;
  ready: boolean;
  dirty: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [response, setResponse] = useState<WebhookResult>();
  const [error, setError] = useState("");
  async function check() {
    if (busy) return;
    setBusy(true);
    setError("");
    setResponse(undefined);
    try {
      const result = await sendJson<WebhookResult>("/api/settings/test-webhook");
      if (result.ok) setResponse(result);
      else setError(result.error || "连通测试失败");
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }
  const curl = [
    "curl -i -X POST '" + url + "'",
    "-H 'Content-Type: text/plain'",
    "-H 'X-Webhook-Secret: <替换为你的密钥>'",
    "-H 'X-Webhook-Dry-Run: 1'",
    "--data 'mailhub-dry-run'",
  ].join(" \\\n  ");
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className="btn"
          onClick={() => void check()}
          disabled={busy || !ready || dirty}
        >
          {busy ? <Spinner /> : <PlayCircle />}
          {busy ? "测试中" : "测试连接"}
        </button>
        {dirty ? (
          <span className="hint">请保存修改后再测试</span>
        ) : response ? (
          <span role="status" className="tag tag-ok">
            <CheckCircle className="size-3.5" />
            接口连接正常 · {response.elapsedMs} ms · 尚未测试实际投递
          </span>
        ) : (
          <span className="hint">仅校验密钥和连通性，不写入邮件。</span>
        )}
        <Link href="/admin/accounts?add=cf" className="link sm:ml-auto">
          <Cloud className="size-4" />
          配置 Cloudflare
        </Link>
      </div>
      {!dirty && <Feedback error={error} />}
      <details className="fold">
        <summary>使用命令行测试</summary>
        <div>
          <pre className="custom-scrollbar overflow-auto rounded-lg bg-slate-900 p-3 text-xs leading-5 text-slate-100">
            {curl}
          </pre>
          <CopyButton label="复制命令" value={curl} />
        </div>
      </details>
    </div>
  );
}
