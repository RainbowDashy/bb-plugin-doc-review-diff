// Rendered Markdown Diff blocks: shows Track Changes inline for prose, headings,
// blockquotes, and lists, and keeps rendered <Markdown /> + a collapsible line
// diff drawer for code blocks, tables, HTML, and complex structures.
import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import { Lexer, type Token, type Tokens } from "marked";
import { Markdown } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { defineMessages, pluralRu, useMessages } from "@/lib/i18n";
import {
  diffInline,
  diffLines,
  diffMarkdownBlocks,
  tokenizeInline,
  type DiffBlock,
  type MarkdownDiffResult,
} from "../src/md-diff";
import { rewriteImages } from "./md-blocks";
import type { MarkdownDocument } from "./markdown-doc";

const messages = defineMessages(
  {
    removedLines: (n: number) => `Removed ${n} ${n === 1 ? "line" : "lines"}`,
    show: "Show",
    hide: "Hide",
    lineDiff: "Line diff",
    empty: "This file is empty.",
  },
  {
    removedLines: (n) =>
      `Удалено: ${n} ${pluralRu(n, ["строка", "строки", "строк"])}`,
    show: "Показать",
    hide: "Скрыть",
    lineDiff: "Построчный diff",
    empty: "Файл пустой.",
  },
);

const REMOVED_AUTO_COLLAPSE_LINES = 8;
const CODE_DRAWER_AUTO_EXPAND_CHANGES = 12;

interface InlineStyle {
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  strike?: boolean;
  href?: string;
}

interface StyledRun {
  text: string;
  style: InlineStyle;
}

const SAFE_HREF = /^(?:https?:\/\/|mailto:|#)/i;

/** Flattens already-lexed marked inline tokens into styled plain-text runs. Returns null for images or raw HTML. */
function flattenInlineTokens(tokens: readonly Token[]): StyledRun[] | null {
  const runs: StyledRun[] = [];
  const walk = (items: readonly Token[], style: InlineStyle): boolean => {
    for (const token of items) {
      switch (token.type) {
        case "text": {
          const nested = (token as Tokens.Text).tokens;
          if (nested && nested.length > 0) {
            if (!walk(nested, style)) return false;
          } else {
            runs.push({ text: (token as Tokens.Text).text, style });
          }
          break;
        }
        case "escape":
          runs.push({ text: (token as Tokens.Escape).text, style });
          break;
        case "codespan":
          runs.push({ text: (token as Tokens.Codespan).text, style: { ...style, code: true } });
          break;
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
          const href = SAFE_HREF.test(link.href) ? link.href : undefined;
          const children = link.tokens && link.tokens.length > 0
            ? link.tokens
            : [{ type: "text", raw: link.text, text: link.text } as Tokens.Text];
          if (!walk(children, { ...style, href })) return false;
          break;
        }
        case "br":
          runs.push({ text: "\n", style });
          break;
        case "image":
        case "html":
          return false;
        default: {
          const raw = (token as { text?: string; raw?: string }).text ?? token.raw ?? "";
          if (raw) runs.push({ text: raw, style });
          break;
        }
      }
    }
    return true;
  };
  if (!walk(tokens, {})) return null;
  return runs;
}

function sliceRuns(runs: readonly StyledRun[], start: number, length: number): StyledRun[] {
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
        out.push({ text: run.text.slice(from, to), style: run.style });
      }
    }
    pos = runEnd;
    if (pos >= end) break;
  }
  return out;
}

function renderRunContent(run: StyledRun, key: string): ReactNode {
  let node: ReactNode = run.text === "\n" ? <br /> : run.text;
  if (run.style.code) {
    node = (
      <code className="rounded bg-muted/80 px-1 py-0.5 font-mono text-[0.875em]">
        {node}
      </code>
    );
  }
  if (run.style.strike) node = <s>{node}</s>;
  if (run.style.italic) node = <em>{node}</em>;
  if (run.style.bold) node = <strong>{node}</strong>;
  if (run.style.href) {
    const external = !run.style.href.startsWith("#");
    node = (
      <a
        href={run.style.href}
        className="underline decoration-muted-foreground/60 underline-offset-2 hover:decoration-foreground"
        {...(external ? { target: "_blank", rel: "noreferrer noopener" } : {})}
      >
        {node}
      </a>
    );
  }
  return <span key={key}>{node}</span>;
}

