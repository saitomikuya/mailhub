"use client";

import { useRef, useState } from "react";
import { AlertTriangle, Eye, LockKeyhole, Plus, ShieldCheck, X } from "lucide-react";
import { DEFAULT_SENSITIVE_BLACKLIST } from "@/lib/rules";
import { extractDomainFromWildcard, isCloudflareDomainProvider } from "@/lib/mail/providers";
import { cn } from "@/lib/utils";
import { messageOf, sendJson } from "@/lib/client";
import { ConfirmDialog, useDiscardGuard } from "../confirm-dialog";
import { Feedback, Field, Modal, SearchField, SecretField, Spinner } from "../ui";
import { Preview, usePreview } from "./preview";
import {
  defaults,
  getPayload,
  hasFilter,
  initialDraft,
  localDate,
  permissionLabel,
  scopeFor,
  type Box,
  type Draft,
  type EditorSource,
  type Rule,
} from "./model";

function AccountPicker({
  boxes,
  ids,
  change,
}: {
  boxes: Box[];
  ids: string[];
  change: (ids: string[]) => void;
}) {
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(50);
  const allIds = new Set(boxes.map((b) => b.id));
  const missing = ids.filter((id) => !allIds.has(id));
  const chosen = new Set(ids);
  const list = boxes.filter((box) =>
    [box.email, box.displayName, box.groupName].some((s) =>
      s.toLowerCase().includes(q.toLowerCase().trim()),
    ),
  );
  const allListedSelected = list.length > 0 && list.every((box) => chosen.has(box.id));
  const over = !allListedSelected && new Set([...ids, ...list.map((b) => b.id)]).size > 500;
  function toggleAllListed() {
    if (allListedSelected) {
      const drop = new Set(list.map((b) => b.id));
      change(ids.filter((id) => !drop.has(id)));
    } else {
      change(Array.from(new Set([...ids, ...list.map((b) => b.id)])));
    }
  }
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 flex w-full items-center gap-2 text-[13px] font-medium text-slate-700">
        邮箱 <span className="text-xs font-normal text-quiet">已选 {ids.length}</span>
        {list.length > 1 && (
          <button
            type="button"
            className="link ml-auto text-xs"
            onClick={toggleAllListed}
            disabled={over}
          >
            {allListedSelected ? "取消全选" : "选中结果 · " + list.length}
          </button>
        )}
        {ids.length > 0 && (
          <button
            type="button"
            className={cn("link text-xs", list.length <= 1 && "ml-auto")}
            onClick={() => change([])}
          >
            清空
          </button>
        )}
      </legend>
      {boxes.length > 6 && (
        <SearchField
          className="mb-2"
          placeholder="按分组、名称或地址搜索"
          value={q}
          onChange={(v) => {
            setQ(v);
            setLimit(50);
          }}
          label="搜索邮箱"
        />
      )}
      {over && <p className="hint mb-2">每条规则最多选 500 个邮箱，请先按分组或地址筛选。</p>}
      <div
        data-sensitive=""
        className="custom-scrollbar max-h-40 overflow-y-auto rounded-xl border border-line p-1"
      >
        {list.slice(0, limit).map((a) => {
          const on = chosen.has(a.id);
          const isCf = !!a.provider && isCloudflareDomainProvider(a.provider);
          const primaryLabel = isCf
            ? `${a.displayName || extractDomainFromWildcard(a.email)} (${a.email})`
            : a.email;
          return (
            <label
              key={a.id}
              className={cn(
                "choice min-h-[36px] rounded-lg px-2.5 py-1.5 hover:bg-slate-50",
                on && "bg-[#eef3ff] text-[#294cba] hover:bg-[#e8efff]",
              )}
            >
              <input
                type="checkbox"
                checked={on}
                disabled={!on && ids.length >= 500}
                onChange={() => change(on ? ids.filter((id) => id !== a.id) : [...ids, a.id])}
              />
              <span className="truncate" title={primaryLabel}>
                {primaryLabel}
              </span>
              {!isCf && a.displayName !== a.email.split("@")[0] && a.displayName !== a.email && (
                <span className="ml-auto max-w-[36%] shrink-0 truncate text-xs text-quiet">
                  {a.displayName}
                </span>
              )}
            </label>
          );
        })}
        {list.length > limit && (
          <button type="button" className="link p-2" onClick={() => setLimit(limit + 50)}>
            继续显示 {Math.min(50, list.length - limit)} 个
          </button>
        )}
        {!list.length && <p className="hint px-2 py-3">没有匹配的邮箱</p>}
      </div>
      {!!missing.length && (
        <button
          type="button"
          className="link mt-2 text-red-700"
          onClick={() => change(ids.filter((id) => !missing.includes(id)))}
        >
          移除 {missing.length} 个已失效的邮箱
        </button>
      )}
    </fieldset>
  );
}

