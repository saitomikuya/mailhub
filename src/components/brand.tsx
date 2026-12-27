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

export type MailBrand =
  | "gmail"
  | "outlook"
  | "qq"
  | "foxmail"
  | "netease163"
  | "netease126"
  | "yeah"
  | "icloud"
  | "yahoo"
  | "proton"
  | "sina"
  | "aliyun"
  | "sohu"
  | "mail139"
  | "mail189"
  | "fastmail"
  | "zoho"
  | "yandex"
  | "gmx"
  | "aol"
  | "mailru"
  | "imap"
  | "forward"
  | "cloudflare";

const DOMAIN_BRANDS: ReadonlyArray<readonly [MailBrand, readonly string[]]> = [
  ["gmail", ["gmail.com", "googlemail.com"]],
  ["outlook", ["outlook.com", "hotmail.com", "live.com", "msn.com", "outlook.cn"]],
  ["qq", ["qq.com", "vip.qq.com"]],
  ["foxmail", ["foxmail.com"]],
  ["netease163", ["163.com", "vip.163.com"]],
  ["netease126", ["126.com", "vip.126.com"]],
  ["yeah", ["yeah.net"]],
  ["icloud", ["icloud.com", "me.com", "mac.com"]],
  [
    "yahoo",
    ["yahoo.com", "yahoo.co.jp", "yahoo.com.hk", "yahoo.com.tw", "ymail.com", "rocketmail.com"],
  ],
  ["proton", ["proton.me", "protonmail.com", "pm.me"]],
  ["sina", ["sina.com", "sina.cn", "vip.sina.com"]],
  ["aliyun", ["aliyun.com", "dingtalk.com"]],
  ["sohu", ["sohu.com"]],
  ["mail139", ["139.com"]],
  ["mail189", ["189.cn"]],
  ["fastmail", ["fastmail.com", "fastmail.fm", "fastmail.cn"]],
  ["zoho", ["zoho.com", "zohomail.com", "zoho.com.cn"]],
  ["yandex", ["yandex.com", "yandex.ru", "ya.ru"]],
  ["gmx", ["gmx.com", "gmx.de", "gmx.net"]],
  ["aol", ["aol.com"]],
  ["mailru", ["mail.ru", "bk.ru", "inbox.ru", "list.ru"]],
];

export function detectMailBrand(provider: string, email?: string): MailBrand {
  if (provider === "gmail" || provider === "gmail_oauth") return "gmail";
  if (provider === "outlook" || provider === "outlook_oauth") return "outlook";
  if (provider === "cloudflare_domain" || provider === "cf") return "cloudflare";
  if (provider === "forward_virtual" || provider === "forward") return "forward";
  const domain = email?.trim().toLowerCase().split("@")[1];
  if (domain) {
    for (const [brand, domains] of DOMAIN_BRANDS) {
      if (domains.includes(domain)) return brand;
    }
  }
  return provider === "imap" ? "imap" : "forward";
}