function renderStyledRuns(runs: readonly StyledRun[], prefix: string): ReactNode {
  return runs.map((run, index) => renderRunContent(run, `${prefix}-${index}`));
}

function InlineDiffRuns({
  oldRuns,
  newRuns,
}: {
  oldRuns: readonly StyledRun[];
  newRuns: readonly StyledRun[];
}) {
  const parts = useMemo(() => {
    const oldPlain = oldRuns.map((r) => r.text).join("");
    const newPlain = newRuns.map((r) => r.text).join("");
    const segments = diffInline(oldPlain, newPlain);
    let oldCursor = 0;
    let newCursor = 0;
    return segments.map((seg, index) => {
      if (seg.kind === "equal") {
        const sliced = sliceRuns(newRuns, newCursor, seg.text.length);
        oldCursor += seg.text.length;
        newCursor += seg.text.length;
        return { kind: "equal" as const, key: `eq-${index}`, runs: sliced };
      }
      if (seg.kind === "ins") {
        const sliced = sliceRuns(newRuns, newCursor, seg.text.length);
        newCursor += seg.text.length;
        return { kind: "ins" as const, key: `ins-${index}`, runs: sliced };
      }
      const sliced = sliceRuns(oldRuns, oldCursor, seg.text.length);
      oldCursor += seg.text.length;
      return { kind: "del" as const, key: `del-${index}`, runs: sliced };
    });
  }, [oldRuns, newRuns]);

  return (
    <>
      {parts.map((part) => {
        if (part.kind === "equal") return renderStyledRuns(part.runs, part.key);
        if (part.kind === "ins") {
          return (
            <ins key={part.key} data-diff-ins="" className="doc-review-diff-ins">
              {renderStyledRuns(part.runs, part.key)}
            </ins>
          );
        }
        return (
          <del key={part.key} data-diff-del="" className="doc-review-diff-del">
            {renderStyledRuns(part.runs, part.key)}
          </del>
        );
      })}
    </>
  );
}

function primaryToken(markdown: string): Token | null {
  try {
    const tokens = Lexer.lex(markdown, { gfm: true });
    const meaningful = tokens.filter((tok) => tok.type !== "space" && tok.type !== "def");
    return meaningful.length === 1 ? meaningful[0]! : null;
  } catch {
    return null;
  }
}

const HEADING_CLASSES: Record<number, string> = {
  1: "text-2xl font-semibold tracking-tight leading-snug",
  2: "text-xl font-semibold tracking-tight leading-snug",
  3: "text-lg font-semibold leading-snug",
  4: "text-base font-semibold leading-snug",
  5: "text-sm font-semibold leading-snug",
  6: "text-sm font-medium text-muted-foreground leading-snug",
};

function HeadingElement({
  depth,
  children,
}: {
  depth: number;
  children: ReactNode;
}) {
  const className = HEADING_CLASSES[depth] ?? HEADING_CLASSES[3];
  switch (depth) {
    case 1:
      return <h1 className={className}>{children}</h1>;
    case 2:
      return <h2 className={className}>{children}</h2>;
    case 3:
      return <h3 className={className}>{children}</h3>;
    case 4:
      return <h4 className={className}>{children}</h4>;
    case 5:
      return <h5 className={className}>{children}</h5>;
    default:
      return <h6 className={className}>{children}</h6>;
  }
}

function itemTokensSet(text: string): Set<string> {
  return new Set(
    tokenizeInline(text.normalize("NFKC").toLowerCase()).filter((t) => /[\p{L}\p{N}]/u.test(t)),
  );
}

