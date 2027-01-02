"use client";

import { useState } from "react";
import { ArrowUpRight, ChevronDown, Download, FileText, Paperclip } from "lucide-react";
import type { PublicEmailDTO } from "@/lib/public-share";
import { cn, formatBytes, formatDateTime } from "@/lib/utils";
import { useResource } from "@/lib/client";
import { CopyButton } from "../copy-button";
import { DownloadButton } from "../download-button";
import { Feedback, Spinner } from "../ui";
import { SandboxedHtmlFrame } from "../sandboxed-html-frame";
import type { PublicRule } from "./use-share";

export interface InitialPublicBody {
  emailId: string;
  htmlBodySanitized: string;
  textBody: string;
}

interface Props {
  rule: PublicRule;
  mail: PublicEmailDTO;
  api: string;
  initialBody?: InitialPublicBody;
}

function Body({ url, initial }: { url: string; initial?: { htmlBodySanitized: string; textBody: string } }) {
  const { data, loading, error, reload } = useResource<{ htmlBodySanitized: string; textBody: string }>(
    url,
    initial ? { key: url, value: initial } : undefined,
  );
  if (loading) return <Spinner className="mx-auto my-16 size-6 text-accent" />;
  if (!data) return <Feedback error={error} retry={reload} />;
  return data.htmlBodySanitized ? (
    <SandboxedHtmlFrame
      showImageControl
      html={data.htmlBodySanitized}
      textFallback={data.textBody}
      minHeight={200}
    />
  ) : (
    <p className="whitespace-pre-wrap break-anywhere py-3 text-[15px] leading-7">
      {data.textBody || "（无正文）"}
    </p>
  );
}

function MailActions({
  api,
  rule,
  mail,
  initial = false,
  initialBody,
}: Props & { initial?: boolean }) {
  const [show, setShow] = useState(initial);
  const [error, setError] = useState("");
  const url = api + "/emails/" + mail.id;
  const links = mail.extractedData?.actionLinks || [];
  const downloads = rule.allowDownloadPdf || (rule.allowDownloadEml && mail.hasRawEml);
  const attachments = rule.allowDownloadAttachments && mail.attachments.length > 0;
  const showFooterBar = rule.allowRawBody || downloads;
  const matchedBody =
    initialBody && initialBody.emailId === mail.id
      ? { htmlBodySanitized: initialBody.htmlBodySanitized, textBody: initialBody.textBody }
      : undefined;
  if (!rule.allowRawBody && !downloads && !attachments && !links.length) return null;
  return (
    <div className="mt-4 space-y-3">
      {links.length > 0 && (
        <div className="flex flex-wrap justify-center gap-2">
          {links.map((link) => (
            <a
              key={link.url}
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-primary max-w-full"
            >
              <span className="truncate">{link.label}</span>
              <ArrowUpRight />
            </a>
          ))}
        </div>
      )}
      {showFooterBar && (
        <div className="flex flex-wrap items-center gap-2">
          {rule.allowRawBody && (
            <button
              type="button"
              className="btn btn-sm btn-plain -ml-2 mr-auto text-accent"
              aria-expanded={show}
              onClick={() => setShow(!show)}
            >
              {show ? "收起正文" : "查看正文"}
              <ChevronDown className={cn("transition-transform", show && "rotate-180")} />
            </button>
          )}
          {rule.allowDownloadPdf && (
            <DownloadButton
              url={url + "/pdf"}
              fallbackFilename={mail.id + ".pdf"}
              className="btn btn-sm"
              icon={<FileText />}
              onError={setError}
            >
              导出 PDF
            </DownloadButton>
          )}
          {rule.allowDownloadEml && mail.hasRawEml && (
            <DownloadButton
              url={url + "/eml"}
              fallbackFilename={mail.id + ".eml"}
              className="btn btn-sm"
              icon={<Download />}
              loadingLabel="下载中"
              onError={setError}
            >
              下载 EML
            </DownloadButton>
          )}
        </div>
      )}
      {attachments && (
        <div className="flex flex-wrap gap-2">
          {mail.attachments.map((a) => (
            <DownloadButton
              key={a.id}
              url={url + "/attachments/" + a.id}
              fallbackFilename={a.filename}
              className="btn max-w-full !justify-start [&>span]:flex [&>span]:min-w-0 [&>span]:items-center [&>span]:gap-2"
              icon={<Paperclip />}
              loadingLabel="下载中"
              title={a.filename}
              onError={setError}
            >
              <span className="truncate">{a.filename}</span>
              <small className="text-xs text-quiet">{formatBytes(a.sizeBytes)}</small>
            </DownloadButton>
          ))}
        </div>
      )}
      <Feedback error={error} />
      {rule.allowRawBody && show && (
        <div className="border-t border-line pt-3 text-left">
          <Body url={url} initial={matchedBody} />
        </div>
      )}
    </div>
  );
}

