"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Inbox, Share2, Mail, Settings, LogOut, ChevronDown, KeyRound } from "lucide-react";
import { cn } from "@/lib/utils";
import { messageOf, prefetchResource, sendJson } from "@/lib/client";
import { useToast } from "./toast";
import { SyncCenter } from "./sync-center";
import { Brand } from "./brand";
import { Menu, Spinner } from "./ui";

const items = [
  { href: "/admin", label: "收件箱", icon: Inbox },
  { href: "/admin/accounts", label: "邮箱管理", short: "邮箱", icon: Mail },
  { href: "/admin/shares", label: "公开分享", short: "分享", icon: Share2 },
  { href: "/admin/settings", label: "系统设置", short: "设置", icon: Settings },
];

function prefetchRoute(href: string) {
  if (href === "/admin/accounts") prefetchResource("/api/accounts");
  else if (href === "/admin/shares") {
    prefetchResource("/api/shares");
  } else if (href === "/admin/settings") prefetchResource("/api/settings");
}

export function AdminNav({ username }: { username: string }) {
  const pathname = usePathname();
  const hover = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancel = () => clearTimeout(hover.current);
  useEffect(() => cancel, []);
  const [optimisticPath, setOptimisticPath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const activePath = optimisticPath ?? pathname;
  const navigating = Boolean(optimisticPath && optimisticPath !== pathname);
  useEffect(() => {
    setOptimisticPath(null);
    document.title = (items.find((x) => x.href === pathname)?.label || "邮件中心") + " · MailHub";
  }, [pathname]);
  async function logout() {
    setBusy(true);
    try {
      await sendJson("/api/auth/logout");
      window.location.replace("/login");
    } catch (e) {
      toast.error(messageOf(e));
      setBusy(false);
    }
  }
  return (
    <header className="app-header relative">
      <Link
        href="/admin"
        aria-label="MailHub 首页"
        onClick={() => {
          if (pathname !== "/admin") setOptimisticPath("/admin");
        }}
        className="hidden shrink-0 items-center pl-6 md:flex md:w-[200px] lg:w-[236px] xl:w-[252px]"
      >
        <Brand />
      </Link>
      <nav
        aria-label="主导航"
        className="flex h-full min-w-0 flex-1 items-stretch justify-evenly gap-0.5 md:justify-start md:gap-2 lg:gap-4"
      >
        {items.map(({ href, label, short, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            aria-label={label}
            aria-current={pathname === href ? "page" : undefined}
            onPointerEnter={() => {
              cancel();
              if (pathname !== href) hover.current = setTimeout(() => prefetchRoute(href), 220);
            }}
            onPointerLeave={cancel}
            onFocus={() => prefetchRoute(href)}
            onClick={() => {
              if (pathname !== href) setOptimisticPath(href);
            }}
            className={cn("nav-item", activePath === href && "nav-current")}
          >
            <Icon aria-hidden />
            <span className="hidden md:inline">{label}</span>
            <span className="md:hidden">{short || label}</span>
          </Link>
        ))}
      </nav>
      {navigating && <span className="nav-progress" aria-hidden />}
      <div className="flex items-center justify-end pr-3 md:pr-6">
        <SyncCenter />
        <Menu
          label={username + " 管理员菜单"}
          className="profile-btn"
          trigger={
            <>
              <span
                className="profile-mark"
                aria-hidden
                data-initial={busy ? "" : username.slice(0, 1).toUpperCase()}
              >
                {busy && <Spinner />}
              </span>
              <span className="hidden max-w-[100px] truncate lg:block">{username}</span>
              <ChevronDown className="hidden text-slate-500 lg:block" />
            </>
          }
        >
          <div className="truncate border-b border-line px-3 py-2 text-xs text-quiet">
            {username}
          </div>
          <Link href="/admin/settings#security">
            <KeyRound />
            修改密码
          </Link>
          <button type="button" disabled={busy} onClick={() => void logout()}>
            <LogOut />
            退出登录
          </button>
        </Menu>
      </div>
    </header>
  );
}
