export const IMAP_PRESETS = {
  gmail: { label: "Gmail", host: "imap.gmail.com", domains: ["gmail.com", "googlemail.com"] },
  outlook: {
    label: "Outlook",
    host: "outlook.office365.com",
    domains: ["outlook.com", "hotmail.com", "live.com", "msn.com", "outlook.cn"],
  },
  qq: { label: "QQ 邮箱", host: "imap.qq.com", domains: ["qq.com", "vip.qq.com", "foxmail.com"] },
  netease: { label: "163 邮箱", host: "imap.163.com", domains: ["163.com", "vip.163.com"] },
  netease126: { label: "126 邮箱", host: "imap.126.com", domains: ["126.com", "vip.126.com"] },
  yeah: { label: "Yeah 邮箱", host: "imap.yeah.net", domains: ["yeah.net"] },
  icloud: {
    label: "iCloud 邮箱",
    host: "imap.mail.me.com",
    domains: ["icloud.com", "me.com", "mac.com"],
  },
  yahoo: {
    label: "Yahoo 邮箱",
    host: "imap.mail.yahoo.com",
    domains: [
      "yahoo.com",
      "yahoo.co.jp",
      "yahoo.com.hk",
      "yahoo.com.tw",
      "ymail.com",
      "rocketmail.com",
    ],
  },
  sina: {
    label: "新浪邮箱",
    host: "imap.sina.com",
    domains: ["sina.com", "sina.cn", "vip.sina.com"],
  },
  aliyun: { label: "阿里邮箱", host: "imap.aliyun.com", domains: ["aliyun.com"] },
  sohu: { label: "搜狐邮箱", host: "imap.sohu.com", domains: ["sohu.com"] },
  mail139: { label: "139 邮箱", host: "imap.139.com", domains: ["139.com"] },
  mail189: { label: "189 邮箱", host: "imap.189.cn", domains: ["189.cn"] },
  fastmail: {
    label: "Fastmail",
    host: "imap.fastmail.com",
    domains: ["fastmail.com", "fastmail.fm", "fastmail.cn"],
  },
  zoho: {
    label: "Zoho Mail",
    host: "imap.zoho.com",
    domains: ["zoho.com", "zohomail.com", "zoho.com.cn"],
  },
  yandex: {
    label: "Yandex Mail",
    host: "imap.yandex.com",
    domains: ["yandex.com", "yandex.ru", "ya.ru"],
  },
  gmx: { label: "GMX Mail", host: "imap.gmx.com", domains: ["gmx.com", "gmx.de", "gmx.net"] },
  aol: { label: "AOL Mail", host: "imap.aol.com", domains: ["aol.com"] },
  mailru: {
    label: "Mail.ru",
    host: "imap.mail.ru",
    domains: ["mail.ru", "bk.ru", "inbox.ru", "list.ru"],
  },
} as const;
export type PresetKey = keyof typeof IMAP_PRESETS;

export function inferProvider(email: string) {
  const domain = email.trim().toLowerCase().split("@")[1];
  return (Object.keys(IMAP_PRESETS) as PresetKey[]).find((key) =>
    IMAP_PRESETS[key].domains.some((d) => d === domain),
  );
}

// A CSV password or group name may contain commas or an escaped double quote.
function csvFields(line: string, number: number) {
  const fields: string[] = [];
  let value = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"' && quoted && line[i + 1] === '"') {
      value += '"';
      i++;
    } else if (c === '"') quoted = !quoted;
    else if (c === "," && !quoted) {
      fields.push(value.trim());
      value = "";
    } else value += c;
  }
  fields.push(value.trim());
  if (quoted || fields.length < 2 || fields.length > 4) {
    throw new Error("第 " + number + " 行格式错误，请检查引号和分隔符");
  }
  return fields;
}

export function parseImportText(raw: string): unknown[] {
  const src = raw.trim();
  if (!src) throw new Error("请先粘贴邮箱数据");
  if (src.startsWith("[") || src.startsWith("{")) {
    let json: unknown;
    try {
      json = JSON.parse(src);
    } catch {
      throw new Error("JSON 格式错误，请检查括号、双引号和逗号");
    }
    if (Array.isArray(json)) return json;
    return [json];
  }
  const rows: unknown[] = [];
  for (const [idx, line] of src.split(/\r?\n/).entries()) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const [email, password, host, groupName] = csvFields(line, idx + 1);
    if (!rows.length && /^(email|邮箱|邮箱地址)$/i.test(email)) continue;
    rows.push({ email, password, host: host || undefined, groupName: groupName || undefined });
  }
  return rows;
}

// Analyze the whole submission before it is split into network batches.
export function duplicateImportRows(items: unknown[]) {
  const seen = new Map<string, number>();
  const duplicates = new Map<number, { email: string; first: number }>();
  items.forEach((row, i) => {
    const item = row as { email?: unknown; provider?: unknown } | null;
    if (typeof item?.email !== "string" || !item.email.trim()) return;
    const email = item.email.trim().toLowerCase();
    const key = String(item.provider ?? "imap") + ":" + email;
    const first = seen.get(key);
    if (first === undefined) seen.set(key, i);
    else duplicates.set(i, { email, first });
  });
  return duplicates;
}