type ListDiffEntry =
  | { kind: "equal"; item: Tokens.ListItem }
  | { kind: "added"; item: Tokens.ListItem }
  | { kind: "removed"; item: Tokens.ListItem }
  | { kind: "modified"; oldItem: Tokens.ListItem; newItem: Tokens.ListItem };

const MAX_LIST_DIFF_CELLS = 100_000;

/** Order-preserving item diff with bounded LCS and similarity pairing for modified list items. */
function diffListItems(
  oldItems: readonly Tokens.ListItem[],
  newItems: readonly Tokens.ListItem[],
): ListDiffEntry[] {
  const a = oldItems.map((it) => it.text.trim());
  const b = newItems.map((it) => it.text.trim());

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
      else if (dp[(i - start + 1) * width + (j - start)]! >= dp[(i - start) * width + (j - start + 1)]!) {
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
          const xs = oldSets[x]!;
          const ys = newSets[y]!;
          let common = 0;
          for (const tok of xs) if (ys.has(tok)) common += 1;
          const sim = xs.size + ys.size ? (2 * common) / (xs.size + ys.size) : 0;
          sims[x * am + y] = sim >= 0.32 ? sim : 0;
          scores[x * w + y] = Math.max(
            scores[(x + 1) * w + y]!,
            scores[x * w + y + 1]!,
            sim >= 0.32 ? sim + scores[(x + 1) * w + y + 1]! : 0,
          );
        }
      }
    }
    let rx = 0;
    let ay = 0;
    while (rx < rn || ay < am) {
      const sim = bounded && rx < rn && ay < am ? sims[rx * am + ay]! : 0;
      if (sim && scores[rx * w + ay]! <= sim + scores[(rx + 1) * w + ay + 1]! + 0.00001) {
        entries.push({ kind: "modified", oldItem: removed[rx++]!, newItem: added[ay++]! });
      } else if (rx < rn && (ay >= am || !bounded || scores[(rx + 1) * w + ay]! >= scores[rx * w + ay + 1]!)) {
        entries.push({ kind: "removed", item: removed[rx++]! });
      } else {
        entries.push({ kind: "added", item: added[ay++]! });
      }
    }
  }
  return entries;
}

function simpleListItemTokens(item: Tokens.ListItem): Token[] | null {
  if (!item.tokens || item.tokens.length === 0) {
    return item.text ? [{ type: "text", raw: item.text, text: item.text } as Tokens.Text] : [];
  }
  const inlineTokens: Token[] = [];
  let seenBlock = false;
  for (const tok of item.tokens) {
    if (tok.type === "space" || tok.type === "checkbox") continue;
    if (tok.type === "text" || tok.type === "paragraph") {
      if (seenBlock) inlineTokens.push({ type: "br", raw: "\n" } as Tokens.Br);
      seenBlock = true;
      const children = (tok as Tokens.Text | Tokens.Paragraph).tokens;
      if (children && children.length > 0) inlineTokens.push(...children);
      else {
        const text = (tok as Tokens.Text | Tokens.Paragraph).text;
        inlineTokens.push({ type: "text", raw: tok.raw, text } as Tokens.Text);
      }
    } else {
      return null;
    }
  }
  return inlineTokens;
}

