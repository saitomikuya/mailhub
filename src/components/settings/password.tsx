"use client";

import { useState } from "react";
import { KeyRound } from "lucide-react";
import { messageOf, sendJson } from "@/lib/client";
import { SecretField, Feedback, Spinner } from "../ui";
import { useToast } from "../toast";

export function PasswordForm() {
  const toast = useToast();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    if (busy) return;
    setError("");
    if (next !== confirm) {
      setError("两次输入的新密码不一致");
      return;
    }
    if (next === current) {
      setError("新密码不能和当前密码相同");
      return;
    }
    setBusy(true);
    try {
      await sendJson("/api/auth/password", { currentPassword: current, newPassword: next });
      setCurrent("");
      setNext("");
      setConfirm("");
      toast.success("密码已更新，其他设备已退出");
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <fieldset className="space-y-4" disabled={busy}>
        <SecretField
          label="当前密码"
          value={current}
          setValue={setCurrent}
          autoComplete="current-password"
          required
          maxLength={128}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <SecretField
            label="新密码"
            placeholder="至少 8 位"
            value={next}
            setValue={setNext}
            autoComplete="new-password"
            minLength={8}
            maxLength={128}
            required
          />
          <SecretField
            label="确认新密码"
            placeholder="再次输入新密码"
            value={confirm}
            setValue={setConfirm}
            autoComplete="new-password"
            minLength={8}
            maxLength={128}
            required
          />
        </div>
        <Feedback error={error} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="hint">修改后其他设备将自动退出。</p>
          <button className="btn btn-primary" disabled={busy || !current || !next || !confirm}>
            {busy ? <Spinner /> : <KeyRound />}修改密码
          </button>
        </div>
      </fieldset>
    </form>
  );
}
