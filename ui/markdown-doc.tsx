// Markdown view: renders the file block by block with bb's own Markdown
// component (or inline Track Changes blocks in Diff mode), turns a text
// selection into a line-anchored comment, and marks existing comments with
// highlights and numbered pins in the margin.
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Markdown } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { defineMessages, useMessages } from "@/lib/i18n";
import type { MarkdownDiffResult } from "../src/md-diff";
import type { Anchor, ReviewComment } from "../src/types";
import { countWords } from "./labels";
import { MarkdownDiffBlocks } from "./markdown-diff-blocks";
import { MarkdownSplitDiff } from "./markdown-split-diff";
import { findHeading, narrowLines, rewriteImages, splitBlocks, type MdBlock } from "./md-blocks";
import { isCommentShortcut, SelectionMenu } from "./selection-menu";
import {
  clearHighlights,
  contextAround,
  findQuoteRange,
  rangeTextExcludingDeleted,
  setHighlights,
} from "./text-ranges";

const messages = defineMessages(
  {
    empty: "This file is empty.",
    comment: "Comment",
    historicalNote:
      "Comparing two historical snapshots — switch target to Current to add or view inline comments.",
    noBaselineNote:
      "Only one snapshot so far — edits will diff here automatically, or pick another .md file from Compare to diff across files.",
  },
  {
    empty: "Файл пустой.",
    comment: "Комментировать",
    historicalNote:
      "Сравнение двух прошлых снимков — переключите цель на «Текущая», чтобы добавлять или видеть комментарии в тексте.",
    noBaselineNote:
      "Пока есть только один снимок — дальнейшие правки появятся здесь автоматически, либо выберите другой .md-файл в списке «Сравнить».",
  },
);

export interface Point {
  top: number;
  left: number;
}

export interface MarkdownDiffOptions {
  diffKey?: string;
  oldContent: string;
  oldLabel?: string;
  newLabel?: string;
  diffLayout: "inline" | "split";
  hideRemoved: boolean;
  noBaseline?: boolean;
  activeChangeIndex: number | null;
  activeChangeRequest: number;
  diffResult?: MarkdownDiffResult;
  /** True when the diff target is a historical snapshot rather than the live file. */
  readOnly?: boolean;
}

interface SelectionCandidate {
  anchor: Anchor;
  point: Point;
  range: Range;
}

interface Pin {
  id: string;
  seq: number;
  top: number;
  left: number;
  status: ReviewComment["status"];
}

/** Where the document lives, so bb opens its relative file links from the document's folder. */
export type MarkdownDocument = ComponentProps<typeof Markdown>["experimental_document"];

const Block = memo(function Block({ block, linkDocument }: { block: MdBlock; linkDocument: MarkdownDocument }) {
  return (
    <div data-block="" data-start={block.start} data-end={block.end} className="doc-review-block">
      <Markdown content={block.markdown} experimental_document={linkDocument} />
    </div>
  );
});

function closestBlock(node: Node | null): HTMLElement | null {
  const element = node instanceof Element ? node : node?.parentElement ?? null;
  return element?.closest<HTMLElement>("[data-block]") ?? null;
}

function isInsideOpaqueCode(node: Node | null): boolean {
  const element = node instanceof Element ? node : node?.parentElement ?? null;
  return Boolean(element?.closest("[data-diff-code-opaque]"));
}

/**
 * Clamps an overlay's `left` coordinate (in `rootEl`'s coordinate space) to stay
 * within both the scrollable content width and the visible `scrollerEl` viewport.
 * Ensures menus and composers remain on-screen in horizontally scrolled Split mode.
 */
function clampOverlayLeft(
  rawLeft: number,
  overlayWidth: number,
  rootEl: HTMLElement,
  scrollerEl: HTMLElement | null,
): number {
  const box = rootEl.getBoundingClientRect();
  const contentWidth = Math.max(box.width, rootEl.scrollWidth);
  let minLeft = 8;
  let maxLeft = contentWidth - overlayWidth - 8;
  if (scrollerEl && scrollerEl.clientWidth > 0) {
    const scrollerRect = scrollerEl.getBoundingClientRect();
    const visibleLeft = scrollerRect.left - box.left;
    const visibleRight = visibleLeft + scrollerEl.clientWidth;
    minLeft = Math.max(minLeft, visibleLeft + 8);
    maxLeft = Math.min(maxLeft, visibleRight - overlayWidth - 8);
  }
  if (maxLeft < minLeft) return Math.max(8, minLeft);
  return Math.min(Math.max(rawLeft, minLeft), maxLeft);
}

