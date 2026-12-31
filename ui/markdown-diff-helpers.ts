// Pure, DOM-free helpers for rendered Markdown diffs (Inline & Split).
// Kept React-free so Vitest can test parsing, sanitization, style-change
// detection, list/task diffing, and removed-block grouping directly in Node.
import { Lexer, type Token, type Tokens } from "marked";
import { tokenizeInline, type DiffBlock } from "../src/md-diff";

/** 1-char placeholder inside flattened inline strings for an inline image. */
export const IMAGE_PLACEHOLDER = "\uFFFC";

export type WhitelistedHtmlTag = "kbd" | "sup" | "sub" | "mark";
export type FormatFlag = "bold" | "italic" | "code" | "strike" | WhitelistedHtmlTag;

export interface InlineStyle {
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  strike?: boolean;
  kbd?: boolean;
  sup?: boolean;
  sub?: boolean;
  mark?: boolean;
  href?: string;
  linkTitle?: string;
}

export interface InlineImageData {
  src: string;
  rawHref: string;
  alt: string;
  title?: string;
}

export interface StyledRun {
  text: string;
  style: InlineStyle;
  image?: InlineImageData;
}

export type StyleChange =
  | { kind: "format-added"; flag: FormatFlag }
  | { kind: "format-removed"; flag: FormatFlag }
  | { kind: "link-added"; newHref: string }
  | { kind: "link-removed"; oldHref: string }
  | { kind: "link-changed"; oldHref: string; newHref: string };

export interface AlignedEqualRun {
  text: string;
  oldStyle: InlineStyle;
  newStyle: InlineStyle;
  oldImage?: InlineImageData;
  newImage?: InlineImageData;
  changes: StyleChange[];
  imageChanged: boolean;
}

export type CalloutType = "NOTE" | "TIP" | "IMPORTANT" | "WARNING" | "CAUTION";