function renderBrandSvg(brand: MailBrand) {
  switch (brand) {
    case "gmail":
      return (
        <g strokeWidth="3.6" strokeLinejoin="round">
          <path d="M3 20V6l9 7 9-7v14" stroke="#e94235" />
          <path d="M3 20V9" stroke="#4285f4" />
          <path d="M21 20V9" stroke="#34a853" />
          <path d="M3 9V6l3 2.3" stroke="#c5221f" />
          <path d="M21 9V6l-3 2.3" stroke="#fbbc04" />
        </g>
      );
    case "outlook":
      return (
        <g>
          <rect x="7" y="3" width="14" height="16" rx="1.6" fill="#278def" />
          <path d="M8 6h13v8H8z" fill="#50b4ff" />
          <path d="M7 10h16v10H7z" fill="#1261bf" />
          <path d="M8 10l7.5 5.5L23 10v10H8z" fill="#249de4" />
          <rect x="1" y="6" width="13" height="13" rx="2" fill="#104fa5" />
          <ellipse cx="7.5" cy="12.5" rx="2.65" ry="3.4" stroke="white" strokeWidth="1.7" />
        </g>
      );
    case "qq":
      return (
        <g>
          <rect x="2" y="4.5" width="20" height="15" rx="3" fill="#1b88f5" />
          <path
            d="M3.2 6.5 12 13l8.8-6.5"
            stroke="#ffffff"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="12" cy="13.2" r="4.1" fill="#ffc91f" />
          <path d="M9.6 13.8c0-2 1.1-3.4 2.4-3.4s2.4 1.4 2.4 3.4" fill="#1f2937" />
          <ellipse cx="12" cy="14.4" rx="1.5" ry="1.8" fill="#ffffff" />
          <path d="M10.8 12.9h2.4L12 13.9z" fill="#f97316" />
        </g>
      );
    case "foxmail":
      return (
        <g>
          <rect x="2" y="2" width="20" height="20" rx="5" fill="#1d6de8" />
          <path d="M6.5 7.2h11v2.6H9.6v2.1h6.3v2.5H9.6V17H6.5V7.2Z" fill="#ffffff" />
          <circle cx="17.8" cy="15.8" r="2.1" fill="#ff9f1c" />
        </g>
      );
    case "netease163":
      return (
        <g>
          <rect x="2" y="2" width="20" height="20" rx="5" fill="#d92b2b" />
          <rect x="4.5" y="6.2" width="15" height="11.6" rx="1.8" fill="#ffffff" />
          <path
            d="m5.5 7.5 6.5 5 6.5-5"
            stroke="#d92b2b"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <text
            x="12"
            y="16.2"
            textAnchor="middle"
            fontSize="5.4"
            fontWeight="800"
            fill="#d92b2b"
            fontFamily="system-ui, sans-serif"
          >
            163
          </text>
        </g>
      );
    case "netease126":
      return (
        <g>
          <rect x="2" y="2" width="20" height="20" rx="5" fill="#0d9488" />
          <rect x="4.5" y="6.2" width="15" height="11.6" rx="1.8" fill="#ffffff" />
          <path
            d="m5.5 7.5 6.5 5 6.5-5"
            stroke="#0d9488"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <text
            x="12"
            y="16.2"
            textAnchor="middle"
            fontSize="5.4"
            fontWeight="800"
            fill="#0d9488"
            fontFamily="system-ui, sans-serif"
          >
            126
          </text>
        </g>
      );
    case "yeah":
      return (
        <g>
          <rect x="2" y="2" width="20" height="20" rx="5" fill="#c026d3" />
          <path
            d="M7 7.5 12 13l5-5.5M12 13v4.5"
            stroke="#ffffff"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      );
    case "icloud":
      return (
        <g>
          <path
            d="M7.2 18.2h10.2a4 4 0 0 0 .7-7.9A5.4 5.4 0 0 0 7.6 8.8 3.6 3.6 0 0 0 7.2 18.2Z"
            fill="#2b95f6"
          />
          <rect x="7.8" y="10.8" width="8.4" height="5.3" rx="1" fill="#ffffff" />
          <path
            d="m8.4 11.4 3.6 2.5 3.6-2.5"
            stroke="#2b95f6"
            strokeWidth="1.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      );
    case "yahoo":
      return (
        <g>
          <rect x="2" y="2" width="20" height="20" rx="5" fill="#6001d2" />
          <path
            d="M6.2 8.2 9.7 13.8l3.5-5.6M9.7 13.8V17"
            stroke="#ffffff"
            strokeWidth="2.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <line x1="16.4" y1="7.6" x2="15.8" y2="12.6" stroke="#ffffff" strokeWidth="2.2" strokeLinecap="round" />
          <circle cx="15.7" cy="15.7" r="1.2" fill="#ffffff" />
        </g>
      );
    case "proton":
      return (
        <g>
          <rect x="2" y="4.5" width="20" height="15" rx="3" fill="#6d4aff" />
          <path d="M2 8.2 10.6 15a2.2 2.2 0 0 0 2.8 0L22 8.2" fill="#8b6eff" />
          <path
            d="M4 6.5 12 13l8-6.5"
            stroke="#ffffff"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      );
    case "sina":
      return (
        <g>
          <rect x="2" y="4.5" width="20" height="15" rx="3" fill="#e6162d" />
          <path
            d="m3.5 6.5 8.5 6.2 8.5-6.2"
            stroke="#ffffff"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="17.5" cy="15.2" r="2.6" fill="#ffbe00" />
        </g>
      );
    case "aliyun":
      return (
        <g>
          <rect x="2" y="2" width="20" height="20" rx="5" fill="#ff6a00" />
          <path
            d="M8.5 7.5H6a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h2.5M15.5 7.5H18a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-2.5M9.5 12h5"
            stroke="#ffffff"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      );
    case "sohu":
      return (
        <g>
          <rect x="2" y="2" width="20" height="20" rx="5" fill="#f59e0b" />
          <path
            d="M15.5 8.6c-.8-.9-2.2-1.2-3.5-1.2-1.9 0-3.2.8-3.2 2.2 0 1.4 1.3 1.9 3.3 2.3 2.1.4 3.6 1 3.6 2.6 0 1.7-1.6 2.6-3.7 2.6-1.7 0-3.1-.5-4-1.4"
            stroke="#1f2937"
            strokeWidth="2.3"
            strokeLinecap="round"
          />
        </g>
      );
    case "mail139":
      return (
        <g>
          <rect x="2" y="2" width="20" height="20" rx="5" fill="#0085d0" />
          <text
            x="12"
            y="14.6"
            textAnchor="middle"
            fontSize="7.8"
            fontWeight="800"
            fill="#ffffff"
            fontFamily="system-ui, sans-serif"
          >
            139
          </text>
          <rect x="5" y="16.4" width="14" height="1.8" rx="0.9" fill="#8cc63f" />
        </g>
      );
    case "mail189":
      return (
        <g>
          <rect x="2" y="2" width="20" height="20" rx="5" fill="#005bac" />
          <text
            x="12"
            y="14.6"
            textAnchor="middle"
            fontSize="7.8"
            fontWeight="800"
            fill="#ffffff"
            fontFamily="system-ui, sans-serif"
          >
            189
          </text>
          <rect x="5" y="16.4" width="14" height="1.8" rx="0.9" fill="#38bdf8" />
        </g>
      );
    case "fastmail":
      return (
        <g>
          <rect x="2" y="4.5" width="20" height="15" rx="3" fill="#23417f" />
          <path d="M2 7.5 12 14l10-6.5v9.5a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7.5Z" fill="#3558a2" />
          <path d="M2 7.5 12 14l10-6.5" stroke="#f5b841" strokeWidth="2" strokeLinejoin="round" />
        </g>
      );
    case "zoho":
      return (
        <g>
          <rect x="2.5" y="6.5" width="9" height="9" rx="1.6" fill="#e42527" />
          <rect x="12.5" y="6.5" width="9" height="9" rx="1.6" fill="#089949" />
          <rect x="6.5" y="9" width="11" height="8.5" rx="1.6" fill="#226db4" />
          <path d="m7.5 10.5 4.5 3.3 4.5-3.3" stroke="#f9b21d" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      );
    case "yandex":
      return (
        <g>
          <rect x="2" y="2" width="20" height="20" rx="5" fill="#fc3f1d" />
          <path
            d="M14.8 17.5V6.5h-2.1c-2.2 0-3.5 1.2-3.5 3.1 0 1.6.9 2.6 2.5 3l-3 4.9h2.4l2.7-4.5h-.9c-.9 0-1.5-.6-1.5-1.5V8.6c0-.2.1-.3.3-.3h.9v9.2h2.2Z"
            fill="#ffffff"
          />
        </g>
      );
    case "gmx":
      return (
        <g>
          <rect x="2" y="2" width="20" height="20" rx="5" fill="#1c449b" />
          <text
            x="12"
            y="14.5"
            textAnchor="middle"
            fontSize="6.8"
            fontWeight="800"
            fill="#ffffff"
            fontFamily="system-ui, sans-serif"
          >
            GMX
          </text>
        </g>
      );
    case "aol":
      return (
        <g>
          <rect x="2" y="2" width="20" height="20" rx="5" fill="#111827" />
          <text
            x="11.2"
            y="14.6"
            textAnchor="middle"
            fontSize="7.4"
            fontWeight="800"
            fill="#ffffff"
            fontFamily="system-ui, sans-serif"
          >
            Aol
          </text>
          <circle cx="18.2" cy="14" r="1.2" fill="#3b82f6" />
        </g>
      );
    case "mailru":
      return (
        <g>
          <rect x="2" y="2" width="20" height="20" rx="5" fill="#005ff9" />
          <circle cx="12" cy="12" r="3.2" stroke="#ff9e00" strokeWidth="1.9" />
          <path
            d="M15.2 9.2v4a1.8 1.8 0 0 0 3.6 0V12a6.8 6.8 0 1 0-3.3 5.8"
            stroke="#ff9e00"
            strokeWidth="1.9"
            strokeLinecap="round"
          />
        </g>
      );
    case "imap":
      return (
        <g stroke="#6254c5" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
          <rect x="2" y="5" width="20" height="14" rx="3" />
          <path d="m3 7 9 6 9-6" />
        </g>
      );
    case "cloudflare":
      return (
        <g>
          <path
            d="M17.2 17.5H6.8a3.2 3.2 0 0 1-.4-6.4 4.7 4.7 0 0 1 8.8-1.6 3.5 3.5 0 0 1 2 8Z"
            fill="#f38020"
          />
          <path
            d="M16.9 12.1a2.6 2.6 0 0 1 2.5 2.7 2.5 2.5 0 0 1-2.5 2.7h-2.1"
            fill="#faad3f"
          />
        </g>
      );
    case "forward":
      return (
        <g stroke="#d97706" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 18v-2a6 6 0 0 1 6-6h10m-5-5 5 5-5 5" />
        </g>
      );
  }
}

export function ProviderIcon({
  provider,
  email,
  className,
}: {
  provider: string;
  email?: string;
  className?: string;
}) {
  const brand = detectMailBrand(provider, email);
  return (
    <span
      className={cn(
        "inline-flex size-8 shrink-0 items-center justify-center rounded-[9px] border border-line bg-white",
        className,
      )}
      aria-hidden
    >
      <svg width="68%" height="68%" viewBox="0 0 24 24" fill="none">
        {renderBrandSvg(brand)}
      </svg>
    </span>
  );
}