function Address({ mail }: { mail: PublicEmailDTO }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-5 text-quiet">
      <span className="break-anywhere">
        {mail.fromName && mail.fromName !== mail.fromAddress ? mail.fromName + " · " : ""}
        {mail.fromAddress}
      </span>
      <time className="tabular-nums sm:ml-auto" suppressHydrationWarning>
        {formatDateTime(mail.receivedAt)}
      </time>
    </div>
  );
}

export function OtpMail(props: Props & { latest?: boolean }) {
  const { mail, latest } = props;
  const codes = mail.extractedData?.codes ?? [];
  return (
    <article
      className={cn("panel p-4 sm:p-6", latest && "shadow-[0_8px_32px_#192b5808]")}
      data-sensitive=""
    >
      <Address mail={mail} />
      <h2
        className={cn(
          "mt-2 break-anywhere font-semibold leading-snug",
          latest ? "text-base sm:text-lg" : "text-sm",
        )}
      >
        {mail.subject || "（无主题）"}
      </h2>
      {codes.length > 0 ? (
        <div className={cn("mt-3 flex flex-wrap gap-2", latest && "mt-5 flex-col")}>
          {codes.map((c, i) => (
            <CopyButton
              key={c.code}
              value={c.code}
              label={"复制" + c.label}
              className={cn(
                "max-w-full justify-center bg-[#eef3ff] text-[#244fc9] hover:bg-[#e6eeff]",
                latest && i === 0
                  ? "min-h-[105px] gap-3 rounded-xl px-3 py-6 [&_svg]:size-5"
                  : "min-h-10 py-2",
              )}
            >
              <strong
                className={cn(
                  "break-all font-mono tracking-widest",
                  latest && i === 0 ? "text-[clamp(24px,7.5vw,40px)]" : "text-lg",
                )}
              >
                {c.code}
              </strong>
            </CopyButton>
          ))}
        </div>
      ) : (
        !mail.extractedData?.actionLinks?.length && (
          <p className="hint mt-4">未识别到验证码{props.rule.allowRawBody ? "，可查看正文。" : "。"}</p>
        )
      )}
      <MailActions {...props} />
    </article>
  );
}

export function ReceiptMail(props: Props) {
  const { mail } = props;
  const summary = mail.extractedData?.receiptSummary;
  return (
    <article className="panel min-w-0 p-4 sm:p-6" data-sensitive="">
      <h2 className="mb-3 break-anywhere text-lg font-semibold leading-snug sm:text-xl">
        {mail.subject || "（无主题）"}
      </h2>
      <Address mail={mail} />
      {summary && (
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl bg-slate-50 p-3 text-[13px] text-quiet">
          {summary.amount && <strong className="text-lg text-ink">{summary.amount}</strong>}
          {summary.orderId && (
            <CopyButton
              value={summary.orderId}
              label="复制订单号"
              variant="ghost"
              className="max-w-full break-all bg-white"
            >
              订单号 {summary.orderId}
            </CopyButton>
          )}
          {summary.date && <span>{summary.date}</span>}
          {summary.item && <span className="break-anywhere">{summary.item}</span>}
        </div>
      )}
      <MailActions {...props} initial />
    </article>
  );
}