const MAX_HREF_LENGTH = 4096;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
const ALLOWED_EXTERNAL_SCHEME_RE = /^(?:https?:\/\/|mailto:)/i;
const FILE_LINE_REF_RE = /^[^/\\:?#]+\.[^/\\:?#]+:\d+(?::\d+)?$/;
const HTML_ENTITY_RE = /&(?:#\d+|#x[0-9a-f]+);?|&[a-z]+;/i;

/**
 * Allows fragment links (`#sec`), external `http(s):` / `mailto:`, and relative
 * paths (`./spec.md`, `docs/a.md`, `plan.md:12`), while blocking `javascript:`,
 * `data:`, `vbscript:`, leading `/` / `//`, HTML entity scheme smuggling, and
 * control-character smuggling.
 */
export function sanitizeLinkHref(rawHref: string | null | undefined): string | undefined {
  if (typeof rawHref !== "string") return undefined;
  const href = rawHref.trim();
  if (!href || href.length > MAX_HREF_LENGTH) return undefined;
  if (CONTROL_CHARS_RE.test(href)) return undefined;
  if (href.startsWith("#")) return href;
  if (href.startsWith("/") || href.startsWith("\\")) return undefined;

  // Check if a URL scheme (or HTML-entity-encoded scheme) precedes the first delimiter.
  // Do not split on `#` that belongs to a numeric HTML entity (`&#...`).
  const firstDelimiter = href.search(/[/?]|(?<!&)#/);
  const schemePrefix = firstDelimiter >= 0 ? href.slice(0, firstDelimiter) : href;
  const colonIdx = schemePrefix.indexOf(":");
  const beforeColon = colonIdx >= 0 ? schemePrefix.slice(0, colonIdx) : schemePrefix;
  if (HTML_ENTITY_RE.test(beforeColon)) return undefined;

  if (FILE_LINE_REF_RE.test(href)) return href;

  if (colonIdx >= 0) {
    return ALLOWED_EXTERNAL_SCHEME_RE.test(href) ? href : undefined;
  }
  if (SCHEME_RE.test(href)) {
    return ALLOWED_EXTERNAL_SCHEME_RE.test(href) ? href : undefined;
  }
  return href;
}

export function classifyHref(href: string): "fragment" | "external" | "relative" {
  if (href.startsWith("#")) return "fragment";
  if (ALLOWED_EXTERNAL_SCHEME_RE.test(href)) return "external";
  return "relative";
}

/**
 * Resolves an image `src` safely: permits `http(s):`, origin-relative `/...`,
 * and relative paths resolved against `assetBaseUrl`; rejects `javascript:`,
 * `data:`, `vbscript:`, protocol-relative `//`, and `..` path traversal.
 */
export function resolveImageSrc(
  rawSrc: string | null | undefined,
  assetBaseUrl: string | null,
  origin: string | undefined = typeof globalThis.location !== "undefined"
    ? globalThis.location.origin
    : undefined,
): string | null {
  if (typeof rawSrc !== "string") return null;
  const src = rawSrc.trim();
  if (!src || src.length > MAX_HREF_LENGTH || CONTROL_CHARS_RE.test(src)) return null;
  if (src.startsWith("//")) return null;
  if (/^https?:\/\//i.test(src)) return src;
  if (SCHEME_RE.test(src)) return null;
  if (src.startsWith("/")) return src;
  const normalized = src.replace(/\\/g, "/");
  if (normalized.startsWith("/")) return null;
  const clean = normalized.replace(/^\.\//, "");
  if (!clean || clean.split("/").some((segment) => segment === "..")) return null;
  if (!assetBaseUrl) return normalized;

  const absolute =
    assetBaseUrl.startsWith("/") && !assetBaseUrl.startsWith("//") && origin
      ? new URL(assetBaseUrl, origin).href
      : assetBaseUrl;
  const base = absolute.replace(/\/+$/, "");
  return `${base}/${clean.split("/").map(encodeURIComponent).join("/")}`;
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00A0",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  copy: "\u00A9",
};

export function decodeHtmlEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(
    /&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi,
    (match, dec?: string, hex?: string, name?: string) => {
      if (dec) {
        const code = Number.parseInt(dec, 10);
        return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      }
      if (hex) {
        const code = Number.parseInt(hex, 16);
        return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      }
      if (name) {
        const mapped = NAMED_ENTITIES[name.toLowerCase()];
        if (mapped !== undefined) return mapped;
      }
      return match;
    },
  );
}

const HTML_COMMENT_RE = /^<!--[\s\S]*?-->$/;
const HTML_BR_RE = /^<br(?:\s[^<>]*)?\/?>$/i;
const HTML_OPEN_TAG_RE = /^<(kbd|sup|sub|mark)(?:\s[^<>]*)?>$/i;
const HTML_CLOSE_TAG_RE = /^<\/(kbd|sup|sub|mark)\s*>$/i;
const HTML_INLINE_PAIR_RE = /^<(kbd|sup|sub|mark)(?:\s[^<>]*)?>([^<>]*)<\/\1\s*>$/i;

function applyTagStack(base: InlineStyle, stack: readonly WhitelistedHtmlTag[]): InlineStyle {
  if (stack.length === 0) return base;
  const next: InlineStyle = { ...base };
  for (const tag of stack) next[tag] = true;
  return next;
}

/**
 * Flattens already-lexed marked inline tokens into styled runs.
 * Supports safe whitelisted inline HTML (`<kbd>`, `<br>`, `<sup>`, `<sub>`, `<mark>`)
 * and inline images without ever using `dangerouslySetInnerHTML`.
 * Returns `null` only when unsupported raw HTML is encountered.
 */
export function flattenInlineTokens(
  tokens: readonly Token[],
  assetBaseUrl: string | null = null,
): StyledRun[] | null {
  const runs: StyledRun[] = [];

  const walk = (items: readonly Token[], baseStyle: InlineStyle): boolean => {
    const tagStack: WhitelistedHtmlTag[] = [];

    for (const token of items) {
      const style = applyTagStack(baseStyle, tagStack);
      switch (token.type) {
        case "text": {
          const textTok = token as Tokens.Text;
          if (textTok.tokens && textTok.tokens.length > 0) {
            if (!walk(textTok.tokens, style)) return false;
          } else {
            const decoded = decodeHtmlEntities(textTok.text);
            if (decoded) runs.push({ text: decoded, style });
          }
          break;
        }
        case "escape": {
          const text = (token as Tokens.Escape).text;
          if (text) runs.push({ text, style });
          break;
        }
        case "codespan": {
          const text = decodeHtmlEntities((token as Tokens.Codespan).text);
          runs.push({ text, style: { ...style, code: true } });
          break;
        }
        case "strong":
          if (!walk((token as Tokens.Strong).tokens ?? [], { ...style, bold: true })) return false;
          break;
        case "em":
          if (!walk((token as Tokens.Em).tokens ?? [], { ...style, italic: true })) return false;
          break;
        case "del":
          if (!walk((token as Tokens.Del).tokens ?? [], { ...style, strike: true })) return false;
          break;
        case "link": {
          const link = token as Tokens.Link;
          const href = sanitizeLinkHref(link.href);
          const children =
            link.tokens && link.tokens.length > 0
              ? link.tokens
              : [{ type: "text", raw: link.text, text: link.text } as Tokens.Text];
          const nextStyle: InlineStyle = href
            ? { ...style, href, linkTitle: link.title || undefined }
            : style;
          if (!walk(children, nextStyle)) return false;
          break;
        }
        case "br":
          runs.push({ text: "\n", style });
          break;
        case "image": {
          const img = token as Tokens.Image;
          const resolved = resolveImageSrc(img.href, assetBaseUrl);
          if (resolved) {
            runs.push({
              text: IMAGE_PLACEHOLDER,
              style,
              image: {
                src: resolved,
                rawHref: img.href,
                alt: decodeHtmlEntities(img.text ?? ""),
                title: img.title || undefined,
              },
            });
          } else if (img.text) {
            runs.push({ text: decodeHtmlEntities(img.text), style });
          }
          break;
        }
        case "html": {
          const raw = (token.raw ?? "").trim();
          if (!raw || HTML_COMMENT_RE.test(raw)) break;
          if (HTML_BR_RE.test(raw)) {
            runs.push({ text: "\n", style });
            break;
          }
          const pair = HTML_INLINE_PAIR_RE.exec(raw);
          if (pair) {
            const tag = pair[1]!.toLowerCase() as WhitelistedHtmlTag;
            const inner = decodeHtmlEntities(pair[2] ?? "");
            if (inner) runs.push({ text: inner, style: { ...style, [tag]: true } });
            break;
          }
          const open = HTML_OPEN_TAG_RE.exec(raw);
          if (open) {
            tagStack.push(open[1]!.toLowerCase() as WhitelistedHtmlTag);
            break;
          }
          const close = HTML_CLOSE_TAG_RE.exec(raw);
          if (close) {
            const tag = close[1]!.toLowerCase() as WhitelistedHtmlTag;
            const idx = tagStack.lastIndexOf(tag);
            if (idx >= 0) tagStack.splice(idx, 1);
            break;
          }
          // Non-whitelisted HTML tag — fall back safely (never dangerouslySetInnerHTML).
          return false;
        }
        default: {
          const raw = (token as { text?: string; raw?: string }).text ?? token.raw ?? "";
          if (raw) runs.push({ text: decodeHtmlEntities(raw), style });
          break;
        }
      }
    }
    return true;
  };

  if (!walk(tokens, {})) return null;
  return runs;
}

export function sliceRuns(runs: readonly StyledRun[], start: number, length: number): StyledRun[] {
  if (length <= 0) return [];
  const end = start + length;
  const out: StyledRun[] = [];
  let pos = 0;
  for (const run of runs) {
    const runEnd = pos + run.text.length;
    if (runEnd > start && pos < end) {
      const from = Math.max(0, start - pos);
      const to = Math.min(run.text.length, end - pos);
      if (to > from) {
        out.push({
          text: run.text.slice(from, to),
          style: run.style,
          ...(run.image ? { image: run.image } : {}),
        });
      }
    }
    pos = runEnd;
    if (pos >= end) break;
  }
  return out;
}

const FORMAT_FLAGS: readonly FormatFlag[] = [
  "bold",
  "italic",
  "code",
  "strike",
  "kbd",
  "sup",
  "sub",
  "mark",
];

export function diffInlineStyles(oldStyle: InlineStyle, newStyle: InlineStyle): StyleChange[] {
  const changes: StyleChange[] = [];
  for (const flag of FORMAT_FLAGS) {
    const was = Boolean(oldStyle[flag]);
    const now = Boolean(newStyle[flag]);
    if (!was && now) changes.push({ kind: "format-added", flag });
    else if (was && !now) changes.push({ kind: "format-removed", flag });
  }
  const oldHref = oldStyle.href ?? "";
  const newHref = newStyle.href ?? "";
  if (oldHref !== newHref) {
    if (!oldHref && newHref) changes.push({ kind: "link-added", newHref });
    else if (oldHref && !newHref) changes.push({ kind: "link-removed", oldHref });
    else changes.push({ kind: "link-changed", oldHref, newHref });
  }
  return changes;
}

function sameImage(a?: InlineImageData, b?: InlineImageData): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.rawHref === b.rawHref && a.src === b.src && a.alt === b.alt;
}

/**
 * Aligns two equal-text `StyledRun` slices so formatting, link-URL, or image
 * differences within unchanged text can be surfaced with subtle cues + tooltips.
 */
export function alignEqualRunStyles(
  oldRuns: readonly StyledRun[],
  newRuns: readonly StyledRun[],
): AlignedEqualRun[] {
  const out: AlignedEqualRun[] = [];
  let oi = 0;
  let oo = 0;
  let ni = 0;
  let no = 0;

  while (oi < oldRuns.length && ni < newRuns.length) {
    const oldRun = oldRuns[oi]!;
    const newRun = newRuns[ni]!;
    const oldRem = oldRun.text.length - oo;
    const newRem = newRun.text.length - no;
    const step = Math.min(oldRem, newRem);
    if (step > 0) {
      const text = newRun.text.slice(no, no + step);
      const changes = diffInlineStyles(oldRun.style, newRun.style);
      const imageChanged = Boolean(
        (oldRun.image || newRun.image) && !sameImage(oldRun.image, newRun.image),
      );
      out.push({
        text,
        oldStyle: oldRun.style,
        newStyle: newRun.style,
        ...(oldRun.image ? { oldImage: oldRun.image } : {}),
        ...(newRun.image ? { newImage: newRun.image } : {}),
        changes,
        imageChanged,
      });
    }
    oo += step;
    no += step;
    if (oo >= oldRun.text.length) {
      oi += 1;
      oo = 0;
    }
    if (no >= newRun.text.length) {
      ni += 1;
      no = 0;
    }
  }
  return out;
}

export function primaryToken(markdown: string): Token | null {
  try {
    const tokens = Lexer.lex(markdown, { gfm: true });
    const meaningful = tokens.filter((tok) => tok.type !== "space" && tok.type !== "def");
    return meaningful.length === 1 ? meaningful[0]! : null;
  } catch {
    return null;
  }
}

export function extractLinkDefinitions(markdown: string): string {
  try {
    const tokens = Lexer.lex(markdown, { gfm: true });
    return tokens
      .filter((tok) => tok.type === "def")
      .map((tok) => tok.raw.replace(/\n+$/, ""))
      .filter(Boolean)
      .join("\n");
  } catch {
    return "";
  }
}

export function appendDefinitions(markdown: string, definitions: string): string {
  if (!definitions || !markdown.trim()) return markdown;
  return `${markdown}\n\n${definitions}`;
}

export function isStandaloneImageParagraph(token: Token | null): Tokens.Image | null {
  if (!token || token.type !== "paragraph") return null;
  const children = ((token as Tokens.Paragraph).tokens ?? []).filter(
    (tk) => !(tk.type === "text" && !(tk as Tokens.Text).text.trim()),
  );
  if (children.length === 1 && children[0]!.type === "image") {
    return children[0] as Tokens.Image;
  }
  return null;
}

const CALLOUT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]*\r?\n([\s\S]*)|[ \t]*$)/i;

export function parseCalloutBlockquote(
  quoteText: string,
): { calloutType: CalloutType; bodyMarkdown: string } | null {
  const trimmed = quoteText.replace(/^\r?\n+/, "");
  const match = CALLOUT_RE.exec(trimmed);
  if (!match) return null;
  return {
    calloutType: match[1]!.toUpperCase() as CalloutType,
    bodyMarkdown: (match[2] ?? "").replace(/^\r?\n+/, ""),
  };
}

export interface SplitListItem {
  leadInlineTokens: Token[] | null;
  nestedMarkdown: string;
  isLoose: boolean;
}

/**
 * Splits a `Tokens.ListItem` into its leading inline paragraph tokens and any
 * trailing child blocks (nested lists, additional loose paragraphs, code blocks,
 * blockquotes, tables) so child blocks can be diffed recursively.
 */
export function splitListItemTokens(item: Tokens.ListItem): SplitListItem {
  const tokens = item.tokens ?? [];
  if (tokens.length === 0) {
    return {
      leadInlineTokens: item.text
        ? [{ type: "text", raw: item.text, text: item.text } as Tokens.Text]
        : [],
      nestedMarkdown: "",
      isLoose: Boolean(item.loose),
    };
  }

  let firstIdx = 0;
  while (
    firstIdx < tokens.length &&
    (tokens[firstIdx]!.type === "space" || tokens[firstIdx]!.type === "checkbox")
  ) {
    firstIdx += 1;
  }

  const first = tokens[firstIdx];
  let leadInlineTokens: Token[] | null = null;
  let restStart = firstIdx;

  if (first && (first.type === "text" || first.type === "paragraph")) {
    const t = first as Tokens.Text | Tokens.Paragraph;
    leadInlineTokens =
      t.tokens && t.tokens.length > 0
        ? t.tokens
        : [{ type: "text", raw: t.raw, text: t.text } as Tokens.Text];
    restStart = firstIdx + 1;
  }

  const nestedParts: string[] = [];
  for (let i = restStart; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    if (tok.type === "checkbox") continue;
    nestedParts.push(tok.raw ?? "");
  }
  const nestedMarkdown = nestedParts.join("").replace(/^\n+|\n+$/g, "");

  return {
    leadInlineTokens,
    nestedMarkdown,
    isLoose: Boolean(item.loose) || (leadInlineTokens !== null && nestedMarkdown.length > 0),
  };
}

export type ListDiffEntry =
  | { kind: "equal"; item: Tokens.ListItem }
  | { kind: "added"; item: Tokens.ListItem }
  | { kind: "removed"; item: Tokens.ListItem }
  | {
      kind: "modified";
      oldItem: Tokens.ListItem;
      newItem: Tokens.ListItem;
      checkboxChanged: boolean;
    };

const MAX_LIST_DIFF_CELLS = 100_000;

function listItemComparisonKey(item: Tokens.ListItem): string {
  const prefix = item.task ? (item.checked ? "[x]\u0000" : "[ ]\u0000") : "\u0000";
  return `${prefix}${item.text.trim()}`;
}

function itemTokensSet(text: string): Set<string> {
  return new Set(
    tokenizeInline(text.normalize("NFKC").toLowerCase()).filter((t) => /[\p{L}\p{N}]/u.test(t)),
  );
}

/**
 * Order-preserving list-item diff that includes task-list checked state in
 * equality checks (`- [ ]` → `- [x]` always diffs as `modified` with
 * `checkboxChanged: true`) and uses CJK-aware word tokens for similarity pairing.
 */
export function diffListItems(
  oldItems: readonly Tokens.ListItem[],
  newItems: readonly Tokens.ListItem[],
): ListDiffEntry[] {
  const a = oldItems.map(listItemComparisonKey);
  const b = newItems.map(listItemComparisonKey);

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }

  const rawSteps: { kind: "equal" | "del" | "ins"; oldIdx: number; newIdx: number }[] = [];
  for (let k = 0; k < start; k += 1) rawSteps.push({ kind: "equal", oldIdx: k, newIdx: k });

  const n = endA - start;
  const m = endB - start;
  let i = start;
  let j = start;
  if (n * m <= MAX_LIST_DIFF_CELLS) {
    const width = m + 1;
    const dp = new Uint32Array((n + 1) * width);
    for (let x = n - 1; x >= 0; x -= 1) {
      for (let y = m - 1; y >= 0; y -= 1) {
        dp[x * width + y] =
          a[start + x] === b[start + y]
            ? 1 + dp[(x + 1) * width + y + 1]!
            : Math.max(dp[(x + 1) * width + y]!, dp[x * width + y + 1]!);
      }
    }
    while (i < endA && j < endB) {
      if (a[i] === b[j]) rawSteps.push({ kind: "equal", oldIdx: i++, newIdx: j++ });
      else if (
        dp[(i - start + 1) * width + (j - start)]! >= dp[(i - start) * width + (j - start + 1)]!
      ) {
        rawSteps.push({ kind: "del", oldIdx: i++, newIdx: j });
      } else {
        rawSteps.push({ kind: "ins", oldIdx: i, newIdx: j++ });
      }
    }
  }
  while (i < endA) rawSteps.push({ kind: "del", oldIdx: i++, newIdx: j });
  while (j < endB) rawSteps.push({ kind: "ins", oldIdx: i, newIdx: j++ });
  while (i < a.length) rawSteps.push({ kind: "equal", oldIdx: i++, newIdx: j++ });

  const entries: ListDiffEntry[] = [];
  for (let at = 0; at < rawSteps.length; ) {
    const step = rawSteps[at]!;
    if (step.kind === "equal") {
      entries.push({ kind: "equal", item: newItems[step.newIdx]! });
      at += 1;
      continue;
    }
    const removed: Tokens.ListItem[] = [];
    const added: Tokens.ListItem[] = [];
    while (at < rawSteps.length && rawSteps[at]!.kind !== "equal") {
      const s = rawSteps[at++]!;
      if (s.kind === "del") removed.push(oldItems[s.oldIdx]!);
      else added.push(newItems[s.newIdx]!);
    }
    const rn = removed.length;
    const am = added.length;
    const bounded = rn * am <= MAX_LIST_DIFF_CELLS;
    const w = am + 1;
    const scores = new Float32Array(bounded ? (rn + 1) * w : 0);
    const sims = new Float32Array(bounded ? rn * am : 0);
    if (bounded) {
      const oldSets = removed.map((it) => itemTokensSet(it.text));
      const newSets = added.map((it) => itemTokensSet(it.text));
      for (let x = rn - 1; x >= 0; x -= 1) {
        for (let y = am - 1; y >= 0; y -= 1) {
          const oldText = removed[x]!.text.trim();
          const newText = added[y]!.text.trim();
          let sim = 0;
          if (oldText && oldText === newText) {
            sim = 1;
          } else {
            const xs = oldSets[x]!;
            const ys = newSets[y]!;
            let common = 0;
            for (const tok of xs) if (ys.has(tok)) common += 1;
            sim = xs.size + ys.size ? (2 * common) / (xs.size + ys.size) : 0;
          }
          sims[x * am + y] = sim >= 0.34 ? sim : 0;
          scores[x * w + y] = Math.max(
            scores[(x + 1) * w + y]!,
            scores[x * w + y + 1]!,
            sim >= 0.34 ? sim + scores[(x + 1) * w + y + 1]! : 0,
          );
        }
      }
    }
    let rx = 0;
    let ay = 0;
    while (rx < rn || ay < am) {
      const sim = bounded && rx < rn && ay < am ? sims[rx * am + ay]! : 0;
      if (sim && scores[rx * w + ay]! <= sim + scores[(rx + 1) * w + ay + 1]! + 0.00001) {
        const oldItem = removed[rx++]!;
        const newItem = added[ay++]!;
        entries.push({
          kind: "modified",
          oldItem,
          newItem,
          checkboxChanged:
            Boolean(oldItem.task) !== Boolean(newItem.task) ||
            Boolean(oldItem.checked) !== Boolean(newItem.checked),
        });
      } else if (
        rx < rn &&
        (ay >= am || !bounded || scores[(rx + 1) * w + ay]! >= scores[rx * w + ay + 1]!)
      ) {
        entries.push({ kind: "removed", item: removed[rx++]! });
      } else {
        entries.push({ kind: "added", item: added[ay++]! });
      }
    }
  }
  return entries;
}