function caretRangeAt(x: number, y: number): Range | null {
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  if (doc.caretRangeFromPoint) return doc.caretRangeFromPoint(x, y);
  const position = doc.caretPositionFromPoint?.(x, y);
  if (!position) return null;
  const range = document.createRange();
  range.setStart(position.offsetNode, position.offset);
  return range;
}

export function MarkdownDoc({
  instanceId,
  content,
  assetBaseUrl,
  linkDocument,
  diff,
  comments,
  activeId,
  scrollRequest,
  scroller,
  coveredBottom,
  pendingRange,
  composer,
  composerPoint,
  onRequestComment,
  onSelectComment,
  onDetached,
  onOpenFile,
}: {
  instanceId: string;
  content: string;
  assetBaseUrl: string | null;
  linkDocument?: MarkdownDocument;
  diff?: MarkdownDiffOptions;
  comments: ReviewComment[];
  activeId: string | null;
  /** Changes when the list asks to scroll to the active comment. */
  scrollRequest: number;
  scroller: RefObject<HTMLElement | null>;
  /** Share of the view's height covered from below (the comment sheet on a phone). */
  coveredBottom: number;
  pendingRange: Range | null;
  composer: ReactNode;
  composerPoint: Point | null;
  onRequestComment: (anchor: Anchor, point: Point, range: Range) => void;
  onSelectComment: (id: string) => void;
  onDetached: (ids: Set<string>) => void;
  onOpenFile?: (href: string) => void;
}) {
  const t = useMessages(messages);
  const words = useMessages(countWords);
  const root = useRef<HTMLDivElement>(null);
  const readOnly = Boolean(diff?.readOnly);
  const isSplit = Boolean(diff && diff.diffLayout === "split");
  const hideRemovedActive = Boolean(diff && diff.hideRemoved && !isSplit);
  const blocks = useMemo(() => {
    if (diff) return [];
    return splitBlocks(content).map((block) => ({
      ...block,
      markdown: rewriteImages(block.markdown, assetBaseUrl),
    }));
  }, [content, assetBaseUrl, diff]);
  const sourceLines = useMemo(() => content.replace(/\r\n?/g, "\n").split("\n"), [content]);

  const [selection, setSelection] = useState<SelectionCandidate | null>(null);
  const [pins, setPins] = useState<Pin[]>([]);
  const [layoutTick, setLayoutTick] = useState(0);
  const ranges = useRef(new Map<string, Range>());

  // Clear selection button if we switch into historical read-only diff.
  useEffect(() => {
    if (readOnly) setSelection(null);
  }, [readOnly]);

  // Re-measure when the rendered DOM or the panel width changes.
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    let frame = 0;
    const bump = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setLayoutTick((tick) => tick + 1));
    };
    const resize = new ResizeObserver(bump);
    resize.observe(element);
    const mutations = new MutationObserver(bump);
    mutations.observe(element, { childList: true, subtree: true, characterData: true });
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutations.disconnect();
    };
  }, []);

  useEffect(() => () => clearHighlights(instanceId), [instanceId]);

  // Resolve every comment to a DOM range, then paint highlights and pins.
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    if (readOnly) {
      ranges.current = new Map();
      setHighlights(instanceId, {});
      setPins([]);
      onDetached(new Set());
      return;
    }
    const blockElements = [...element.querySelectorAll<HTMLElement>("[data-block]")];
    const found = new Map<string, Range>();
    const detached = new Set<string>();
    for (const comment of comments) {
      const anchor = comment.anchor;
      if (anchor.kind !== "md-text") continue;
      const scoped = blockElements.filter(
        (block) =>
          Number(block.dataset.end) >= anchor.startLine &&
          Number(block.dataset.start) <= anchor.endLine,
      );
      const range =
        findQuoteRange(scoped, anchor.quote, anchor.prefix) ??
        findQuoteRange(blockElements, anchor.quote, anchor.prefix);
      if (range) found.set(comment.id, range);
      else detached.add(comment.id);
    }
    ranges.current = found;

    const visible = comments.filter(
      (comment) => found.has(comment.id) && (comment.status !== "resolved" || comment.id === activeId),
    );
    setHighlights(instanceId, {
      comment: visible.filter((comment) => comment.id !== activeId).map((comment) => found.get(comment.id)!),
      active: activeId && found.has(activeId) ? [found.get(activeId)!] : [],
      pending: pendingRange ? [pendingRange] : [],
    });

    const rootRect = element.getBoundingClientRect();
    let lastTop = -Infinity;
    const nextPins: Pin[] = visible
      .map((comment) => {
        const range = found.get(comment.id)!;
        const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
        let left = 8;
        if (isSplit) {
          const blockEl = closestBlock(range.startContainer);
          if (blockEl) {
            left = Math.max(4, Math.round(blockEl.getBoundingClientRect().left - rootRect.left - 32));
          }
        }
        return {
          id: comment.id,
          seq: comment.seq,
          status: comment.status,
          top: rect.top - rootRect.top,
          left,
        };
      })
      .sort((a, b) => a.top - b.top)
      .map((pin) => {
        const top = Math.max(pin.top, lastTop + 22);
        lastTop = top;
        return { ...pin, top };
      });
    setPins(nextPins);
    onDetached(detached);
  }, [
    comments,
    activeId,
    pendingRange,
    layoutTick,
    content,
    blocks,
    diff?.oldContent,
    diff?.hideRemoved,
    diff?.diffLayout,
    isSplit,
    readOnly,
    instanceId,
    onDetached,
  ]);

  // Scroll the active comment into view when the list asks for it.
  useEffect(() => {
    if (!scrollRequest || !activeId) return;
    const range = ranges.current.get(activeId);
    const container = scroller.current;
    if (!range || !container) return;
    const rect = range.getBoundingClientRect();
    const box = container.getBoundingClientRect();
    const visible = box.height * (1 - coveredBottom);
    if (rect.top < box.top + 40 || rect.bottom > box.top + visible - 40) {
      container.scrollTo({
        top: container.scrollTop + rect.top - box.top - visible / 3,
        // Under the comment sheet the list scrolls too, which would cut a smooth scroll short.
        behavior: coveredBottom > 0 ? "auto" : "smooth",
      });
    }
  }, [scrollRequest]); // eslint-disable-line react-hooks/exhaustive-deps

  // Scroll the active diff change into view when the user navigates with Prev/Next.
  const activeChangeRequest = diff?.activeChangeRequest ?? 0;
  const activeChangeIndex = diff?.activeChangeIndex ?? null;
  useEffect(() => {
    if (!activeChangeRequest || activeChangeIndex === null) return;
    const element = root.current;
    const container = scroller.current;
    if (!element || !container) return;
    const target = element.querySelector<HTMLElement>(`[data-diff-change="${activeChangeIndex}"]`);
    if (!target) return;
    const rect = target.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    const box = container.getBoundingClientRect();
    const visible = box.height * (1 - coveredBottom);
    container.scrollTo({
      top: Math.max(0, container.scrollTop + rect.top - box.top - visible / 4),
      behavior: coveredBottom > 0 ? "auto" : "smooth",
    });
  }, [activeChangeRequest, activeChangeIndex]); // eslint-disable-line react-hooks/exhaustive-deps

  /** The comment a selection inside this view would create, or null. */
  const computeSelection = useCallback((): SelectionCandidate | null => {
    if (readOnly) return null;
    const element = root.current;
    const current = window.getSelection();
    if (!element || !current || current.rangeCount === 0 || current.isCollapsed) return null;
    const range = current.getRangeAt(0);
    if (!element.contains(range.commonAncestorContainer)) return null;
    if (isInsideOpaqueCode(range.startContainer) || isInsideOpaqueCode(range.endContainer)) {
      return null;
    }
    const quote = rangeTextExcludingDeleted(range).trim();
    const startBlock = closestBlock(range.startContainer);
    const endBlock = closestBlock(range.endContainer);
    if (!quote || !startBlock || !endBlock) return null;
    const lines = narrowLines(
      sourceLines,
      { start: Number(startBlock.dataset.start), end: Number(endBlock.dataset.end) },
      quote,
    );
    const { prefix, suffix } = contextAround(range, startBlock, endBlock);
    const rects = range.getClientRects();
    const last = rects[rects.length - 1] ?? range.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    return {
      anchor: {
        kind: "md-text",
        quote: quote.slice(0, 4000),
        prefix,
        suffix,
        startLine: lines.start,
        endLine: Math.max(lines.start, lines.end),
      },
      point: {
        top: last.bottom - box.top + 6,
        left: clampOverlayLeft(last.right - box.left - 40, 132, element, scroller.current),
      },
      range: range.cloneRange(),
    };
  }, [sourceLines, readOnly]);

  const hideButton = useRef(0);
  const readSelection = useCallback(() => {
    const next = computeSelection();
    window.clearTimeout(hideButton.current);
    if (next) setSelection(next);
    // A tap on the button can clear the selection before the tap lands.
    else hideButton.current = window.setTimeout(() => setSelection(null), 350);
  }, [computeSelection]);
  useEffect(() => () => window.clearTimeout(hideButton.current), []);

  // Right-click on a selection offers Comment; elsewhere the usual menu stays.
  const [menu, setMenu] = useState<{ top: number; left: number; candidate: SelectionCandidate } | null>(
    null,
  );
  const closeMenu = useCallback(() => setMenu(null), []);
  const onContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    const candidate = computeSelection();
    const element = root.current;
    if (!candidate || !element) return;
    event.preventDefault();
    const box = element.getBoundingClientRect();
    setMenu({
      top: event.clientY - box.top,
      left: clampOverlayLeft(event.clientX - box.left, 190, element, scroller.current),
      candidate,
    });
  };

  // Cmd+Option+M comments on the current selection.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isCommentShortcut(event)) return;
      const candidate = computeSelection();
      if (!candidate) return;
      event.preventDefault();
      setSelection(null);
      onRequestComment(candidate.anchor, candidate.point, candidate.range);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [computeSelection, onRequestComment]);

  // Mouse, keyboard, and touch selections all end up in selectionchange.
  useEffect(() => {
    let timer = 0;
    const onChange = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(readSelection, 180);
    };
    document.addEventListener("selectionchange", onChange);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("selectionchange", onChange);
    };
  }, [readSelection]);

  // A click on highlighted text selects its comment.
  const onClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (readOnly) return;
    const current = window.getSelection();
    if (current && !current.isCollapsed) return;
    const caret = caretRangeAt(event.clientX, event.clientY);
    if (!caret) return;
    for (const [id, range] of ranges.current) {
      try {
        if (range.isPointInRange(caret.startContainer, caret.startOffset)) {
          onSelectComment(id);
          return;
        }
      } catch {
        // Ranges from a previous render can point at detached nodes.
      }
    }
  };

  // bb sends "#section" links to the browser; scroll to the heading here instead.
  // Relative file links rendered inside InlineDiffRuns open in bb's file preview.
  const onClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    const element = root.current;
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    const href = link?.getAttribute("href") ?? "";
    if (!element || !link || !element.contains(link)) return;
    if (link.hasAttribute("data-diff-relative-link") && onOpenFile) {
      event.preventDefault();
      event.stopPropagation();
      onOpenFile(href);
      return;
    }
    if (!href.startsWith("#")) return;
    event.preventDefault();
    event.stopPropagation();
    let id = href.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {
      // Keep the raw fragment.
    }
    const headings = [...element.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")];
    const byId = id ? element.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`) : null;
    const target = byId ?? headings[findHeading(href, headings.map((heading) => heading.textContent ?? ""))];
    target?.scrollIntoView({ block: "start", behavior: "smooth" });
  };

  // Under the comment sheet, room below the text lets its last lines scroll into view.
  const covered = coveredBottom > 0 ? Math.round((scroller.current?.clientHeight ?? 0) * coveredBottom) : 0;

  const composerLayout = (() => {
    if (readOnly || !composer || !composerPoint) return null;
    const element = root.current;
    const container = scroller.current;
    if (!element) {
      return { top: composerPoint.top, left: Math.max(composerPoint.left, 8), width: undefined as number | undefined };
    }
    const box = element.getBoundingClientRect();
    const viewportWidth =
      container && container.clientWidth > 0 ? container.clientWidth : Math.max(box.width, element.scrollWidth);
    const width = viewportWidth > 0 ? Math.min(352, Math.max(160, viewportWidth - 16)) : 352;
    const left = clampOverlayLeft(composerPoint.left, width, element, container);
    return { top: composerPoint.top, left, width };
  })();

  return (
    <div
      ref={root}
      // While text is selected here, a sideways drag is not bb's sidebar swipe.
      data-sidebar-swipe-selectable=""
      className={cn(
        "doc-review-md relative mx-auto w-full",
        isSplit ? "max-w-6xl px-4 pb-5 pt-2" : "max-w-3xl py-5 pl-10 pr-5",
        hideRemovedActive && "doc-review-hide-removed",
      )}
      style={covered > 0 ? { paddingBottom: covered + 20 } : undefined}
      onClick={onClick}
      onClickCapture={onClickCapture}
      onContextMenu={onContextMenu}
    >
      {readOnly ? (
        <div className="mb-4 flex items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground select-none">
          <Icon name="Info" className="size-3.5 shrink-0" />
          <span>{t.historicalNote}</span>
        </div>
      ) : diff?.noBaseline ? (
        <div className="mb-4 flex items-center gap-2 rounded-md border border-border bg-muted/35 px-3 py-2 text-xs text-muted-foreground select-none">
          <Icon name="Info" className="size-3.5 shrink-0" />
          <span>{t.noBaselineNote}</span>
        </div>
      ) : null}
      {menu ? (
        <SelectionMenu
          top={menu.top}
          left={menu.left}
          quote={menu.candidate.anchor.kind === "md-text" ? menu.candidate.anchor.quote : ""}
          onClose={closeMenu}
          onComment={() => {
            setSelection(null);
            onRequestComment(menu.candidate.anchor, { top: menu.top + 4, left: menu.left }, menu.candidate.range);
          }}
        />
      ) : null}
      {diff ? (
        isSplit ? (
          <MarkdownSplitDiff
            diffKey={diff.diffKey}
            oldContent={diff.oldContent}
            newContent={content}
            oldLabel={diff.oldLabel}
            newLabel={diff.newLabel}
            assetBaseUrl={assetBaseUrl}
            linkDocument={linkDocument}
            activeChangeIndex={diff.activeChangeIndex}
            diffResult={diff.diffResult}
          />
        ) : (
          <MarkdownDiffBlocks
            diffKey={diff.diffKey}
            oldContent={diff.oldContent}
            newContent={content}
            assetBaseUrl={assetBaseUrl}
            linkDocument={linkDocument}
            activeChangeIndex={diff.activeChangeIndex}
            diffResult={diff.diffResult}
          />
        )
      ) : blocks.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t.empty}</p>
      ) : (
        blocks.map((block) => <Block key={`${block.start}:${block.markdown.length}`} block={block} linkDocument={linkDocument} />)
      )}
      {!readOnly
        ? pins.map((pin) => (
            <button
              key={pin.id}
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onSelectComment(pin.id);
              }}
              className={cn(
                "absolute inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[11px] font-semibold shadow-sm",
                pin.id === activeId
                  ? "bg-primary text-primary-foreground ring-2 ring-primary/40"
                  : pin.status === "resolved"
                    ? "bg-muted text-muted-foreground"
                    : "bg-primary/85 text-primary-foreground",
              )}
              style={{ top: pin.top, left: pin.left }}
              aria-label={words.pin(pin.seq)}
            >
              {pin.seq}
            </button>
          ))
        : null}
      {!readOnly && selection && !composer ? (
        <button
          type="button"
          className="absolute z-10 inline-flex items-center gap-1.5 rounded-md border border-border bg-popover px-2.5 py-1 text-xs font-medium text-popover-foreground shadow-md hover:bg-accent"
          style={{ top: selection.point.top, left: selection.point.left }}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            event.stopPropagation();
            onRequestComment(selection.anchor, selection.point, selection.range);
            setSelection(null);
          }}
        >
          <Icon name="MessageSquarePlus" className="size-3.5" />
          {t.comment}
        </button>
      ) : null}
      {composerLayout ? (
        <div
          className="absolute z-20"
          style={{
            top: composerLayout.top,
            left: composerLayout.left,
            width: composerLayout.width ?? "min(22rem, calc(100% - 1rem))",
          }}
        >
          {composer}
        </div>
      ) : null}
    </div>
  );
}
