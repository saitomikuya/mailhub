"use client";

import {
  type ButtonHTMLAttributes,
  type Ref,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  Eye,
  EyeOff,
  Inbox,
  LoaderCircle,
  MoreHorizontal,
  Search,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";

export function Spinner({ className }: { className?: string }) {
  return (
    <LoaderCircle aria-label="加载中" className={cn("size-4 shrink-0 animate-spin", className)} />
  );
}

export function SkeletonRows({
  rows = 6,
  avatar = false,
  className,
}: {
  rows?: number;
  avatar?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("divide-y divide-line", className)} aria-hidden="true">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-3.5 px-4 py-4 sm:px-5">
          {avatar && <span className="skeleton size-9 shrink-0 rounded-full" />}
          <div className="min-w-0 flex-1 space-y-2">
            <span className="skeleton block h-3 w-[60%]" />
            <span className="skeleton block h-2.5 w-[85%]" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function IconButton({
  label,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; ref?: Ref<HTMLButtonElement> }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className={cn("icon-btn", className)}
      {...props}
    >
      {children}
    </button>
  );
}

export function Field({
  label,
  hint,
  children,
  className,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={cn("field", className)}>
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function SecretField({
  label,
  value,
  setValue,
  inputRef,
  placeholder,
  autoComplete = "off",
  maxLength = 500,
  required = false,
  minLength,
  showToggle = true,
}: {
  label: string;
  placeholder?: string;
  autoComplete?: string;
  maxLength?: number;
  required?: boolean;
  minLength?: number;
  showToggle?: boolean;
} & (
  | { value: string; setValue: (v: string) => void; inputRef?: never }
  | { inputRef: Ref<HTMLInputElement>; value?: never; setValue?: (v: string) => void }
)) {
  const [show, setShow] = useState(false);
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="relative">
        <input
          id={id}
          ref={inputRef}
          className="control pr-11"
          type={show ? "text" : "password"}
          value={value}
          onChange={(e) => setValue?.(e.target.value)}
          maxLength={maxLength}
          minLength={minLength}
          autoComplete={autoComplete}
          required={required}
          placeholder={placeholder}
        />
        {showToggle && (
          <IconButton
            className="absolute right-1 top-1/2 -translate-y-1/2"
            label={(show ? "隐藏" : "显示") + label}
            onClick={() => setShow(!show)}
          >
            {show ? <EyeOff /> : <Eye />}
          </IconButton>
        )}
      </div>
    </div>
  );
}

export function SearchField({
  value,
  onChange,
  placeholder,
  label = "搜索",
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  label?: string;
  className?: string;
}) {
  return (
    <div className={cn("search-field", className)}>
      <Search aria-hidden />
      <input
        aria-label={label}
        placeholder={placeholder}
        value={value}
        maxLength={300}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && value) {
            e.preventDefault();
            e.stopPropagation();
            onChange("");
          }
        }}
      />
      {value && (
        <IconButton label="清除搜索" onClick={() => onChange("")}>
          <X />
        </IconButton>
      )}
    </div>
  );
}

export function Feedback({
  error,
  retry,
  className,
}: {
  error?: string;
  retry?: () => void;
  className?: string;
}) {
  if (!error) return null;
  return (
    <div role="alert" className={cn("feedback", className)}>
      <AlertCircle className="size-4 shrink-0" />
      <span className="flex-1 break-anywhere">{error}</span>
      {retry && (
        <button type="button" onClick={retry} className="font-semibold underline">
          重试
        </button>
      )}
    </div>
  );
}

export function Empty({
  title,
  icon,
  children,
}: {
  title: string;
  icon?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-3 px-5 py-14 text-center text-sm text-slate-500">
      <div className="empty-icon">{icon ?? <Inbox />}</div>
      <h3 className="text-base font-semibold text-slate-800">{title}</h3>
      {children}
    </div>
  );
}

export function Modal({
  title,
  children,
  footer,
  onClose,
  busy = false,
  className,
  bodyClass,
  hideTitle = false,
  dismiss = true,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  busy?: boolean;
  className?: string;
  bodyClass?: string;
  hideTitle?: boolean;
  dismiss?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const outside = useRef(false);
  useEffect(() => {
    const dialog = ref.current!;
    const prev = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (prev instanceof HTMLElement) prev.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={cn("modal", className)}
      aria-labelledby={heading}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      onPointerDown={(e) => {
        outside.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (!busy && dismiss && outside.current && e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex min-h-0 max-h-[inherit] flex-col">
        <div className={cn("modal-header", hideTitle && "sr-only")}>
          <h2 id={heading}>{title}</h2>
          {!hideTitle && (
            <IconButton label="关闭" disabled={busy} onClick={onClose}>
              <X />
            </IconButton>
          )}
        </div>
        <div className={cn("modal-body custom-scrollbar", bodyClass)}>{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </dialog>
  );
}

export function Menu({
  label = "更多操作",
  trigger,
  children,
  align = "right",
  className,
}: {
  label?: string;
  trigger?: ReactNode;
  children: ReactNode;
  align?: "left" | "right";
  className?: string;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const id = useId();
  useLayoutEffect(() => {
    if (!open) return;
    const list = menu.current!;
    const target = anchor.current!;
    const r = target.getBoundingClientRect();
    const left = align === "right" ? r.right - list.offsetWidth : r.left;
    const top =
      r.bottom + 6 + list.offsetHeight > window.innerHeight - 8
        ? r.top - 6 - list.offsetHeight
        : r.bottom + 6;
    list.style.left = Math.max(8, Math.min(left, window.innerWidth - list.offsetWidth - 8)) + "px";
    list.style.top = Math.max(8, top) + "px";
    const options = () =>
      [...list.querySelectorAll<HTMLElement>("button:enabled, a[href]")].filter(
        (item) => item.getClientRects().length > 0,
      );
    options()[0]?.focus({ preventScroll: true });
    const close = () => setOpen(false);
    const outside = (e: Event) => {
      if (!list.contains(e.target as Node) && !target.contains(e.target as Node)) close();
    };
    // Blurring a long input may scroll that input horizontally. Only a moved
    // trigger invalidates the fixed popup coordinates.
    const onScroll = () => {
      const next = target.getBoundingClientRect();
      if (next.top !== r.top || next.left !== r.left) close();
    };
    const keys = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
        target.focus();
      }
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        e.stopImmediatePropagation();
        const items = options();
        const i = items.indexOf(document.activeElement as HTMLElement);
        items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", keys, true);
    window.addEventListener("resize", close);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", keys, true);
      window.removeEventListener("resize", close);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [open, align]);
  return (
    <>
      <IconButton
        ref={anchor}
        label={label}
        className={className}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(!open);
        }}
      >
        {trigger ?? <MoreHorizontal />}
      </IconButton>
      {open &&
        createPortal(
          <div
            ref={menu}
            id={id}
            role="group"
            aria-label={label}
            className="floating-menu custom-scrollbar"
            onClick={(e) => {
              e.stopPropagation();
              if ((e.target as HTMLElement).closest("button,a")) {
                setOpen(false);
                anchor.current?.focus({ preventScroll: true });
              }
            }}
          >
            {children}
          </div>,
          document.body,
        )}
    </>
  );
}