function LineDiffDrawer({
  oldText,
  newText,
}: {
  oldText: string;
  newText: string;
}) {
  const t = useMessages(messages);
  const diff = useMemo(() => diffLines(oldText, newText), [oldText, newText]);
  const changedCount = diff.added + diff.removed;
  const [open, setOpen] = useState(() => changedCount <= CODE_DRAWER_AUTO_EXPAND_CHANGES);

  if (changedCount === 0) return null;

  return (
    <div data-diff-del="" className="doc-review-diff-code-drawer mt-2 overflow-hidden rounded-md border border-border">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 bg-muted/40 px-2.5 py-1 text-left text-xs text-muted-foreground hover:bg-muted/70"
        aria-expanded={open}
      >
        <Icon name={open ? "ChevronDown" : "ChevronRight"} className="size-3.5 shrink-0" />
        <span className="font-medium text-foreground/80">{t.lineDiff}</span>
        <span className="tabular-nums text-emerald-600 dark:text-emerald-400">+{diff.added}</span>
        <span className="tabular-nums text-rose-600 dark:text-rose-400">-{diff.removed}</span>
        <span className="ml-auto text-[11px]">{open ? t.hide : t.show}</span>
      </button>
      {open ? (
        <pre className="max-h-72 overflow-auto p-0 font-mono text-xs leading-relaxed">
          {diff.ops.map((op, index) => (
            <div
              key={index}
              className={cn(
                "flex whitespace-pre-wrap break-words px-2.5 py-0.5",
                op.kind === "ins" && "doc-review-diff-code-ins",
                op.kind === "del" && "doc-review-diff-code-del",
                op.kind === "equal" && "text-muted-foreground",
              )}
            >
              <span className="w-4 shrink-0 select-none opacity-70">
                {op.kind === "ins" ? "+" : op.kind === "del" ? "-" : " "}
              </span>
              <span className="min-w-0 flex-1">{op.text.replace(/\n$/, "") || " "}</span>
            </div>
          ))}
        </pre>
      ) : null}
    </div>
  );
}

const RemovedDiffBlock = memo(function RemovedDiffBlock({
  block,
  assetBaseUrl,
  linkDocument,
  hideRemoved,
  isActive,
}: {
  block: Extract<DiffBlock, { kind: "removed" }>;
  assetBaseUrl: string | null;
  linkDocument: MarkdownDocument;
  hideRemoved: boolean;
  isActive: boolean;
}) {
  const t = useMessages(messages);
  const lineCount = Math.max(1, block.oldBlock.end - block.oldBlock.start + 1);
  const autoCollapsed = hideRemoved || lineCount > REMOVED_AUTO_COLLAPSE_LINES;
  const [overrideExpanded, setOverrideExpanded] = useState<boolean | null>(null);

  useEffect(() => {
    setOverrideExpanded(null);
  }, [hideRemoved]);

  const expanded = overrideExpanded ?? !autoCollapsed;
  const renderedMarkdown = useMemo(
    () => rewriteImages(block.oldBlock.markdown, assetBaseUrl),
    [block.oldBlock.markdown, assetBaseUrl],
  );

  return (
    <div
      data-diff-change={block.changeIndex}
      data-diff-del=""
      className={cn("doc-review-diff-removed-wrap", isActive && "doc-review-diff-active")}
    >
      {!expanded ? (
        <button
          type="button"
          onClick={() => setOverrideExpanded(true)}
          className="doc-review-diff-removed-pill inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors"
        >
          <Icon name="ChevronRight" className="size-3.5 shrink-0" />
          <span>{t.removedLines(lineCount)}</span>
          <span className="opacity-70">— {t.show}</span>
        </button>
      ) : (
        <div className="doc-review-diff-removed">
          {autoCollapsed ? (
            <div className="mb-1.5 flex items-center justify-between text-[11px] text-rose-700 dark:text-rose-300">
              <span>{t.removedLines(lineCount)}</span>
              <button
                type="button"
                onClick={() => setOverrideExpanded(false)}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-rose-500/15"
              >
                <Icon name="ChevronDown" className="size-3" />
                {t.hide}
              </button>
            </div>
          ) : null}
          <div className="doc-review-diff-removed-body">
            <Markdown content={renderedMarkdown} experimental_document={linkDocument} />
          </div>
        </div>
      )}
    </div>
  );
});

function renderTaskBox(item: Tokens.ListItem): ReactNode {
  if (!item.task) return null;
  return (
    <input
      type="checkbox"
      checked={Boolean(item.checked)}
      disabled
      readOnly
      className="mr-1.5 align-middle"
    />
  );
}

