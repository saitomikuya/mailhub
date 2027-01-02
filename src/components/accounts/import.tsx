"use client";

import { useMemo, useState } from "react";
import { FileUp, ListChecks } from "lucide-react";
import { messageOf, sendJson } from "@/lib/client";
import { duplicateImportRows, parseImportText } from "@/lib/import";
import { cn } from "@/lib/utils";
import { Feedback, Field, Modal, Spinner } from "../ui";
import { useDiscardGuard } from "../confirm-dialog";
import { CopyButton } from "../copy-button";

interface Result {
  email: string;
  status: "ok" | "error" | "imported" | "skipped";
  message: string;
  proof?: string;
}

const examples = [
  ["CSV", "email,password,host,groupName\nname@example.com,应用专用密码,imap.example.com,工作"],
  [
    "JSON",
    JSON.stringify(
      [
        {
          email: "your@outlook.com",
          authMode: "xoauth2",
          clientId: "应用 ID",
          refreshToken: "刷新令牌",
        },
        { provider: "forward_virtual", email: "orders@example.com" },
      ],
      null,
      2,
    ),
  ],
];
const labels = { ok: "通过", imported: "已导入", skipped: "跳过", error: "失败" };

export function BatchImport({
  close,
  back,
  reload,
}: {
  close: () => void;
  back: () => void;
  reload: () => void;
}) {
  const [source, setSource] = useState("");
  const [error, setError] = useState("");
  const [testConnections, setTestConnections] = useState(true);
  const [running, setRunning] = useState<"test" | "save" | null>(null);
  const [rows, setRows] = useState<Result[]>([]);
  const [done, setDone] = useState(false);
  const busy = !!running;
  const valid = rows.filter((r) => r.status === "ok").length;
  const failed = rows.filter((r) => r.status === "error").length;
  const imported = rows.filter((r) => r.status === "imported").length;
  const [progress, setProgress] = useState("");
  const [returning, setReturning] = useState(false);
  const guard = useDiscardGuard(Boolean(source.trim() && (!done || failed)), () =>
    returning ? back() : close(),
  );
  function reset() {
    setRows([]);
    setDone(false);
    setError("");
  }
  const parsed = useMemo(() => {
    try {
      const items = parseImportText(source);
      if (!items.length || items.length > 100) return { error: "每次可导入 1 至 100 个邮箱" };
      return { items };
    } catch (e) {
      return { error: messageOf(e) };
    }
  }, [source]);

  async function run(dryRun: boolean, retryOnly = false) {
    if (busy) return;
    if (!parsed.items) {
      setError(parsed.error || "请先输入数据");
      return;
    }
    setRunning(dryRun ? "test" : "save");
    setError("");
    try {
      // Split large imports so a slow server cannot stall the entire batch.
      const results: Result[] = [];
      const duplicates = duplicateImportRows(parsed.items);
      const merged: Result[] = retryOnly || !dryRun ? rows.slice() : [];
      for (const [i, duplicate] of duplicates) {
        merged[i] = {
          status: "skipped",
          email: duplicate.email,
          message: "第 " + (i + 1) + " 行与第 " + (duplicate.first + 1) + " 行重复",
        };
      }
      const ready = parsed.items
        .map((item, i) => ({ item, i }))
        .filter(
          ({ i }) =>
            !duplicates.has(i) &&
            (retryOnly ? rows[i]?.status === "error" : dryRun || rows[i]?.status === "ok"),
        );
      const batchSize = testConnections ? 4 : 100;
      setDone(false);
      for (let i = 0; i < ready.length; i += batchSize) {
        const chunk = ready.slice(i, i + batchSize);
        setProgress(
          (dryRun ? "正在检查 " : "正在导入 ") +
            (i + 1) +
            "–" +
            (i + chunk.length) +
            " / " +
            ready.length,
        );
        const reply = await sendJson<{ results: Result[] }>("/api/accounts/import", {
          dryRun,
          testConnections,
          items: chunk.map((r) => r.item),
          proofs: dryRun ? undefined : chunk.map((r) => rows[r.i]?.proof ?? null),
        });
        reply.results.forEach((row, j) => {
          const idx = chunk[j].i;
          merged[idx] = {
            ...row,
            email: /^第 \d+ 行$/.test(row.email) ? "第 " + (idx + 1) + " 行" : row.email,
          };
          results.push(row);
        });
        setRows(merged.slice());
      }
      if (!dryRun) {
        setDone(true);
        if (!merged.some((r) => r.status === "error")) setSource("");
        if (results.some((r) => r.status === "imported")) reload();
      }
    } catch (e) {
      setError(messageOf(e));
      if (!dryRun) reload();
    } finally {
      setRunning(null);
      setProgress("");
    }
  }

  return (
    <>
      <Modal
        title="批量导入"
        busy={busy}
        onClose={() => {
          setReturning(false);
          guard.requestClose();
        }}
        dismiss={false}
        className="sm:w-[640px]"
        footer={
          <>
            <button
              type="button"
              className="btn btn-plain mr-auto"
              disabled={busy}
              onClick={() => {
                setReturning(true);
                if (!source.trim() || (done && !failed)) back();
                else guard.requestClose();
              }}
            >
              返回
            </button>
            {failed > 0 && !busy && (
              <button type="button" className="btn" onClick={() => void run(true, true)}>
                仅重查失败项
              </button>
            )}
            {done ? (
              <button
                className="btn btn-primary"
                onClick={() => {
                  setReturning(false);
                  if (!failed) close();
                  else guard.requestClose();
                }}
              >
                完成
              </button>
            ) : rows.length && !error && valid ? (
              <button className="btn btn-primary" disabled={busy} onClick={() => void run(false)}>
                {busy ? <Spinner /> : <FileUp />}导入 {valid} 个邮箱
              </button>
            ) : (
              <button
                className="btn btn-primary"
                disabled={busy || !source.trim()}
                onClick={() => void run(true)}
              >
                {busy ? <Spinner /> : <ListChecks />}
                {busy ? "检查中" : "检查数据"}
              </button>
            )}
          </>
        }
      >
        <div className="space-y-4">
          <Field
            label="邮箱数据"
            hint="每行一个邮箱，依次填写邮箱、授权码、IMAP 服务器、分组。也可粘贴 JSON。"
          >
            <textarea
              spellCheck={false}
              autoComplete="off"
              className="control min-h-28 resize-y font-mono text-[13px]"
              disabled={busy}
              placeholder="name@example.com,授权码,imap.example.com,工作"
              value={source}
              onChange={(e) => {
                setSource(e.target.value);
                reset();
              }}
            />
          </Field>
          <details className="fold">
            <summary>查看格式示例</summary>
            <div>
              <p className="hint">
                常见服务可省略服务器。含逗号的字段用双引号包裹。最多 100 个邮箱。
              </p>
              {examples.map(([label, example]) => (
                <div key={label}>
                  <div className="mb-2 flex items-center justify-between text-xs">
                    {label}
                    <CopyButton value={example} label={"复制 " + label + " 示例"} size="xs" />
                  </div>
                  <pre className="custom-scrollbar overflow-auto rounded-lg bg-slate-50 p-3 text-xs leading-5">
                    {example}
                  </pre>
                </div>
              ))}
            </div>
          </details>
          <label className="choice">
            <input
              type="checkbox"
              disabled={busy}
              checked={testConnections}
              onChange={(e) => {
                setTestConnections(e.target.checked);
                reset();
              }}
            />
            检查 IMAP 连接
          </label>
          {progress && (
            <div className="hint" role="status">
              {progress}
            </div>
          )}
          {rows.length > 0 && (
            <div aria-live="polite">
              <div className="mb-2 flex justify-between text-[13px]">
                <span>
                  {done ? "已导入 " + imported : "可导入 " + valid} 个 · 跳过{" "}
                  {rows.filter((r) => r.status === "skipped").length} 个
                  {failed > 0 ? " · 失败 " + failed + " 个" : ""}
                </span>
                {busy && <Spinner />}
              </div>
              <div
                className="custom-scrollbar max-h-52 divide-y divide-line overflow-y-auto rounded-xl border border-line"
                data-sensitive=""
              >
                {rows.map((row, i) => (
                  <div key={i} className="flex items-start gap-2 px-3 py-2.5 text-xs">
                    <span
                      className={cn(
                        "tag",
                        row.status === "error"
                          ? "tag-error"
                          : row.status === "skipped"
                            ? ""
                            : "tag-ok",
                      )}
                    >
                      {labels[row.status]}
                    </span>
                    <span className="break-anywhere py-1">
                      {row.email}
                      <span className="mt-1 block text-quiet">{row.message}</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
          <Feedback error={error} />
        </div>
      </Modal>
      {guard.dialog}
    </>
  );
}
