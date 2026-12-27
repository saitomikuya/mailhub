export const IMAP_PRESETS = {
  gmail: { label: "Gmail", host: "imap.gmail.com", domains: ["gmail.com", "googlemail.com"] },
  outlook: {
    label: "Outlook",
    host: "outlook.office365.com",
    domains: ["outlook.com", "hotmail.com", "live.com", "msn.com", "outlook.cn"],
  },
  qq: { label: "QQ 邮箱", host: "imap.qq.com", domains: ["qq.com", "foxmail.com"] },
  netease: { label: "163 邮箱", host: "imap.163.com", domains: ["163.com"] },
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