const windowOptions = [
  ["15", "最近 15 分钟"],
  ["30", "最近 30 分钟"],
  ["120", "最近 2 小时"],
  ["1440", "最近 24 小时"],
  ["10080", "最近 7 天"],
  ["43200", "最近 30 天"],
  ["", "不限时间"],
];
const expiryOptions = [
  [1, "1 小时"],
  [24, "1 天"],
  [168, "7 天"],
  [0, "长期"],
] as const;

export function ShareEditor({
  start,
  boxes,
  onClose,
  onSaved,
}: {
  start: EditorSource;
  boxes: Box[];
  onClose: () => void;
  onSaved: (rule: Rule, created: boolean) => void;
}) {
  const { source, rule, preset } = start;
  const sourceId = rule?.sourceEmailId || source?.id || undefined;
  const [draft, setDraft] = useState(() => initialDraft(start, boxes));
  const original = useRef(draft);
  const guard = useDiscardGuard(
    JSON.stringify(draft) !== JSON.stringify(original.current),
    onClose,
  );
  const [customWindow, setCustomWindow] = useState(
    !windowOptions.some(([value]) => value === draft.timeWindowMinutes),
  );
  const [customExpiry, setCustomExpiry] = useState(!!draft.expiresAt);
  const expiryEdited = useRef(false);
  const [changeSource, setChangeSource] = useState(
    !source &&
      (!rule?.accountIds.length || rule.accountIds.some((id) => !boxes.some((b) => b.id === id))),
  );
  const [showRecipientFilter, setShowRecipientFilter] = useState(() =>
    Boolean(
      draft.recipientEmails.trim() ||
      boxes.some(
        (b) =>
          draft.accountIds.includes(b.id) && b.provider && isCloudflareDomainProvider(b.provider),
      ),
    ),
  );
  const hasCfSelected = boxes.some(
    (b) => draft.accountIds.includes(b.id) && b.provider && isCloudflareDomainProvider(b.provider),
  );
  const recipientFilterOpen =
    showRecipientFilter || hasCfSelected || Boolean(draft.recipientEmails.trim());
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const previewRef = useRef<HTMLDivElement>(null);
  const scope = scopeFor(draft, sourceId);
  const broad = !draft.single && !hasFilter(scope.whitelistConfig);
  const domainShare = hasCfSelected && !draft.single;
  const domainWide = domainShare && draft.recipientScope === "domain";
  const missingAddress =
    domainShare &&
    (draft.recipientScope === "envelope" || draft.recipientScope === "headers") &&
    (!scope.whitelistConfig.recipientEmails?.length ||
      scope.whitelistConfig.recipientEmails.some((a) => !/^[^\s@*]+@[^\s@*]+$/.test(a)));
  const addressLabel = draft.single
    ? "仅此邮件"
    : domainWide
      ? "整个域名"
      : scope.whitelistConfig.recipientEmails?.length
        ? scope.whitelistConfig.recipientEmails.length === 1
          ? scope.whitelistConfig.recipientEmails[0]
          : scope.whitelistConfig.recipientEmails[0] +
            " 等 " +
            scope.whitelistConfig.recipientEmails.length +
            " 个地址"
        : domainShare
          ? draft.recipientScope === "legacy"
            ? "整个域名（原规则）"
            : "待选投递地址"
          : draft.accountIds.length + " 个邮箱";
  const preview = usePreview(
    draft.accountIds.length && !missingAddress ? JSON.stringify(scope) : null,
  );
  const otp = draft.mode === "OTP";
  const expiration = !!draft.expiresAt && !(new Date(draft.expiresAt).getTime() > Date.now());
  const blocked = draft.single && preview.data && !preview.data.summary.matchedWithinWindow;
  const error = failure || preview.error || (blocked ? "这封邮件未通过筛选，请查看分享预览。" : "");
  function patch(next: Partial<Draft>) {
    setDraft((prev) => ({ ...prev, ...next }));
    setFailure("");
  }
  function set<K extends keyof Draft>(key: K, value: Draft[K]) {
    if (key === "expiresAt") expiryEdited.current = true;
    patch({ [key]: value });
  }
  function toggleDefaultTerm(term: string) {
    const key = term.trim().toLowerCase();
    const exists = draft.disabledDefaults.includes(key);
    patch({
      disabledDefaults: exists
        ? draft.disabledDefaults.filter((t) => t !== key)
        : [...draft.disabledDefaults, key],
    });
  }
  function excludeBlockedTerm(term: string) {
    const key = term.trim().toLowerCase();
    const isDefault = DEFAULT_SENSITIVE_BLACKLIST.some((t) => t.toLowerCase() === key);
    if (draft.useDefault && isDefault) {
      if (!draft.disabledDefaults.includes(key)) {
        patch({ disabledDefaults: [...draft.disabledDefaults, key] });
      }
      return;
    }
    const customList = draft.blacklist
      .split(/[\n,，;；]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const nextCustom = customList.filter((s) => s.toLowerCase() !== key);
    if (nextCustom.length !== customList.length) {
      patch({ blacklist: nextCustom.join("，") });
    }
  }
  const disabledSet = new Set(draft.disabledDefaults);
  const enabledDefaultCount = DEFAULT_SENSITIVE_BLACKLIST.filter(
    (t) => !disabledSet.has(t.toLowerCase()),
  ).length;
  function changeMode(mode: Draft["mode"]) {
    if (draft.mode === mode) return;
    patch(defaults(mode));
    setCustomWindow(false);
  }
  function switchSource(single: boolean) {
    if (draft.single === single || !source) return;
    patch({
      single,
      accountIds: [source.accountId],
      senders: single ? "" : source.fromAddress,
      recipientEmails:
        !single && source.accountProvider === "cloudflare_domain"
          ? source.envelopeTo?.trim() || ""
          : "",
      recipientScope: source.accountProvider === "cloudflare_domain" ? "envelope" : "headers",
      expiresAt: expiryEdited.current
        ? draft.expiresAt
        : localDate(Date.now() + (single ? 1 : 7) * 86400000),
      subjectKeywords: "",
      subjectRegex: "",
      bodyKeywords: "",
      maxItems: otp ? "10" : "50",
      timeWindowMinutes: otp ? "15" : "",
    });
  }
  function submit() {
    if (!draft.name.trim()) {
      setFailure("请填写分享名称");
      return;
    }
    if (!draft.accountIds.length) {
      setFailure("请至少选择一个邮箱");
      return;
    }
    if (
      draft.locked &&
      (!rule?.hasPasscode || draft.passcode) &&
      draft.passcode.trim().length < 4
    ) {
      setFailure("访问口令至少 4 位");
      return;
    }
    if (expiration) {
      setFailure("链接到期时间应晚于现在");
      return;
    }
    if (missingAddress) {
      setFailure("请选择投递地址，或明确选择整个域名");
      return;
    }
    if (!preview.data || blocked) return;
    const cautions = [
      domainShare &&
        (domainWide || !scope.whitelistConfig.recipientEmails?.length) &&
        "范围包含域名下所有投递地址，新地址收到的匹配邮件也会显示。",
      !draft.locked && !draft.expiresAt && "链接没有口令和到期日，持有链接的人可以长期访问。",
      draft.allowDownloadAttachments && "访客可以下载附件，可能包含个人资料。",
      broad &&
        "没有设置发件人或关键词限制。所选邮箱中符合时间范围的所有邮件都可能展示，包括之后收到的邮件。",
      rule?.hasPasscode && !draft.locked && "将移除访问口令，持有链接的人都能访问。",
      !draft.useDefault && "已关闭敏感邮件过滤，重置密码等内容也可能展示。",
      draft.allowActionLinks &&
        !draft.blockSensitiveLinks &&
        "已关闭敏感链接屏蔽，更改密码等操作链接也可能向访客展示。",
      draft.allowDownloadEml && "EML 为完整原件，包含邮件头、收件人和所有附件。",
    ].filter(Boolean);
    if (cautions.length) setConfirmation(cautions.join("\n\n"));
    else void save();
  }
  async function save() {
    if (busy) return;
    setBusy(true);
    setFailure("");
    try {
      const payload = getPayload(draft, sourceId, rule);
      const saved = await sendJson<{ rule: Rule }>(
        rule ? "/api/shares/" + rule.id : "/api/shares",
        payload,
        rule ? "PATCH" : "POST",
        undefined,
        rule?.updatedAt,
      );
      onSaved(saved.rule, !rule);
    } catch (e) {
      setFailure(messageOf(e));
    } finally {
      setBusy(false);
      setConfirmation("");
    }
  }
  return (
    <>
      <Modal
        title={rule ? "编辑分享" : source ? "分享邮件" : preset ? preset.label : "新建分享"}
        onClose={guard.requestClose}
        busy={busy}
        className="sm:w-[640px] lg:w-[900px]"
        dismiss={false}
        footer={
          <>
            <div
              className="flex w-full flex-wrap items-center gap-x-2 text-xs text-quiet"
              data-sensitive=""
            >
              <strong
                className={cn(
                  "max-w-full max-h-12 overflow-y-auto break-anywhere",
                  domainWide && "text-amber-800",
                )}
                title={addressLabel}
              >
                {addressLabel}
              </strong>
              <span>
                {permissionLabel(draft)}
                {draft.locked ? " · 有口令" : ""}
              </span>
              <span>{draft.expiresAt ? draft.expiresAt.replace("T", " ") + " 到期" : "长期"}</span>
              {preview.data && <span>可见 {preview.data.summary.matchedWithinWindow} 封</span>}
            </div>
            {error && (
              <Feedback className="max-h-24 w-full overflow-y-auto text-xs" error={error} />
            )}
            <button
              type="button"
              className="btn btn-plain mr-auto px-1 text-accent lg:hidden"
              onClick={() => previewRef.current?.scrollIntoView({ block: "start" })}
            >
              <Eye />
              预览{preview.data ? " " + preview.data.summary.matchedWithinWindow : ""}
            </button>
            <button
              type="button"
              className="btn hidden sm:inline-flex"
              disabled={busy}
              onClick={guard.requestClose}
            >
              取消
            </button>
            <button
              type="submit"
              form="share-editor"
              className="btn btn-primary"
              disabled={busy || preview.busy || !!preview.error || !!blocked}
            >
              {(busy || preview.busy) && <Spinner />}
              {rule ? "保存修改" : "创建分享"}
            </button>
          </>
        }
      >
        <form
          id="share-editor"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
          autoComplete="off"
        >
          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_292px]">
            <fieldset className="min-w-0 space-y-4" disabled={busy}>
              {source && (
                <div className="space-y-2.5">
                  <div
                    className="rounded-xl border border-[#dbe5ff] bg-[#f5f8ff] p-3 text-[13px]"
                    data-sensitive=""
                  >
                    <p className="line-clamp-2 break-anywhere font-medium">
                      {source.subject || "（无主题）"}
                    </p>
                    <p className="hint mt-1 truncate">
                      {source.fromAddress} → {source.envelopeTo || source.accountEmail}
                    </p>
                  </div>
                  {!rule && source.fromAddress && (
                    <div className="segmented">
                      <button
                        type="button"
                        aria-pressed={draft.single}
                        onClick={() => switchSource(true)}
                      >
                        仅这封邮件
                      </button>
                      <button
                        type="button"
                        aria-pressed={!draft.single}
                        onClick={() => switchSource(false)}
                      >
                        同一发件人
                      </button>
                    </div>
                  )}
                </div>
              )}
              <Field label="分享名称">
                <input
                  className="control"
                  required
                  maxLength={100}
                  placeholder="访客看到的标题"
                  value={draft.name}
                  onChange={(e) => set("name", e.target.value)}
                />
              </Field>
              <div className="segmented">
                <button type="button" aria-pressed={otp} onClick={() => changeMode("OTP")}>
                  验证码
                </button>
                <button type="button" aria-pressed={!otp} onClick={() => changeMode("RECEIPT")}>
                  邮件与收据
                </button>
              </div>
              {!draft.single && (
                <>
                  {!changeSource && draft.accountIds.length ? (
                    <button
                      type="button"
                      className="flex min-h-11 w-full min-w-0 items-center justify-between gap-3 rounded-xl border border-line px-3 text-left text-[13px]"
                      onClick={() => setChangeSource(true)}
                    >
                      <span className="truncate">
                        {draft.accountIds.length === 1
                          ? boxes.find((a) => a.id === draft.accountIds[0])?.email || "来源已移除"
                          : draft.accountIds.length + " 个邮箱"}
                      </span>
                      <span className="shrink-0 font-medium text-accent">更换邮箱</span>
                    </button>
                  ) : (
                    <AccountPicker
                      boxes={boxes}
                      ids={draft.accountIds}
                      change={(v) =>
                        patch({
                          accountIds: v,
                          recipientScope: boxes.some(
                            (b) => v.includes(b.id) && b.provider === "cloudflare_domain",
                          )
                            ? "envelope"
                            : "headers",
                        })
                      }
                    />
                  )}
                  {domainShare && (
                    <div className="space-y-2 rounded-xl border border-line bg-slate-50 p-3">
                      <Field label="投递范围">
                        <select
                          className="control"
                          value={draft.recipientScope}
                          onChange={(e) =>
                            patch({
                              recipientScope: e.target.value as Draft["recipientScope"],
                              recipientEmails:
                                e.target.value === "domain" ? "" : draft.recipientEmails,
                            })
                          }
                        >
                          {rule && !rule.whitelistConfig.recipientScope && (
                            <option value="legacy">保留原匹配方式</option>
                          )}
                          <option value="envelope">仅实际投递地址</option>
                          <option value="headers">同时匹配 To / Cc</option>
                          <option value="domain">整个域名</option>
                        </select>
                      </Field>
                      {domainWide ? (
                        <p className="hint text-amber-800">该域名所有匹配邮件都可能显示。</p>
                      ) : (
                        <Field
                          label="限定收件地址"
                          hint={
                            draft.recipientScope === "envelope"
                              ? "只匹配实际投递地址，不含抄送。地址用逗号分隔。"
                              : draft.recipientScope === "legacy"
                                ? "保留原有投递与邮件头匹配。更改地址请先选择新的匹配方式。"
                                : "含收件人和抄送栏的地址。"
                          }
                        >
                          <textarea
                            rows={2}
                            className="control"
                            value={draft.recipientEmails}
                            disabled={draft.recipientScope === "legacy"}
                            aria-invalid={!!draft.recipientEmails && missingAddress}
                            onChange={(e) => set("recipientEmails", e.target.value)}
                            placeholder="输入完整地址"
                          />
                        </Field>
                      )}
                    </div>
                  )}
                  <details className="fold" open={(!preset && !source) || undefined}>
                    <summary>
                      发件人与主题
                      {preset && (
                        <span className="ml-1 truncate text-xs text-quiet">
                          {draft.senders || draft.subjectKeywords || "不限"}
                        </span>
                      )}
                    </summary>
                    <div>
                      <Field label="发件地址或域名">
                        <input
                          className="control"
                          placeholder="例如 example.com，逗号分隔"
                          value={draft.senders}
                          onChange={(e) => set("senders", e.target.value)}
                        />
                      </Field>
                      {!domainShare &&
                        (recipientFilterOpen ? (
                          <Field label="限定收件地址" hint="仅分享发给这些地址的邮件，留空则不限。">
                            <textarea
                              rows={2}
                              className="control resize-y"
                              placeholder="例如 netflix@moestar.org，逗号或换行分隔"
                              value={draft.recipientEmails}
                              onChange={(e) =>
                                patch({
                                  recipientEmails: e.target.value,
                                  recipientScope: "headers",
                                })
                              }
                            />
                          </Field>
                        ) : (
                          <button
                            type="button"
                            className="link text-xs"
                            onClick={() => setShowRecipientFilter(true)}
                          >
                            <Plus className="size-3.5" />
                            限定特定收件地址（可选）
                          </button>
                        ))}
                      <Field label="主题包含">
                        <input
                          className="control"
                          placeholder="多个关键词用逗号分隔"
                          value={draft.subjectKeywords}
                          onChange={(e) => set("subjectKeywords", e.target.value)}
                        />
                      </Field>
                    </div>
                  </details>
                  {broad && draft.accountIds.length > 0 && (
                    <div className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-xs leading-5 text-amber-900">
                      <AlertTriangle className="mt-0.5 size-4" />
                      未限制发件人或内容，后续邮件也可能公开。
                    </div>
                  )}
                  <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-3">
                    <Field label="邮件范围">
                      <select
                        className="control"
                        value={customWindow ? "custom" : draft.timeWindowMinutes}
                        onChange={(e) => {
                          const v = e.target.value;
                          setCustomWindow(v === "custom");
                          set("timeWindowMinutes", v === "custom" ? "60" : v);
                        }}
                      >
                        {windowOptions.map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                        <option value="custom">自定义</option>
                      </select>
                    </Field>
                    <Field label="最多显示">
                      <input
                        type="number"
                        required
                        min="1"
                        max="200"
                        className="control"
                        value={draft.maxItems}
                        onChange={(e) => set("maxItems", e.target.value)}
                      />
                    </Field>
                    {customWindow && (
                      <Field label="最近多少分钟" className="col-span-2">
                        <input
                          className="control"
                          type="number"
                          required
                          min={1}
                          max={525600}
                          value={draft.timeWindowMinutes}
                          onChange={(e) => set("timeWindowMinutes", e.target.value)}
                        />
                      </Field>
                    )}
                  </div>
                </>
              )}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="share-expiry" className="text-[13px] font-medium text-slate-700">
                    链接有效期
                  </label>
                  <div className="flex gap-1">
                    {expiryOptions.map(([hours, label]) => (
                      <button
                        key={hours}
                        type="button"
                        className={cn(
                          "rounded-md px-2 py-1 text-xs font-medium text-quiet hover:bg-[#eef3ff] hover:text-accent",
                          !hours && !draft.expiresAt && "bg-[#eef3ff] text-accent",
                        )}
                        onClick={() => {
                          set("expiresAt", hours ? localDate(Date.now() + hours * 3600000) : "");
                          setCustomExpiry(!!hours);
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                {customExpiry ? (
                  <input
                    aria-invalid={expiration}
                    id="share-expiry"
                    className="control max-w-full"
                    type="datetime-local"
                    value={draft.expiresAt}
                    onChange={(e) => set("expiresAt", e.target.value)}
                  />
                ) : (
                  <button
                    id="share-expiry"
                    type="button"
                    className="link text-xs"
                    onClick={() => setCustomExpiry(true)}
                  >
                    自定义到期时间
                  </button>
                )}
                {expiration && <p className="hint text-red-700">已过期，请设置未来的时间。</p>}
              </div>
              <label className="choice">
                <input
                  type="checkbox"
                  checked={draft.locked}
                  onChange={(e) => patch({ locked: e.target.checked, passcode: "" })}
                />
                <LockKeyhole className="size-4 text-quiet" />
                需要访问口令
              </label>
              {draft.locked && (
                <SecretField
                  label="访问口令"
                  value={draft.passcode}
                  setValue={(v) => set("passcode", v)}
                  required={!rule?.hasPasscode}
                  minLength={4}
                  maxLength={128}
                  autoComplete="new-password"
                  placeholder={rule?.hasPasscode ? "留空保持原口令" : "至少 4 位，请单独发给访客"}
                />
              )}
              <details className="fold" open={draft.allowActionLinks || undefined}>
                <summary>查看与下载权限</summary>
                <div>
                  <div className="space-y-1.5">
                    <label className="choice">
                      <input
                        type="checkbox"
                        checked={draft.allowRawBody}
                        onChange={(e) =>
                          patch({
                            allowRawBody: e.target.checked,
                            ...(!e.target.checked && {
                              allowDownloadPdf: false,
                              allowDownloadEml: false,
                            }),
                          })
                        }
                      />
                      允许查看邮件正文（原文）
                    </label>
                    {!draft.allowRawBody && (
                      <p className="hint pl-6">关闭后仅显示验证码或摘要，更安全。</p>
                    )}
                  </div>
                  <div className="space-y-2.5">
                    <label className="choice">
                      <input
                        type="checkbox"
                        checked={draft.allowActionLinks}
                        onChange={(e) => set("allowActionLinks", e.target.checked)}
                      />
                      显示操作按钮（如「获取代码」）
                    </label>
                    {draft.allowActionLinks && (
                      <div className="space-y-3 rounded-xl border border-line bg-slate-50/70 p-3">
                        <Field label="按钮文字包含">
                          <input
                            className="control"
                            placeholder="例如 获取代码，Get Code，多个用逗号分隔"
                            value={draft.linkLabels}
                            onChange={(e) => set("linkLabels", e.target.value)}
                          />
                        </Field>
                        <label className="choice">
                          <input
                            type="checkbox"
                            checked={draft.blockSensitiveLinks}
                            onChange={(e) => set("blockSensitiveLinks", e.target.checked)}
                          />
                          自动屏蔽改密、安全设置、帮助与退订等敏感链接
                        </label>
                        <details
                          className="fold"
                          open={
                            !!(
                              draft.linkUrls ||
                              draft.maxActionLinks ||
                              draft.linkExclude ||
                              draft.linkRegex
                            ) || undefined
                          }
                        >
                          <summary>更多按钮规则</summary>
                          <div>
                            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_132px]">
                              <Field label="链接地址包含">
                                <input
                                  className="control"
                                  placeholder="可选，例如 travel/verify，多个用逗号分隔"
                                  value={draft.linkUrls}
                                  onChange={(e) => set("linkUrls", e.target.value)}
                                />
                              </Field>
                              <Field label="最多显示按钮数">
                                <input
                                  type="number"
                                  min={1}
                                  max={5}
                                  className="control"
                                  placeholder="不限（最多 5 个）"
                                  value={draft.maxActionLinks}
                                  onChange={(e) => set("maxActionLinks", e.target.value)}
                                />
                              </Field>
                            </div>
                            <Field label="排除按钮或链接关键词">
                              <input
                                className="control"
                                placeholder="可选，如 更改密码，password，多个用逗号分隔"
                                value={draft.linkExclude}
                                onChange={(e) => set("linkExclude", e.target.value)}
                              />
                            </Field>
                            <Field label="按钮/链接匹配正则">
                              <input
                                className="control font-mono"
                                maxLength={200}
                                value={draft.linkRegex}
                                onChange={(e) => set("linkRegex", e.target.value)}
                              />
                            </Field>
                          </div>
                        </details>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-x-5 gap-y-3">
                    <label className="choice">
                      <input
                        type="checkbox"
                        disabled={!draft.allowRawBody}
                        checked={draft.allowRawBody && draft.allowDownloadPdf}
                        onChange={(e) => set("allowDownloadPdf", e.target.checked)}
                      />
                      导出 PDF
                    </label>
                    <label className="choice">
                      <input
                        type="checkbox"
                        disabled={!draft.allowRawBody}
                        checked={draft.allowRawBody && draft.allowDownloadEml}
                        onChange={(e) => set("allowDownloadEml", e.target.checked)}
                      />
                      下载 EML
                    </label>
                    <label className="choice">
                      <input
                        type="checkbox"
                        checked={draft.allowDownloadAttachments}
                        onChange={(e) => set("allowDownloadAttachments", e.target.checked)}
                      />
                      下载附件
                    </label>
                  </div>
                  {draft.allowDownloadEml && (
                    <p className="hint text-amber-800">原始 EML 包含全部附件和收件信息。</p>
                  )}
                </div>
              </details>
              <details className="fold">
                <summary>高级筛选与说明</summary>
                <div>
                  <label className="choice">
                    <input
                      type="checkbox"
                      checked={draft.useDefault}
                      onChange={(e) => set("useDefault", e.target.checked)}
                    />
                    拦截重置密码、安全提醒等敏感邮件
                  </label>
                  {draft.useDefault && (
                    <details className="fold" open={draft.disabledDefaults.length > 0 || undefined}>
                      <summary>
                        管理默认敏感词（已启用 {enabledDefaultCount} /{" "}
                        {DEFAULT_SENSITIVE_BLACKLIST.length}）
                      </summary>
                      <div className="space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="hint">点击关键词即可针对当前分享停用或恢复。</span>
                          {draft.disabledDefaults.length > 0 && (
                            <button
                              type="button"
                              className="link text-xs"
                              onClick={() => set("disabledDefaults", [])}
                            >
                              恢复全部默认词
                            </button>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {DEFAULT_SENSITIVE_BLACKLIST.map((term) => {
                            const disabled = disabledSet.has(term.toLowerCase());
                            return (
                              <button
                                key={term}
                                type="button"
                                aria-pressed={!disabled}
                                onClick={() => toggleDefaultTerm(term)}
                                className={cn(
                                  "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                                  disabled
                                    ? "border-dashed border-slate-300 bg-slate-50 text-slate-400 line-through hover:border-slate-400 hover:text-slate-600"
                                    : "border-red-100 bg-red-50/70 text-red-700 hover:bg-red-100",
                                )}
                              >
                                <span>{term}</span>
                                {disabled ? <Plus className="size-3" /> : <X className="size-3" />}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </details>
                  )}
                  <Field label="拦截关键词">
                    <textarea
                      rows={2}
                      className="control resize-y"
                      value={draft.blacklist}
                      placeholder="匹配主题或正文，多个用逗号分隔"
                      onChange={(e) => set("blacklist", e.target.value)}
                    />
                  </Field>
                  <Field label="拦截正则">
                    <input
                      className="control font-mono"
                      maxLength={200}
                      value={draft.blacklistRegex}
                      onChange={(e) => set("blacklistRegex", e.target.value)}
                    />
                  </Field>
                  {!draft.single && (
                    <>
                      <Field label="正文包含">
                        <input
                          className="control"
                          value={draft.bodyKeywords}
                          onChange={(e) => set("bodyKeywords", e.target.value)}
                          placeholder="多个关键词用逗号分隔"
                        />
                      </Field>
                      <Field label="主题匹配正则">
                        <input
                          className="control font-mono"
                          maxLength={200}
                          value={draft.subjectRegex}
                          onChange={(e) => set("subjectRegex", e.target.value)}
                        />
                      </Field>
                      <Field label="刷新间隔（秒）">
                        <input
                          type="number"
                          className="control"
                          min="5"
                          max="300"
                          required
                          value={draft.cooldown}
                          onChange={(e) => set("cooldown", e.target.value)}
                        />
                      </Field>
                    </>
                  )}
                  {otp && (
                    <Field
                      label="验证码提取正则"
                      hint={"用括号标出验证码，如 code[:：]\\s*(\\d{6})"}
                    >
                      <input
                        className="control font-mono"
                        maxLength={200}
                        value={draft.customExtractRegex}
                        onChange={(e) => set("customExtractRegex", e.target.value)}
                      />
                    </Field>
                  )}
                  <Field label="分享说明">
                    <textarea
                      className="control resize-y"
                      rows={2}
                      value={draft.description}
                      maxLength={300}
                      placeholder="可选，访客可见"
                      onChange={(e) => set("description", e.target.value)}
                    />
                  </Field>
                </div>
              </details>
            </fieldset>
            <div className="min-w-0 space-y-3 lg:sticky lg:top-0" ref={previewRef}>
              <div className="space-y-1 rounded-xl border border-line p-4">
                <strong className="flex items-center gap-2 text-[13px] font-semibold">
                  <ShieldCheck className="size-4 text-emerald-700" />
                  {draft.single ? "仅分享这一封" : "持续匹配新邮件"}
                </strong>
                <p className="hint">访客可见主题、发件人和{permissionLabel(draft)}</p>
                <p className="hint">
                  {draft.locked ? "凭口令查看" : "持有链接即可查看"}
                  {draft.useDefault ? " · 已开启敏感过滤" : ""}
                </p>
              </div>
              <Preview preview={preview} otp={otp} onExcludeTerm={excludeBlockedTerm} />
            </div>
          </div>
        </form>
      </Modal>
      {guard.dialog}
      {confirmation && (
        <ConfirmDialog
          open
          title="确认分享范围"
          description={confirmation}
          variant="warning"
          confirmText="确认分享"
          loading={busy}
          onCancel={() => setConfirmation("")}
          onConfirm={save}
        />
      )}
    </>
  );
}