const ModifiedDiffBlock = memo(function ModifiedDiffBlock({
  block,
  assetBaseUrl,
  linkDocument,
  hideRemoved,
  isActive,
}: {
  block: Extract<DiffBlock, { kind: "modified" }>;
  assetBaseUrl: string | null;
  linkDocument: MarkdownDocument;
  hideRemoved: boolean;
  isActive: boolean;
}) {
  const newMarkdown = useMemo(
    () => rewriteImages(block.newBlock.markdown, assetBaseUrl),
    [block.newBlock.markdown, assetBaseUrl],
  );

  const rendered = useMemo((): ReactNode => {
    const oldTok = primaryToken(block.oldBlock.markdown);
    const newTok = primaryToken(block.newBlock.markdown);

    if (oldTok && newTok && oldTok.type === "heading" && newTok.type === "heading") {
      const oldRuns = flattenInlineTokens((oldTok as Tokens.Heading).tokens ?? []);
      const newRuns = flattenInlineTokens((newTok as Tokens.Heading).tokens ?? []);
      if (oldRuns && newRuns) {
        return (
          <HeadingElement depth={(newTok as Tokens.Heading).depth}>
            <InlineDiffRuns oldRuns={oldRuns} newRuns={newRuns} />
          </HeadingElement>
        );
      }
    }

    if (oldTok && newTok && oldTok.type === "paragraph" && newTok.type === "paragraph") {
      const oldRuns = flattenInlineTokens((oldTok as Tokens.Paragraph).tokens ?? []);
      const newRuns = flattenInlineTokens((newTok as Tokens.Paragraph).tokens ?? []);
      if (oldRuns && newRuns) {
        return (
          <p className="text-sm leading-relaxed">
            <InlineDiffRuns oldRuns={oldRuns} newRuns={newRuns} />
          </p>
        );
      }
    }

    if (oldTok && newTok && oldTok.type === "blockquote" && newTok.type === "blockquote") {
      const oldBq = oldTok as Tokens.Blockquote;
      const newBq = newTok as Tokens.Blockquote;
      const oldInner = (oldBq.tokens ?? []).filter((tk) => tk.type !== "space");
      const newInner = (newBq.tokens ?? []).filter((tk) => tk.type !== "space");
      const sameParaCount =
        oldInner.length > 0 &&
        oldInner.length === newInner.length &&
        oldInner.every((tk) => tk.type === "paragraph") &&
        newInner.every((tk) => tk.type === "paragraph");
      if (sameParaCount) {
        const pairs = oldInner.map((oldP, idx) => ({
          oldRuns: flattenInlineTokens((oldP as Tokens.Paragraph).tokens ?? []),
          newRuns: flattenInlineTokens((newInner[idx] as Tokens.Paragraph).tokens ?? []),
        }));
        if (pairs.every((pair) => pair.oldRuns && pair.newRuns)) {
          return (
            <blockquote className="space-y-2 border-l-2 border-border pl-4 text-sm leading-relaxed text-muted-foreground">
              {pairs.map((pair, idx) => (
                <p key={idx}>
                  <InlineDiffRuns oldRuns={pair.oldRuns!} newRuns={pair.newRuns!} />
                </p>
              ))}
            </blockquote>
          );
        }
      }
    }

    if (oldTok && newTok && oldTok.type === "list" && newTok.type === "list") {
      const oldList = oldTok as Tokens.List;
      const newList = newTok as Tokens.List;
      const entries = diffListItems(oldList.items, newList.items);
      const ListTag = newList.ordered ? "ol" : "ul";
      const listStart = newList.ordered && typeof newList.start === "number" ? newList.start : undefined;
      return (
        <ListTag
          start={listStart}
          className={cn(
            "space-y-1 pl-5 text-sm leading-relaxed",
            newList.ordered ? "list-decimal" : "list-disc",
          )}
        >
          {entries.map((entry, index) => {
            if (entry.kind === "removed") {
              if (hideRemoved) return null;
              const tokens = simpleListItemTokens(entry.item);
              const runs = tokens !== null ? flattenInlineTokens(tokens) : null;
              return (
                <li key={`rm-${index}`} data-diff-del="" className="doc-review-diff-item-removed rounded-sm px-1">
                  {renderTaskBox(entry.item)}
                  {runs ? (
                    renderStyledRuns(runs, `rm-${index}`)
                  ) : (
                    <Markdown
                      content={rewriteImages(entry.item.text, assetBaseUrl)}
                      experimental_document={linkDocument}
                    />
                  )}
                </li>
              );
            }
            if (entry.kind === "added") {
              const tokens = simpleListItemTokens(entry.item);
              const runs = tokens !== null ? flattenInlineTokens(tokens) : null;
              return (
                <li key={`add-${index}`} className="doc-review-diff-item-added rounded-sm px-1">
                  {renderTaskBox(entry.item)}
                  {runs ? (
                    renderStyledRuns(runs, `add-${index}`)
                  ) : (
                    <Markdown
                      content={rewriteImages(entry.item.text, assetBaseUrl)}
                      experimental_document={linkDocument}
                    />
                  )}
                </li>
              );
            }
            if (entry.kind === "equal") {
              const tokens = simpleListItemTokens(entry.item);
              const runs = tokens !== null ? flattenInlineTokens(tokens) : null;
              return (
                <li key={`eq-${index}`} className="px-1">
                  {renderTaskBox(entry.item)}
                  {runs ? (
                    renderStyledRuns(runs, `eq-${index}`)
                  ) : (
                    <Markdown
                      content={rewriteImages(entry.item.text, assetBaseUrl)}
                      experimental_document={linkDocument}
                    />
                  )}
                </li>
              );
            }
            // modified item
            const oldTokens = simpleListItemTokens(entry.oldItem);
            const newTokens = simpleListItemTokens(entry.newItem);
            const oldRuns = oldTokens !== null ? flattenInlineTokens(oldTokens) : null;
            const newRuns = newTokens !== null ? flattenInlineTokens(newTokens) : null;
            if (oldRuns && newRuns) {
              return (
                <li key={`mod-${index}`} className="px-1">
                  {renderTaskBox(entry.newItem)}
                  <InlineDiffRuns oldRuns={oldRuns} newRuns={newRuns} />
                </li>
              );
            }
            return (
              <li key={`mod-${index}`} className="px-1">
                {renderTaskBox(entry.newItem)}
                <Markdown
                  content={rewriteImages(entry.newItem.text, assetBaseUrl)}
                  experimental_document={linkDocument}
                />
                <LineDiffDrawer oldText={entry.oldItem.text} newText={entry.newItem.text} />
              </li>
            );
          })}
        </ListTag>
      );
    }

    // Code blocks, tables, HTML, images, or mismatched block types: render the NEW
    // Markdown intact and attach a collapsible line-diff drawer underneath.
    return (
      <>
        <Markdown content={newMarkdown} experimental_document={linkDocument} />
        <LineDiffDrawer oldText={block.oldBlock.rawMarkdown} newText={block.newBlock.rawMarkdown} />
      </>
    );
  }, [block.oldBlock.markdown, block.newBlock.markdown, block.oldBlock.rawMarkdown, block.newBlock.rawMarkdown, newMarkdown, assetBaseUrl, linkDocument, hideRemoved]);

  return (
    <div
      data-block=""
      data-start={block.newBlock.start}
      data-end={block.newBlock.end}
      data-diff-change={block.changeIndex}
      className={cn(
        "doc-review-block doc-review-diff-modified",
        isActive && "doc-review-diff-active",
      )}
    >
      {rendered}
    </div>
  );
});

