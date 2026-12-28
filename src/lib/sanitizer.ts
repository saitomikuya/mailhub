import sanitizeHtml from "sanitize-html";

export interface SanitizeOptions {
  blockRemoteImages?: boolean;
  cidMap?: Record<string, string>;
}

const ALLOWED_TAGS = [
  "a",
  "abbr",
  "address",
  "b",
  "blockquote",
  "br",
  "caption",
  "center",
  "cite",
  "code",
  "col",
  "colgroup",
  "dd",
  "del",
  "div",
  "dl",
  "dt",
  "em",
  "font",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "i",
  "img",
  "ins",
  "li",
  "mark",
  "ol",
  "p",
  "pre",
  "q",
  "s",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "u",
  "ul",
];

const SAFE_CSS_PROP = {
  color: [/^#[0-9a-fA-F]{3,8}$/, /^rgb\(/i, /^rgba\(/i, /^[a-z]+$/i],
  "background-color": [/^#[0-9a-fA-F]{3,8}$/, /^rgb\(/i, /^rgba\(/i, /^[a-z]+$/i],
  background: [/^#[0-9a-fA-F]{3,8}$/, /^rgb\(/i, /^rgba\(/i, /^transparent$/i, /^[a-z]+$/i],
  "font-size": [/^\d+(\.\d+)?(px|em|rem|pt|%)$/i],
  "font-weight": [/^(normal|bold|bolder|lighter|[1-9]\d{2})$/i],
  "font-style": [/^(normal|italic|oblique)$/i],
  "font-family": [/^[a-zA-Z0-9 ,"'_\-]+$/],
  "line-height": [/^\d+(\.\d+)?(px|em|rem|pt|%)?$/i],
  "letter-spacing": [/^-?\d+(\.\d+)?(px|em|rem|pt)$/i],
  "text-align": [/^(left|right|center|justify)$/i],
  "text-decoration": [/^(none|underline|line-through|overline)$/i],
  "text-transform": [/^(none|uppercase|lowercase|capitalize)$/i],
  "vertical-align": [/^(top|middle|bottom|baseline|sub|super)$/i],
  padding: [/^[0-9.pxemrt% \-]+$/i],
  "padding-top": [/^\d+(\.\d+)?(px|em|rem|pt|%)$/i],
  "padding-right": [/^\d+(\.\d+)?(px|em|rem|pt|%)$/i],
  "padding-bottom": [/^\d+(\.\d+)?(px|em|rem|pt|%)$/i],
  "padding-left": [/^\d+(\.\d+)?(px|em|rem|pt|%)$/i],
  margin: [/^[0-9.pxemrt% auto\-]+$/i],
  "margin-top": [/^(auto|-?\d+(\.\d+)?(px|em|rem|pt|%))$/i],
  "margin-right": [/^(auto|-?\d+(\.\d+)?(px|em|rem|pt|%))$/i],
  "margin-bottom": [/^(auto|-?\d+(\.\d+)?(px|em|rem|pt|%))$/i],
  "margin-left": [/^(auto|-?\d+(\.\d+)?(px|em|rem|pt|%))$/i],
  border: [/^[0-9a-zA-Z#(),. \-]+$/i],
  "border-top": [/^[0-9a-zA-Z#(),. \-]+$/i],
  "border-right": [/^[0-9a-zA-Z#(),. \-]+$/i],
  "border-bottom": [/^[0-9a-zA-Z#(),. \-]+$/i],
  "border-left": [/^[0-9a-zA-Z#(),. \-]+$/i],
  "border-radius": [/^[0-9.pxem% ]+$/i],
  "border-collapse": [/^(collapse|separate)$/i],
  "border-spacing": [/^[0-9.pxem ]+$/i],
  width: [/^(auto|\d+(\.\d+)?(px|em|rem|pt|%))$/i],
  "max-width": [/^(none|\d+(\.\d+)?(px|em|rem|pt|%))$/i],
  "min-width": [/^\d+(\.\d+)?(px|em|rem|pt|%)$/i],
  height: [/^(auto|\d+(\.\d+)?(px|em|rem|pt|%))$/i],
  "max-height": [/^(none|\d+(\.\d+)?(px|em|rem|pt|%))$/i],
  "min-height": [/^\d+(\.\d+)?(px|em|rem|pt|%)$/i],
  display: [/^(block|inline|inline-block|flex|inline-flex|grid|table|table-row|table-cell|none)$/i],
  "justify-content": [/^(flex-start|flex-end|center|space-between|space-around|space-evenly|start|end)$/i],
  "align-items": [/^(stretch|flex-start|flex-end|center|baseline|start|end)$/i],
  gap: [/^[0-9.pxemrem% ]+$/i],
  flex: [/^[0-9a-zA-Z.% \-]+$/i],
  "flex-direction": [/^(row|row-reverse|column|column-reverse)$/i],
  "white-space": [/^(normal|nowrap|pre|pre-wrap|pre-line)$/i],
  "word-break": [/^(normal|break-all|break-word|keep-all)$/i],
  "overflow-wrap": [/^(normal|break-word|anywhere)$/i],
  "box-sizing": [/^(border-box|content-box)$/i],
  opacity: [/^(0(\.\d+)?|1(\.0+)?)$/],
};

const MAX_CSS_LENGTH = 65_536;
const UNSAFE_CSS_DECL_RE =
  /(?:url\s*\(|image-set\s*\(|expression\s*\(|javascript\s*:|vbscript\s*:|-moz-binding|behavior\s*:|position\s*:\s*fixed)/i;

function sanitizeClassAttr(raw?: string): string {
  if (!raw) return "";
  return raw
    .replace(/[^a-zA-Z0-9 _-]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function sanitizeIdAttr(raw?: string): string {
  if (!raw) return "";
  return raw.replace(/[^a-zA-Z0-9_-]/g, "").trim();
}

function applySafeClassAndId(attribs: Record<string, string>): Record<string, string> {
  const next = { ...attribs };
  if ("class" in next) {
    const clean = sanitizeClassAttr(next.class);
    if (clean) next.class = clean;
    else delete next.class;
  }
  if ("id" in next) {
    const clean = sanitizeIdAttr(next.id);
    if (clean) next.id = clean;
    else delete next.id;
  }
  return next;
}

export function sanitizeCssText(rawCss: string): string {
  if (!rawCss) return "";
  let css = rawCss.slice(0, MAX_CSS_LENGTH);
  css = css.replace(/\/\*[\s\S]*?\*\//g, "");
  css = css.replace(/<\/style\b[^>]*>/gi, "").replace(/</g, "");
  css = css.replace(/@(?:import|charset|namespace)\b[^;{}]*;?/gi, "");
  css = css.replace(/@font-face\s*\{[^}]*\}/gi, "");
  css = css.replace(/\{([^{}]*)\}/g, (_match, decls: string) => {
    const safeDecls = decls
      .split(";")
      .map((d) => d.trim())
      .filter((d) => d && !UNSAFE_CSS_DECL_RE.test(d));
    return `{${safeDecls.join(";")}}`;
  });
  return css.replace(/\s+/g, " ").trim();
}

function stripCidAngle(cid: string): string {
  return cid.replace(/^<|>$/g, "").trim().toLowerCase();
}

export function sanitizeEmailHtml(html: string, options: SanitizeOptions = {}): string {
  if (!html) return "";

  const cidMapNormalized = new Map<string, string>();
  if (options.cidMap) {
    for (const [k, v] of Object.entries(options.cidMap)) {
      cidMapNormalized.set(stripCidAngle(k), v);
    }
  }

  // Extract safe CSS blocks before sanitize-html discards <style> tags.
  const cssParts: string[] = [];
  const htmlWithoutStyles = html.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_m, css: string) => {
    const safe = sanitizeCssText(css);
    if (safe) cssParts.push(safe);
    return "";
  });
  const combinedCss = sanitizeCssText(cssParts.join("\n"));

  // Preserve <body> class so modern templates (e.g. Apple Emotion CSS) keep their root styles.
  let bodyClass = "";
  const bodyMatch = htmlWithoutStyles.match(/<body\b([^>]*)>/i);
  if (bodyMatch?.[1]) {
    const classMatch = bodyMatch[1].match(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    bodyClass = sanitizeClassAttr(classMatch?.[1] ?? classMatch?.[2] ?? classMatch?.[3]);
  }

  const sanitized = sanitizeHtml(htmlWithoutStyles, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: {
      "*": ["class", "id", "style", "align", "valign", "dir", "lang"],
      a: ["href", "title", "target", "rel", "class", "id", "style"],
      img: ["src", "alt", "title", "width", "height", "class", "id", "style", "data-blocked-src"],
      table: [
        "border",
        "cellpadding",
        "cellspacing",
        "width",
        "height",
        "bgcolor",
        "align",
        "role",
        "class",
        "id",
        "style",
      ],
      td: ["colspan", "rowspan", "width", "height", "bgcolor", "align", "valign", "class", "id", "style"],
      th: ["colspan", "rowspan", "width", "height", "bgcolor", "align", "valign", "class", "id", "style"],
      col: ["span", "width", "class", "id", "style"],
      font: ["color", "size", "face", "class", "id"],
    },
    allowedStyles: {
      "*": SAFE_CSS_PROP,
    },
    allowedSchemes: ["http", "https", "mailto", "cid", "data"],
    allowedSchemesByTag: {
      a: ["http", "https", "mailto"],
      img: ["http", "https", "cid", "data"],
    },
    disallowedTagsMode: "discard",
    nonTextTags: ["script", "style", "textarea", "option", "noscript", "iframe", "object", "embed", "svg"],
    transformTags: {
      "*": (tagName, attribs) => ({
        tagName,
        attribs: applySafeClassAndId(attribs),
      }),
      a: (_tagName, rawAttribs) => {
        const attribs = applySafeClassAndId(rawAttribs);
        const href = (attribs.href ?? "").trim();
        if (/^\s*javascript:/i.test(href) || /^\s*vbscript:/i.test(href) || /^\s*data:/i.test(href)) {
          delete attribs.href;
        }
        return {
          tagName: "a",
          attribs: {
            ...attribs,
            target: "_blank",
            rel: "noopener noreferrer nofollow",
          },
        };
      },
      img: (_tagName, rawAttribs) => {
        const attribs = applySafeClassAndId(rawAttribs);
        const rawSrc = (attribs.src ?? "").trim();
        if (/^cid:/i.test(rawSrc)) {
          const cid = stripCidAngle(rawSrc.slice(4));
          const resolved = cidMapNormalized.get(cid);
          if (resolved) {
            return { tagName: "img", attribs: { ...attribs, src: resolved } };
          }
          return { tagName: "img", attribs };
        }
        if (/^data:image\//i.test(rawSrc)) {
          return { tagName: "img", attribs };
        }
        if (options.blockRemoteImages && /^https?:\/\//i.test(rawSrc)) {
          const nextAttribs = { ...attribs };
          delete nextAttribs.src;
          nextAttribs["data-blocked-src"] = rawSrc;
          if (!nextAttribs.alt) nextAttribs.alt = "远程图片已隐藏";
          return { tagName: "img", attribs: nextAttribs };
        }
        if (/^https?:\/\//i.test(rawSrc)) {
          return { tagName: "img", attribs };
        }
        const safe = { ...attribs };
        delete safe.src;
        return { tagName: "img", attribs: safe };
      },
    },
  });

  const wrapped = bodyClass ? `<div class="${bodyClass}">${sanitized}</div>` : sanitized;
  return combinedCss ? `<style>${combinedCss}</style>${wrapped}` : wrapped;
}

export function buildSandboxedEmailDocument(
  sanitizedHtml: string,
  textFallback: string,
): string {
  const bodyContent = sanitizedHtml.trim()
    ? sanitizedHtml
    : `<pre style="white-space:pre-wrap;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;line-height:1.6;color:#1e293b;margin:0;">${escapeHtml(
        textFallback || "(无正文内容)",
      )}</pre>`;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="referrer" content="no-referrer" />
  <style>
    html, body {
      margin: 0;
      padding: 16px;
      background: #ffffff;
      color: #0f172a;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: 14px;
      line-height: 1.6;
      overflow-wrap: break-word;
      word-break: break-word;
    }
    img { max-width: 100%; height: auto; }
    table { max-width: 100%; }
    a { color: #2563eb; }
    img[data-blocked-src] {
      display: inline-block;
      padding: 4px 8px;
      border: 1px dashed #cbd5e1;
      border-radius: 6px;
      font-size: 12px;
      color: #64748b;
      background: #f8fafc;
    }
  </style>
</head>
<body>${bodyContent}</body>
</html>`;
}

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function stripHtmlToText(html: string): string {
  if (!html) return "";
  // Preserve word boundaries across block/table/line-break tags before stripping HTML
  const spaced = html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|tr|td|th|li|h[1-6]|blockquote|section|article|header|footer)>/gi, " ")
    .replace(/<(?:p|div|tr|td|th|li|h[1-6]|blockquote|section|article|header|footer)\b[^>]*>/gi, " ");
  return sanitizeHtml(spaced, { allowedTags: [], allowedAttributes: {} })
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function cleanSnippet(input: string, subject?: string): string {
  if (!input) return "";
  let cleaned = input
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<!\[[^\]]*\](?:-->|>)/g, " ")
    .replace(/<!--|-->/g, " ")
    .replace(/\[\s*(?:image|cid|图片)\s*:[^\]]*\]/gi, " ")
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\u034F\uFEFF\u00AD]+/g, "")
    .replace(/<https?:\/\/[^>\s]+>/gi, " ")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/[—–\-=_*~#]{4,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const trimmedSubject = subject?.trim();
  if (trimmedSubject && cleaned.length > trimmedSubject.length) {
    const lowerClean = cleaned.toLowerCase();
    const lowerSubj = trimmedSubject.toLowerCase();
    if (lowerClean.startsWith(lowerSubj)) {
      const rest = cleaned.slice(trimmedSubject.length).replace(/^[\s:：\-—–·|、,，]+/, "").trim();
      if (rest.length >= 6) {
        cleaned = rest;
      }
    }
  }

  return cleaned.slice(0, 200);
}

export function makeSnippet(text: string, html: string, subject?: string): string {
  return cleanSnippet(text.trim() || stripHtmlToText(html), subject);
}