const LANG_EXTENSION_MAP: Readonly<Record<string, string>> = {
  ts: "ts",
  typescript: "ts",
  tsx: "tsx",
  js: "js",
  javascript: "js",
  jsx: "jsx",
  mjs: "mjs",
  cjs: "cjs",
  py: "py",
  python: "py",
  sh: "sh",
  bash: "sh",
  zsh: "sh",
  shell: "sh",
  yml: "yaml",
  yaml: "yaml",
  json: "json",
  jsonc: "jsonc",
  md: "md",
  markdown: "md",
  sql: "sql",
  go: "go",
  rs: "rs",
  rust: "rs",
  rb: "rb",
  ruby: "rb",
  java: "java",
  kt: "kt",
  kotlin: "kt",
  swift: "swift",
  c: "c",
  h: "h",
  cpp: "cpp",
  cxx: "cpp",
  cs: "cs",
  csharp: "cs",
  css: "css",
  scss: "scss",
  html: "html",
  xml: "xml",
  toml: "toml",
  ini: "ini",
  graphql: "graphql",
  gql: "graphql",
  diff: "diff",
  patch: "diff",
  dockerfile: "Dockerfile",
};

/** Maps a fenced code block info string to a synthetic path for syntax highlighting. */
export function codeLanguagePath(lang: string | undefined): string {
  const token = (lang ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (!token) return "snippet.txt";
  const mapped = LANG_EXTENSION_MAP[token];
  if (mapped === "Dockerfile") return "Dockerfile";
  if (mapped) return `snippet.${mapped}`;
  if (/^[a-z0-9]{1,12}$/.test(token)) return `snippet.${token}`;
  return "snippet.txt";
}

/** Extracts a concise single-line plain-text preview from Markdown for collapsed pills. */
export function extractPreviewSnippet(markdown: string, maxChars = 64): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    // Skip pure fence markers or table separator rows.
    if (/^(?:```|~~~)\s*\S*$/.test(trimmed)) continue;
    if (/^\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?$/.test(trimmed)) continue;
    const cleaned = trimmed
      .replace(/^#{1,6}\s+/, "")
      .replace(/^>+\s*/, "")
      .replace(/^(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "")
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/[`*_~]+/g, "")
      .replace(/^\|+|\|+$/g, "")
      .replace(/\s*\|\s*/g, " · ")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) continue;
    if (cleaned.length <= maxChars) return cleaned;
    return `${cleaned.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
  }
  return "";
}

export interface RemovedBlockGroup {
  kind: "removed-group";
  blocks: Extract<DiffBlock, { kind: "removed" }>[];
  firstChangeIndex: number;
  changeIndices: number[];
  totalLines: number;
  preview: string;
}

export type GroupedDiffItem = Exclude<DiffBlock, { kind: "removed" }> | RemovedBlockGroup;

/** Groups consecutive `removed` blocks into a single collapsible hunk with a preview snippet. */
export function groupDiffBlocks(blocks: readonly DiffBlock[]): GroupedDiffItem[] {
  const out: GroupedDiffItem[] = [];
  let i = 0;
  while (i < blocks.length) {
    const current = blocks[i]!;
    if (current.kind !== "removed") {
      out.push(current);
      i += 1;
      continue;
    }
    const group: Extract<DiffBlock, { kind: "removed" }>[] = [];
    while (i < blocks.length && blocks[i]!.kind === "removed") {
      group.push(blocks[i]! as Extract<DiffBlock, { kind: "removed" }>);
      i += 1;
    }
    let totalLines = 0;
    let preview = "";
    const changeIndices: number[] = [];
    for (const item of group) {
      totalLines += Math.max(1, item.oldBlock.end - item.oldBlock.start + 1);
      changeIndices.push(item.changeIndex);
      if (!preview) preview = extractPreviewSnippet(item.oldBlock.rawMarkdown);
    }
    out.push({
      kind: "removed-group",
      blocks: group,
      firstChangeIndex: group[0]!.changeIndex,
      changeIndices,
      totalLines,
      preview,
    });
  }
  return out;
}

/**
 * Computes the ordered list of navigable change indices for Prev/Next (`↑/↓`)
 * stepping in Rendered Diff mode:
 * - Split mode: every `added`, `removed`, `modified`, and `moved` block.
 * - Inline mode: uses `groupDiffBlocks`, skipping `removed-group` entries when
 *   `hideRemoved` is true and emitting one stop (`firstChangeIndex`) per group
 *   when visible.
 */
export function computeNavigableChanges(
  blocks: readonly DiffBlock[],
  options: { hideRemoved: boolean; diffLayout: "inline" | "split" },
): number[] {
  const indices: number[] = [];
  if (options.diffLayout === "split") {
    for (const block of blocks) {
      if (
        block.kind === "added" ||
        block.kind === "removed" ||
        block.kind === "modified" ||
        block.kind === "moved"
      ) {
        indices.push(block.changeIndex);
      }
    }
    return indices;
  }

  for (const item of groupDiffBlocks(blocks)) {
    if (item.kind === "removed-group") {
      if (!options.hideRemoved) indices.push(item.firstChangeIndex);
    } else if (
      item.kind === "added" ||
      item.kind === "modified" ||
      item.kind === "moved"
    ) {
      indices.push(item.changeIndex);
    }
  }
  return indices;
}