const EqualDiffBlock = memo(function EqualDiffBlock({
  block,
  assetBaseUrl,
  linkDocument,
}: {
  block: Extract<DiffBlock, { kind: "equal" }>;
  assetBaseUrl: string | null;
  linkDocument: MarkdownDocument;
}) {
  const markdown = useMemo(
    () => rewriteImages(block.newBlock.markdown, assetBaseUrl),
    [block.newBlock.markdown, assetBaseUrl],
  );
  return (
    <div
      data-block=""
      data-start={block.newBlock.start}
      data-end={block.newBlock.end}
      className="doc-review-block"
    >
      <Markdown content={markdown} experimental_document={linkDocument} />
    </div>
  );
});

const AddedDiffBlock = memo(function AddedDiffBlock({
  block,
  assetBaseUrl,
  linkDocument,
  isActive,
}: {
  block: Extract<DiffBlock, { kind: "added" }>;
  assetBaseUrl: string | null;
  linkDocument: MarkdownDocument;
  isActive: boolean;
}) {
  const markdown = useMemo(
    () => rewriteImages(block.newBlock.markdown, assetBaseUrl),
    [block.newBlock.markdown, assetBaseUrl],
  );
  return (
    <div
      data-block=""
      data-start={block.newBlock.start}
      data-end={block.newBlock.end}
      data-diff-change={block.changeIndex}
      className={cn(
        "doc-review-block doc-review-diff-added",
        isActive && "doc-review-diff-active",
      )}
    >
      <Markdown content={markdown} experimental_document={linkDocument} />
    </div>
  );
});

