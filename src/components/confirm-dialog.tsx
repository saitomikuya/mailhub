"use client";

import { Modal, Spinner } from "./ui";
import { AlertTriangle, ShieldAlert, Info } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmText?: string;
  cancelText?: string;
  variant?: "danger" | "warning" | "primary";
  loading?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmText = "确定",
  cancelText = "取消",
  variant = "danger",
  loading = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  if (!open) return null;
  const Icon = variant === "danger" ? ShieldAlert : variant === "warning" ? AlertTriangle : Info;
  return (
    <Modal
      title={title}
      className="max-w-[430px]"
      onClose={onCancel}
      busy={loading}
      footer={
        <>
          <button type="button" className="btn" disabled={loading} onClick={onCancel}>
            {cancelText}
          </button>
          <button
            type="button"
            className={cn("btn", variant === "danger" ? "btn-danger" : "btn-primary")}
            disabled={loading}
            onClick={() => void onConfirm()}
          >
            {loading && <Spinner />}
            {confirmText}
          </button>
        </>
      }
    >
      <div className="flex items-start gap-3">
        <Icon
          className={cn(
            "mt-0.5 size-5 shrink-0",
            variant === "danger"
              ? "text-red-600"
              : variant === "warning"
                ? "text-amber-600"
                : "text-blue-600",
          )}
        />
        <p className="whitespace-pre-line break-anywhere text-sm leading-6 text-slate-600">
          {description}
        </p>
      </div>
    </Modal>
  );
}
