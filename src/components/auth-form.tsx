"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, Check } from "lucide-react";
import { messageOf, sendJson } from "@/lib/client";
import { Brand } from "./brand";
import { Feedback, Field, SecretField, Spinner } from "./ui";

export function AuthForm({ setup = false }: { setup?: boolean }) {
  // Native values survive typing or autofill while the JS bundle loads.
  // Only enable submission after the client handler is attached.
  const userInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const confirmInput = useRef<HTMLInputElement>(null);
  const [strength, setStrength] = useState(0);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function assessPassword(value: string) {
    setStrength(
      value.length < 8
        ? 0
        : value.length >= 12 && /\d/.test(value) && /[a-zA-Z]/.test(value)
          ? 2
          : 1,
    );
  }
  useEffect(() => {
    if (setup) assessPassword(passwordInput.current?.value ?? "");
    setReady(true);
  }, [setup]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    const username = userInput.current?.value ?? "";
    const password = passwordInput.current?.value ?? "";
    if (!username.trim()) {
      setError("请输入用户名");
      return;
    }
    if (setup && password !== confirmInput.current?.value) {
      setError("两次输入的密码不一致");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await sendJson(setup ? "/api/auth/setup" : "/api/auth/login", {
        username: username.trim(),
        password,
      });
      window.location.replace(setup ? "/admin/accounts?add=choose" : "/admin");
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  }
  return (
    <main className="auth-screen">
      <div className="relative w-full max-w-[406px]">
        <section className="rounded-[22px] border border-[#dfe5f0] bg-white px-6 py-8 shadow-[0_20px_64px_-24px_#24396428,0_3px_6px_#263d6405] sm:px-9 sm:py-10">
          <Brand className="mb-8 text-[23px]" />
          <h1 className="mb-6 text-[24px] font-semibold tracking-tight">
            {setup ? "创建管理员账号" : "登录 MailHub"}
          </h1>
          <form method="post" onSubmit={submit} className="space-y-[18px]">
            <Field label="用户名">
              <input
                name="username"
                autoComplete="username"
                autoFocus
                required
                minLength={setup ? 2 : 1}
                maxLength={setup ? 64 : undefined}
                className="control"
                ref={userInput}
                defaultValue={setup ? "admin" : ""}
                placeholder="管理员用户名"
              />
            </Field>
            <SecretField
              label="密码"
              inputRef={passwordInput}
              setValue={setup ? assessPassword : undefined}
              autoComplete={setup ? "new-password" : "current-password"}
              placeholder={setup ? "至少 8 位" : "输入密码"}
              required
              minLength={setup ? 8 : 1}
              maxLength={setup ? 128 : 500}
            />
            {setup && (
              <>
                <div className="hint !mt-2 flex items-center gap-1">
                  {strength >= 1 && <Check className="size-3.5 text-emerald-700" />}
                  {strength === 0
                    ? "至少 8 位，建议混合字母、数字和符号"
                    : strength === 2
                      ? "密码强度良好"
                      : "使用更长的密码可提高强度"}
                </div>
                <SecretField
                  label="确认密码"
                  inputRef={confirmInput}
                  placeholder="再次输入密码"
                  autoComplete="new-password"
                  required
                  maxLength={128}
                />
              </>
            )}
            <Feedback error={error} />
            <button
              className="btn btn-primary !mt-7 h-[46px] w-full text-[15px]"
              type="submit"
              disabled={!ready || busy}
            >
              {busy || !ready ? <Spinner /> : null}
              {setup ? "创建账号" : "登录"}
              {ready && !busy && <ArrowRight />}
            </button>
          </form>
          <noscript>请启用 JavaScript 后重新加载页面。</noscript>
        </section>
        <footer className="mt-6 flex justify-center gap-6 text-[13px] text-quiet">
          <Link href="/privacy" className="hover:text-accent">
            隐私政策
          </Link>
          <Link href="/terms" className="hover:text-accent">
            服务条款
          </Link>
        </footer>
      </div>
    </main>
  );
}