export interface MarkdownDiffBlocksProps {
  diffKey?: string;
  oldContent: string;
  newContent: string;
  assetBaseUrl: string | null;
  linkDocument?: MarkdownDocument;
  hideRemoved: boolean;
  activeChangeIndex: number | null;
  diffResult?: MarkdownDiffResult;
}

export function MarkdownDiffBlocks({
  diffKey,
  oldContent,
  newContent,
  assetBaseUrl,
  linkDocument,
  hideRemoved,
  activeChangeIndex,
  diffResult,
}: MarkdownDiffBlocksProps) {
  const t = useMessages(messages);
  const computed = useMemo(
    () => diffResult ?? diffMarkdownBlocks(oldContent, newContent),
    [diffResult, oldContent, newContent],
  );

  if (computed.blocks.length === 0) {
    return <p className="text-sm text-muted-foreground">{t.empty}</p>;
  }

  const keyPrefix = diffKey ? `${diffKey}:` : "";

  return (
    <>
      {computed.blocks.map((block, index) => {
        if (block.kind === "equal") {
          return (
            <EqualDiffBlock
              key={`eq:${block.newBlock.start}:${index}`}
              block={block}
              assetBaseUrl={assetBaseUrl}
              linkDocument={linkDocument}
            />
          );
        }
        if (block.kind === "moved-from") {
          return null;
        }
        const isActive = activeChangeIndex === block.changeIndex;
        if (block.kind === "added") {
          return (
            <AddedDiffBlock
              key={`add:${block.newBlock.start}:${block.changeIndex}`}
              block={block}
              assetBaseUrl={assetBaseUrl}
              linkDocument={linkDocument}
              isActive={isActive}
            />
          );
        }
        if (block.kind === "removed") {
          return (
            <RemovedDiffBlock
              key={`${keyPrefix}rm:${block.oldBlock.start}:${block.changeIndex}`}
              block={block}
              assetBaseUrl={assetBaseUrl}
              linkDocument={linkDocument}
              hideRemoved={hideRemoved}
              isActive={isActive}
            />
          );
        }
        const modifiedBlock: Extract<DiffBlock, { kind: "modified" }> =
          block.kind === "moved"
            ? {
                kind: "modified",
                oldBlock: block.oldBlock,
                newBlock: block.newBlock,
                changeIndex: block.changeIndex,
              }
            : block;
        return (
          <ModifiedDiffBlock
            key={`${keyPrefix}${block.kind === "moved" ? "mov" : "mod"}:${block.newBlock.start}:${block.changeIndex}`}
            block={modifiedBlock}
            assetBaseUrl={assetBaseUrl}
            linkDocument={linkDocument}
            hideRemoved={hideRemoved}
            isActive={isActive}
          />
        );
      })}
    </>
  );
}
