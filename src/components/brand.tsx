import { cn } from "@/lib/utils";

export function Brand({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-2.5 text-[20px] font-bold leading-none tracking-[-0.8px] text-ink",
        className,
      )}
    >
      <span aria-hidden className="brand-symbol" />
      MailHub
    </span>
  );
}

export function ProviderIcon({ provider, className }: { provider: string; className?: string }) {
  const gmail = provider === "gmail" || provider === "gmail_oauth";
  const outlook = provider === "outlook" || provider === "outlook_oauth";
  const imap = provider === "imap";
  return (
    <span
      className={cn(
        "inline-flex size-8 shrink-0 items-center justify-center rounded-[9px] border border-line bg-white",
        className,
      )}
      aria-hidden
    >
      <svg width="68%" height="68%" viewBox="0 0 24 24" fill="none">
        {gmail ? (
          <g strokeWidth="3.6" strokeLinejoin="round">
            <path d="M3 20V6l9 7 9-7v14" stroke="#e94235" />
            <path d="M3 20V9" stroke="#4285f4" />
            <path d="M21 20V9" stroke="#34a853" />
            <path d="M3 9V6l3 2.3" stroke="#c5221f" />
            <path d="M21 9V6l-3 2.3" stroke="#fbbc04" />
          </g>
        ) : outlook ? (
          <g>
            <rect x="7" y="3" width="14" height="16" rx="1.6" fill="#278def" />
            <path d="M8 6h13v8H8z" fill="#50b4ff" />
            <path d="M7 10h16v10H7z" fill="#1261bf" />
            <path d="M8 10l7.5 5.5L23 10v10H8z" fill="#249de4" />
            <rect x="1" y="6" width="13" height="13" rx="2" fill="#104fa5" />
            <ellipse cx="7.5" cy="12.5" rx="2.65" ry="3.4" stroke="white" strokeWidth="1.7" />
          </g>
        ) : (
          <g
            stroke={imap ? "#6254c5" : "#d97706"}
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {imap ? (
              <>
                <rect x="2" y="5" width="20" height="14" rx="3" />
                <path d="m3 7 9 6 9-6" />
              </>
            ) : (
              <path d="M4 18v-2a6 6 0 0 1 6-6h10m-5-5 5 5-5 5" />
            )}
          </g>
        )}
      </svg>
    </span>
  );
}
