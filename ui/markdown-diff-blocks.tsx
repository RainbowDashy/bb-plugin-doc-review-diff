// Rendered Markdown Diff blocks: recursive Track Changes for prose, headings,
// tables (2D diff), nested lists & task lists, blockquotes & GitHub callouts,
// inline HTML (<kbd>/<br>/<sup>/<sub>/<mark>), images, moved blocks, grouped
// removed blocks, and single-surface experimental_Diff for modified code blocks.
// Supports `side: "both" | "old" | "new"` so Inline and Split modes reuse the
// exact same structured renderers.
import { memo, useMemo, useState, type ReactNode } from "react";
import type { Token, Tokens } from "marked";
import { experimental_Diff as Diff, Markdown } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { defineMessages, pluralRu, useMessages } from "@/lib/i18n";
import {
  buildUnifiedPatch,
  diffInline,
  diffLines,
  diffMarkdownBlocks,
  diffMarkdownTable,
  isHeavyRewrite,
  normalizeLineEndings,
  type DiffBlock,
  type MarkdownDiffResult,
  type TableAlign,
  type TableDiffCell,
} from "../src/md-diff";
import {
  alignEqualRunStyles,
  appendDefinitions,
  classifyHref,
  codeLanguagePath,
  diffListItems,
  extractLinkDefinitions,
  extractPreviewSnippet,
  flattenInlineTokens,
  groupDiffBlocks,
  isStandaloneImageParagraph,
  parseCalloutBlockquote,
  primaryToken,
  resolveImageSrc,
  sliceRuns,
  splitListItemTokens,
  type CalloutType,
  type FormatFlag,
  type InlineImageData,
  type InlineStyle,
  type RemovedBlockGroup,
  type StyleChange,
  type StyledRun,
} from "./markdown-diff-helpers";
import { rewriteImages } from "./md-blocks";
import type { MarkdownDocument } from "./markdown-doc";

export type DiffSide = "both" | "old" | "new";

const REMOVED_AUTO_COLLAPSE_LINES = 4;
const MAX_NESTED_DIFF_DEPTH = 6;

const messages = defineMessages(
  {
    removedLines: (n: number) => `Removed ${n} ${n === 1 ? "line" : "lines"}`,
    show: "Show",
    hide: "Hide",
    empty: "This file is empty.",
    moved: "Moved",
    movedAndEdited: "Moved & edited",
    movedElsewhere: "Moved elsewhere",
    orderedToBulleted: "Ordered → Bulleted",
    bulletedToOrdered: "Bulleted → Ordered",
    headingChanged: (oldDepth: number, newDepth: number) => `H${oldDepth} → H${newDepth}`,
    codeLangChanged: (oldLang: string, newLang: string) =>
      `${oldLang || "plain"} → ${newLang || "plain"}`,
    before: "Before",
    after: "After",
    imageAdded: "Image added",
    imageRemoved: "Image removed",
    columnAdded: "Column added",
    columnRemoved: "Column removed",
    checkboxChecked: "Marked done",
    checkboxUnchecked: "Marked not done",
    checkboxChanged: "Task status changed",
    formatAdded: (name: string) => `${name} added`,
    formatRemoved: (name: string) => `${name} removed`,
    linkAdded: (href: string) => `Link added: ${href}`,
    linkRemoved: (href: string) => `Link removed: ${href}`,
    linkChanged: (oldHref: string, newHref: string) => `Link: ${oldHref} → ${newHref}`,
    formatName: (flag: FormatFlag) =>
      ({
        bold: "Bold",
        italic: "Italic",
        code: "Code",
        strike: "Strikethrough",
        kbd: "Keyboard key",
        sup: "Superscript",
        sub: "Subscript",
        mark: "Highlight",
      })[flag],
    calloutTitle: (type: CalloutType) =>
      ({
        NOTE: "Note",
        TIP: "Tip",
        IMPORTANT: "Important",
        WARNING: "Warning",
        CAUTION: "Caution",
      })[type],
  },
  {
    removedLines: (n) =>
      `Удалено: ${n} ${pluralRu(n, ["строка", "строки", "строк"])}`,
    show: "Показать",
    hide: "Скрыть",
    empty: "Файл пустой.",
    moved: "Перемещено",
    movedAndEdited: "Перемещено и изменено",
    movedElsewhere: "Перемещено в другое место",
    orderedToBulleted: "Нумерованный → Маркированный",
    bulletedToOrdered: "Маркированный → Нумерованный",
    headingChanged: (oldDepth, newDepth) => `H${oldDepth} → H${newDepth}`,
    codeLangChanged: (oldLang, newLang) =>
      `${oldLang || "текст"} → ${newLang || "текст"}`,
    before: "До",
    after: "После",
    imageAdded: "Изображение добавлено",
    imageRemoved: "Изображение удалено",
    columnAdded: "Столбец добавлен",
    columnRemoved: "Столбец удалён",
    checkboxChecked: "Отмечено выполненным",
    checkboxUnchecked: "Снята отметка выполнения",
    checkboxChanged: "Статус задачи изменён",
    formatAdded: (name) => `Добавлено: ${name}`,
    formatRemoved: (name) => `Убрано: ${name}`,
    linkAdded: (href) => `Ссылка добавлена: ${href}`,
    linkRemoved: (href) => `Ссылка удалена: ${href}`,
    linkChanged: (oldHref, newHref) => `Ссылка: ${oldHref} → ${newHref}`,
    formatName: (flag) =>
      ({
        bold: "жирный",
        italic: "курсив",
        code: "код",
        strike: "зачёркивание",
        kbd: "клавиша",
        sup: "надстрочный",
        sub: "подстрочный",
        mark: "выделение",
      })[flag],
    calloutTitle: (type) =>
      ({
        NOTE: "Примечание",
        TIP: "Совет",
        IMPORTANT: "Важно",
        WARNING: "Предупреждение",
        CAUTION: "Осторожно",
      })[type],
  },
);

type Messages = (typeof messages)["en"];

function describeStyleChanges(changes: readonly StyleChange[], t: Messages): string {
  return changes
    .map((change) => {
      switch (change.kind) {
        case "format-added":
          return t.formatAdded(t.formatName(change.flag));
        case "format-removed":
          return t.formatRemoved(t.formatName(change.flag));
        case "link-added":
          return t.linkAdded(change.newHref);
        case "link-removed":
          return t.linkRemoved(change.oldHref);
        case "link-changed":
          return t.linkChanged(change.oldHref, change.newHref);
      }
    })
    .join("; ");
}

function ImageChip({
  image,
  tone,
}: {
  image: InlineImageData;
  tone?: "neutral" | "added" | "removed";
}) {
  return (
    <span
      className={cn(
        "my-1 inline-flex max-w-full flex-col overflow-hidden rounded-md border align-middle",
        tone === "added"
          ? "border-emerald-500/50 bg-emerald-500/5"
          : tone === "removed"
            ? "border-rose-500/45 bg-rose-500/5 opacity-80"
            : "border-border bg-muted/20",
      )}
    >
      <img
        src={image.src}
        alt={image.alt}
        title={image.title ?? image.alt}
        loading="lazy"
        className="max-h-56 max-w-full object-contain"
      />
      {image.alt ? (
        <span className="truncate border-t border-border/60 px-2 py-0.5 text-[11px] text-muted-foreground">
          {image.alt}
        </span>
      ) : null}
    </span>
  );
}

function ImageComparisonCard({
  oldImage,
  newImage,
  side,
}: {
  oldImage: InlineImageData | null;
  newImage: InlineImageData | null;
  side: DiffSide;
}) {
  const t = useMessages(messages);

  if (side === "old") {
    if (!oldImage) return null;
    return (
      <figure className="my-1.5 inline-flex max-w-full flex-col overflow-hidden rounded-md border border-rose-500/40 bg-rose-500/5 p-2">
        <figcaption className="mb-1.5 text-[11px] font-medium text-rose-700 dark:text-rose-300">
          {t.before}
          {oldImage.alt ? ` · ${oldImage.alt}` : ""}
        </figcaption>
        <img
          src={oldImage.src}
          alt={oldImage.alt}
          title={oldImage.title ?? oldImage.alt}
          loading="lazy"
          className="max-h-64 max-w-full rounded object-contain opacity-85"
        />
      </figure>
    );
  }

  if (side === "new") {
    if (!newImage) return null;
    return (
      <figure className="my-1.5 inline-flex max-w-full flex-col overflow-hidden rounded-md border border-emerald-500/45 bg-emerald-500/5 p-2">
        <figcaption className="mb-1.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
          {t.after}
          {newImage.alt ? ` · ${newImage.alt}` : ""}
        </figcaption>
        <img
          src={newImage.src}
          alt={newImage.alt}
          title={newImage.title ?? newImage.alt}
          loading="lazy"
          className="max-h-64 max-w-full rounded object-contain"
        />
      </figure>
    );
  }

  return (
    <div className="my-1.5 grid max-w-full grid-cols-1 gap-2 sm:grid-cols-2">
      {oldImage ? (
        <figure
          data-diff-del=""
          className="flex flex-col overflow-hidden rounded-md border border-rose-500/35 bg-rose-500/5 p-2"
        >
          <figcaption className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-rose-700 dark:text-rose-300">
            <span>{t.before}</span>
            {oldImage.alt ? <span className="truncate font-normal opacity-80">· {oldImage.alt}</span> : null}
          </figcaption>
          <img
            src={oldImage.src}
            alt={oldImage.alt}
            title={oldImage.title ?? oldImage.alt}
            loading="lazy"
            className="max-h-56 w-full rounded object-contain opacity-80"
          />
        </figure>
      ) : null}
      {newImage ? (
        <figure className="flex flex-col overflow-hidden rounded-md border border-emerald-500/40 bg-emerald-500/5 p-2">
          <figcaption className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
            <span>{t.after}</span>
            {newImage.alt ? <span className="truncate font-normal opacity-80">· {newImage.alt}</span> : null}
          </figcaption>
          <img
            src={newImage.src}
            alt={newImage.alt}
            title={newImage.title ?? newImage.alt}
            loading="lazy"
            className="max-h-56 w-full rounded object-contain"
          />
        </figure>
      ) : null}
    </div>
  );
}

function renderRunNode(
  text: string,
  style: InlineStyle,
  image: InlineImageData | undefined,
  key: string,
  imageTone?: "neutral" | "added" | "removed",
): ReactNode {
  let node: ReactNode = image ? (
    <ImageChip image={image} tone={imageTone} />
  ) : text === "\n" ? (
    <br />
  ) : (
    text
  );
  if (style.code) {
    node = (
      <code className="rounded bg-muted/80 px-1 py-0.5 font-mono text-[0.875em]">
        {node}
      </code>
    );
  }
  if (style.kbd) {
    node = (
      <kbd className="rounded border border-border bg-muted/70 px-1 py-0.5 font-mono text-[0.8em] shadow-2xs">
        {node}
      </kbd>
    );
  }
  if (style.mark) {
    node = (
      <mark className="rounded-xs bg-amber-300/35 px-0.5 text-inherit dark:bg-amber-400/25">
        {node}
      </mark>
    );
  }
  if (style.sup) node = <sup>{node}</sup>;
  if (style.sub) node = <sub>{node}</sub>;
  if (style.strike) node = <s>{node}</s>;
  if (style.italic) node = <em>{node}</em>;
  if (style.bold) node = <strong>{node}</strong>;
  if (style.href) {
    const kind = classifyHref(style.href);
    node = (
      <a
        href={style.href}
        title={style.linkTitle}
        data-diff-relative-link={kind === "relative" ? "" : undefined}
        className="underline decoration-muted-foreground/60 underline-offset-2 hover:decoration-foreground"
        {...(kind === "external" ? { target: "_blank", rel: "noreferrer noopener" } : {})}
      >
        {node}
      </a>
    );
  }
  return <span key={key}>{node}</span>;
}

function renderStyledRuns(
  runs: readonly StyledRun[],
  prefix: string,
  imageTone?: "neutral" | "added" | "removed",
): ReactNode {
  return runs.map((run, index) =>
    renderRunNode(run.text, run.style, run.image, `${prefix}-${index}`, imageTone),
  );
}

export function InlineDiffRuns({
  oldRuns,
  newRuns,
  side = "both",
}: {
  oldRuns: readonly StyledRun[];
  newRuns: readonly StyledRun[];
  side?: DiffSide;
}) {
  const t = useMessages(messages);

  const parts = useMemo(() => {
    const oldPlain = oldRuns.map((r) => r.text).join("");
    const newPlain = newRuns.map((r) => r.text).join("");
    const segments = diffInline(oldPlain, newPlain);
    let oldCursor = 0;
    let newCursor = 0;
    return segments.map((seg, index) => {
      if (seg.kind === "equal") {
        const oldSlice = sliceRuns(oldRuns, oldCursor, seg.text.length);
        const newSlice = sliceRuns(newRuns, newCursor, seg.text.length);
        oldCursor += seg.text.length;
        newCursor += seg.text.length;
        return {
          kind: "equal" as const,
          key: `eq-${index}`,
          aligned: alignEqualRunStyles(oldSlice, newSlice),
        };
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
        if (part.kind === "equal") {
          return part.aligned.map((item, idx) => {
            const key = `${part.key}-${idx}`;
            if (item.imageChanged) {
              return (
                <ImageComparisonCard
                  key={key}
                  oldImage={item.oldImage ?? null}
                  newImage={item.newImage ?? null}
                  side={side}
                />
              );
            }
            const style = side === "old" ? item.oldStyle : item.newStyle;
            const image = side === "old" ? item.oldImage : item.newImage;
            const node = renderRunNode(item.text, style, image, `${key}-inner`);
            if (item.changes.length > 0) {
              return (
                <span
                  key={key}
                  className="doc-review-diff-format-changed"
                  title={describeStyleChanges(item.changes, t)}
                >
                  {node}
                </span>
              );
            }
            return node;
          });
        }
        if (part.kind === "ins") {
          if (side === "old") return null;
          return (
            <ins key={part.key} data-diff-ins="" className="doc-review-diff-ins">
              {renderStyledRuns(part.runs, part.key, "added")}
            </ins>
          );
        }
        if (side === "new") return null;
        return (
          <del key={part.key} data-diff-del="" className="doc-review-diff-del">
            {renderStyledRuns(part.runs, part.key, "removed")}
          </del>
        );
      })}
    </>
  );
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

function alignClass(align: TableAlign): string {
  if (align === "center") return "text-center";
  if (align === "right") return "text-right";
  return "text-left";
}

function TableCellContent({
  cell,
  side,
  assetBaseUrl,
  linkDocument,
}: {
  cell: TableDiffCell;
  side: DiffSide;
  assetBaseUrl: string | null;
  linkDocument: MarkdownDocument;
}) {
  const oldRuns = useMemo(
    () => (cell.oldCell ? flattenInlineTokens(cell.oldCell.tokens ?? [], assetBaseUrl) : null),
    [cell.oldCell, assetBaseUrl],
  );
  const newRuns = useMemo(
    () => (cell.newCell ? flattenInlineTokens(cell.newCell.tokens ?? [], assetBaseUrl) : null),
    [cell.newCell, assetBaseUrl],
  );

  if (cell.kind === "added") {
    if (side === "old") return null;
    if (newRuns) return <>{renderStyledRuns(newRuns, "tc-add", "added")}</>;
    return cell.newCell ? (
      <Markdown
        content={rewriteImages(cell.newCell.text, assetBaseUrl)}
        experimental_document={linkDocument}
      />
    ) : null;
  }

  if (cell.kind === "removed") {
    if (side === "new") return null;
    if (oldRuns) return <>{renderStyledRuns(oldRuns, "tc-rm", "removed")}</>;
    return cell.oldCell ? (
      <Markdown
        content={rewriteImages(cell.oldCell.text, assetBaseUrl)}
        experimental_document={linkDocument}
      />
    ) : null;
  }

  if (cell.kind === "equal") {
    const chosenRuns = side === "old" ? oldRuns : newRuns;
    const chosenCell = side === "old" ? cell.oldCell : cell.newCell;
    if (chosenRuns) return <>{renderStyledRuns(chosenRuns, "tc-eq")}</>;
    return chosenCell ? (
      <Markdown
        content={rewriteImages(chosenCell.text, assetBaseUrl)}
        experimental_document={linkDocument}
      />
    ) : null;
  }

  // modified cell
  if (oldRuns && newRuns) {
    return <InlineDiffRuns oldRuns={oldRuns} newRuns={newRuns} side={side} />;
  }
  const fallbackCell = side === "old" ? cell.oldCell : cell.newCell;
  return fallbackCell ? (
    <Markdown
      content={rewriteImages(fallbackCell.text, assetBaseUrl)}
      experimental_document={linkDocument}
    />
  ) : null;
}

function TableDiffView({
  oldMarkdown,
  newMarkdown,
  side,
  assetBaseUrl,
  linkDocument,
}: {
  oldMarkdown: string;
  newMarkdown: string;
  side: DiffSide;
  assetBaseUrl: string | null;
  linkDocument: MarkdownDocument;
}) {
  const t = useMessages(messages);
  const diff = useMemo(
    () => diffMarkdownTable(oldMarkdown, newMarkdown),
    [oldMarkdown, newMarkdown],
  );

  if (!diff) {
    const fallback = side === "old" ? oldMarkdown : newMarkdown;
    return (
      <Markdown
        content={rewriteImages(fallback, assetBaseUrl)}
        experimental_document={linkDocument}
      />
    );
  }

  const visibleColumns = diff.columns
    .map((col, idx) => ({ col, idx }))
    .filter(({ col }) => {
      if (side === "old" && col.kind === "added") return false;
      if (side === "new" && col.kind === "removed") return false;
      return true;
    });

  const visibleRows = diff.rows.filter((row) => {
    if (side === "old" && row.kind === "added") return false;
    if (side === "new" && row.kind === "removed") return false;
    return true;
  });

  let lastNonRemovedColPos = -1;
  for (let i = visibleColumns.length - 1; i >= 0; i -= 1) {
    if (visibleColumns[i]!.col.kind !== "removed") {
      lastNonRemovedColPos = i;
      break;
    }
  }
  let lastNonRemovedRowPos = -1;
  for (let i = visibleRows.length - 1; i >= 0; i -= 1) {
    if (visibleRows[i]!.kind !== "removed") {
      lastNonRemovedRowPos = i;
      break;
    }
  }

  return (
    <div className="doc-review-diff-table-wrap my-1 overflow-x-auto rounded-md border border-border">
      <table className="doc-review-diff-table w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-border bg-muted/35">
            {visibleColumns.map(({ col, idx }, colPos) => {
              const headerCell = diff.header[idx]!;
              const isRemovedCol = col.kind === "removed";
              const isAddedCol = col.kind === "added";
              return (
                <th
                  key={`th-${idx}`}
                  data-diff-del={isRemovedCol ? "" : undefined}
                  className={cn(
                    "border-r border-border/60 px-3 py-2 font-semibold last:border-r-0",
                    alignClass(col.align),
                    colPos === lastNonRemovedColPos && "doc-review-diff-last-live-col",
                    isAddedCol && "doc-review-diff-col-added",
                    isRemovedCol && "doc-review-diff-col-removed",
                  )}
                >
                  <div className="inline-flex max-w-full items-center gap-1.5">
                    {isAddedCol ? (
                      <span
                        data-diff-del=""
                        className="inline-flex size-4 shrink-0 items-center justify-center rounded bg-emerald-500/20 text-[10px] font-bold text-emerald-700 select-none dark:text-emerald-300"
                        title={t.columnAdded}
                        aria-label={t.columnAdded}
                      >
                        +
                      </span>
                    ) : null}
                    {isRemovedCol ? (
                      <span
                        className="inline-flex size-4 shrink-0 items-center justify-center rounded bg-rose-500/20 text-[10px] font-bold text-rose-700 select-none dark:text-rose-300"
                        title={t.columnRemoved}
                        aria-label={t.columnRemoved}
                      >
                        −
                      </span>
                    ) : null}
                    <span className="min-w-0">
                      <TableCellContent
                        cell={headerCell}
                        side={side}
                        assetBaseUrl={assetBaseUrl}
                        linkDocument={linkDocument}
                      />
                    </span>
                  </div>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {visibleRows.map((row, rowIdx) => {
            const isRemovedRow = row.kind === "removed";
            const isAddedRow = row.kind === "added";
            return (
              <tr
                key={`tr-${rowIdx}`}
                data-diff-del={isRemovedRow ? "" : undefined}
                className={cn(
                  "border-b border-border/70 last:border-b-0",
                  rowIdx === lastNonRemovedRowPos && "doc-review-diff-last-live-row",
                  isAddedRow && "doc-review-diff-row-added",
                  isRemovedRow && "doc-review-diff-row-removed",
                )}
              >
                {visibleColumns.map(({ col, idx }, colPos) => {
                  const cell = row.cells[idx]!;
                  const isRemovedCol = col.kind === "removed";
                  const isAddedCol = col.kind === "added";
                  return (
                    <td
                      key={`td-${rowIdx}-${idx}`}
                      data-diff-del={isRemovedCol ? "" : undefined}
                      className={cn(
                        "border-r border-border/50 px-3 py-1.5 align-top last:border-r-0",
                        alignClass(col.align),
                        colPos === lastNonRemovedColPos && "doc-review-diff-last-live-col",
                        !isAddedRow && !isRemovedRow && isAddedCol && "doc-review-diff-col-added",
                        !isAddedRow && !isRemovedRow && isRemovedCol && "doc-review-diff-col-removed",
                      )}
                    >
                      <TableCellContent
                        cell={cell}
                        side={side}
                        assetBaseUrl={assetBaseUrl}
                        linkDocument={linkDocument}
                      />
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function TaskCheckbox({
  checked,
  changed,
  side,
}: {
  checked: boolean;
  changed?: boolean;
  side: DiffSide;
}) {
  const t = useMessages(messages);
  const title = changed
    ? checked
      ? t.checkboxChecked
      : t.checkboxUnchecked
    : undefined;
  return (
    <span
      data-diff-del={changed && side === "old" ? "" : undefined}
      title={title}
      aria-hidden="true"
      className={cn(
        "mr-2 inline-flex size-4 shrink-0 translate-y-[2px] items-center justify-center rounded-[4px] border align-baseline select-none",
        checked
          ? "border-primary bg-primary text-primary-foreground"
          : "border-muted-foreground/45 bg-background text-transparent",
        changed &&
          (side === "old"
            ? "ring-2 ring-rose-500/55 ring-offset-1 ring-offset-background"
            : "ring-2 ring-emerald-500/60 ring-offset-1 ring-offset-background"),
      )}
    >
      {checked ? <Icon name="Check" className="size-3" /> : null}
    </span>
  );
}

function NestedBlocksDiff({
  oldMarkdown,
  newMarkdown,
  side,
  assetBaseUrl,
  linkDocument,
  depth,
}: {
  oldMarkdown: string;
  newMarkdown: string;
  side: DiffSide;
  assetBaseUrl: string | null;
  linkDocument: MarkdownDocument;
  depth: number;
}) {
  const t = useMessages(messages);
  const nested = useMemo(
    () => diffMarkdownBlocks(oldMarkdown, newMarkdown),
    [oldMarkdown, newMarkdown],
  );

  if (nested.blocks.length === 0) return null;

  return (
    <div className="space-y-2">
      {nested.blocks.map((block, index) => {
        if (block.kind === "moved-from") {
          if (side === "new") return null;
          const preview = extractPreviewSnippet(block.oldBlock.rawMarkdown, 56);
          return (
            <div
              key={`nmf-${block.moveId}-${index}`}
              data-diff-del=""
              className="select-none"
            >
              <div className="doc-review-diff-moved-from-pill inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px]">
                <Icon name="MoveTo" className="size-3 shrink-0 opacity-75" />
                <span className="shrink-0 font-medium">{t.movedElsewhere}</span>
                {preview ? (
                  <span className="min-w-0 truncate opacity-75">
                    : &ldquo;{preview}&rdquo;
                  </span>
                ) : null}
              </div>
            </div>
          );
        }
        if (block.kind === "equal") {
          const md = rewriteImages(
            side === "old" ? block.oldBlock.markdown : block.newBlock.markdown,
            assetBaseUrl,
          );
          return <Markdown key={`neq-${index}`} content={md} experimental_document={linkDocument} />;
        }
        if (block.kind === "added") {
          if (side === "old") return null;
          return (
            <div key={`nadd-${index}`} className="doc-review-diff-nested-added rounded-sm px-2 py-1">
              <Markdown
                content={rewriteImages(block.newBlock.markdown, assetBaseUrl)}
                experimental_document={linkDocument}
              />
            </div>
          );
        }
        if (block.kind === "removed") {
          if (side === "new") return null;
          return (
            <div
              key={`nrm-${index}`}
              data-diff-del=""
              className="doc-review-diff-nested-removed rounded-sm px-2 py-1"
            >
              <Markdown
                content={rewriteImages(block.oldBlock.markdown, assetBaseUrl)}
                experimental_document={linkDocument}
              />
            </div>
          );
        }
        if (block.kind === "moved") {
          return (
            <div
              key={`nmov-${block.moveId}-${index}`}
              className="border-l-2 border-sky-500/60 pl-2"
            >
              <div data-diff-ui="" className="mb-1 flex items-center gap-1.5 select-none">
                <span className="doc-review-diff-moved-pill inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium">
                  <Icon name="MoveTo" className="size-3 shrink-0" />
                  {block.edited ? t.movedAndEdited : t.moved}
                </span>
              </div>
              {block.edited ? (
                <ModifiedBlockContent
                  oldMarkdown={block.oldBlock.markdown}
                  newMarkdown={block.newBlock.markdown}
                  oldRawMarkdown={block.oldBlock.rawMarkdown}
                  newRawMarkdown={block.newBlock.rawMarkdown}
                  side={side}
                  assetBaseUrl={assetBaseUrl}
                  linkDocument={linkDocument}
                  depth={depth + 1}
                />
              ) : (
                <Markdown
                  content={rewriteImages(
                    side === "old" ? block.oldBlock.markdown : block.newBlock.markdown,
                    assetBaseUrl,
                  )}
                  experimental_document={linkDocument}
                />
              )}
            </div>
          );
        }
        return (
          <div key={`nmod-${index}`}>
            <ModifiedBlockContent
              oldMarkdown={block.oldBlock.markdown}
              newMarkdown={block.newBlock.markdown}
              oldRawMarkdown={block.oldBlock.rawMarkdown}
              newRawMarkdown={block.newBlock.rawMarkdown}
              side={side}
              assetBaseUrl={assetBaseUrl}
              linkDocument={linkDocument}
              depth={depth + 1}
            />
          </div>
        );
      })}
    </div>
  );
}

function ListDiffView({
  oldList,
  newList,
  oldDefs,
  newDefs,
  side,
  assetBaseUrl,
  linkDocument,
  depth,
}: {
  oldList: Tokens.List;
  newList: Tokens.List;
  oldDefs: string;
  newDefs: string;
  side: DiffSide;
  assetBaseUrl: string | null;
  linkDocument: MarkdownDocument;
  depth: number;
}) {
  const t = useMessages(messages);
  const entries = useMemo(
    () => diffListItems(oldList.items, newList.items),
    [oldList.items, newList.items],
  );
  const listKindChanged = Boolean(oldList.ordered) !== Boolean(newList.ordered);
  const activeList = side === "old" ? oldList : newList;
  const ListTag = activeList.ordered ? "ol" : "ul";
  const listStart =
    activeList.ordered && typeof activeList.start === "number" ? activeList.start : undefined;

  const visibleEntries = entries.filter((entry) => {
    if (side === "old" && entry.kind === "added") return false;
    if (side === "new" && entry.kind === "removed") return false;
    return true;
  });

  const allTaskItems =
    visibleEntries.length > 0 &&
    visibleEntries.every((entry) => {
      if (entry.kind === "modified") {
        return Boolean(side === "old" ? entry.oldItem.task : entry.newItem.task);
      }
      return Boolean(entry.item.task);
    });

  return (
    <div className="space-y-1">
      {listKindChanged && side !== "old" ? (
        <div data-diff-del="" className="select-none">
          <span className="doc-review-diff-meta-pill">
            {oldList.ordered ? t.orderedToBulleted : t.bulletedToOrdered}
          </span>
        </div>
      ) : null}
      <ListTag
        start={listStart}
        className={cn(
          "space-y-1.5 text-sm leading-relaxed",
          allTaskItems
            ? "list-none pl-1"
            : activeList.ordered
              ? "list-decimal pl-5"
              : "list-disc pl-5",
        )}
      >
        {visibleEntries.map((entry, index) => {
          if (entry.kind === "removed") {
            const split = splitListItemTokens(entry.item);
            const runs = split.leadInlineTokens
              ? flattenInlineTokens(split.leadInlineTokens, assetBaseUrl)
              : null;
            const nestedMd = appendDefinitions(split.nestedMarkdown, oldDefs);
            return (
              <li
                key={`rm-${index}`}
                data-diff-del=""
                className={cn(
                  "doc-review-diff-item-removed rounded-sm px-1.5 py-0.5",
                  entry.item.task && !allTaskItems && "list-none -ml-4",
                )}
              >
                <div className="min-w-0">
                  {entry.item.task ? (
                    <TaskCheckbox checked={Boolean(entry.item.checked)} side={side} />
                  ) : null}
                  {runs ? (
                    split.isLoose ? (
                      <p className="inline">{renderStyledRuns(runs, `rm-${index}`, "removed")}</p>
                    ) : (
                      renderStyledRuns(runs, `rm-${index}`, "removed")
                    )
                  ) : split.leadInlineTokens !== null ? (
                    <Markdown
                      content={rewriteImages(appendDefinitions(entry.item.text, oldDefs), assetBaseUrl)}
                      experimental_document={linkDocument}
                    />
                  ) : null}
                  {nestedMd ? (
                    <div className="mt-1.5">
                      <Markdown
                        content={rewriteImages(nestedMd, assetBaseUrl)}
                        experimental_document={linkDocument}
                      />
                    </div>
                  ) : null}
                </div>
              </li>
            );
          }

          if (entry.kind === "added") {
            const split = splitListItemTokens(entry.item);
            const runs = split.leadInlineTokens
              ? flattenInlineTokens(split.leadInlineTokens, assetBaseUrl)
              : null;
            const nestedMd = appendDefinitions(split.nestedMarkdown, newDefs);
            return (
              <li
                key={`add-${index}`}
                className={cn(
                  "doc-review-diff-item-added rounded-sm px-1.5 py-0.5",
                  entry.item.task && !allTaskItems && "list-none -ml-4",
                )}
              >
                <div className="min-w-0">
                  {entry.item.task ? (
                    <TaskCheckbox checked={Boolean(entry.item.checked)} side={side} />
                  ) : null}
                  {runs ? (
                    split.isLoose ? (
                      <p className="inline">{renderStyledRuns(runs, `add-${index}`, "added")}</p>
                    ) : (
                      renderStyledRuns(runs, `add-${index}`, "added")
                    )
                  ) : split.leadInlineTokens !== null ? (
                    <Markdown
                      content={rewriteImages(appendDefinitions(entry.item.text, newDefs), assetBaseUrl)}
                      experimental_document={linkDocument}
                    />
                  ) : null}
                  {nestedMd ? (
                    <div className="mt-1.5">
                      <Markdown
                        content={rewriteImages(nestedMd, assetBaseUrl)}
                        experimental_document={linkDocument}
                      />
                    </div>
                  ) : null}
                </div>
              </li>
            );
          }

          if (entry.kind === "equal") {
            const split = splitListItemTokens(entry.item);
            const runs = split.leadInlineTokens
              ? flattenInlineTokens(split.leadInlineTokens, assetBaseUrl)
              : null;
            const defs = side === "old" ? oldDefs : newDefs;
            const nestedMd = appendDefinitions(split.nestedMarkdown, defs);
            return (
              <li
                key={`eq-${index}`}
                className={cn(
                  "px-1 py-0.5",
                  entry.item.task && !allTaskItems && "list-none -ml-4",
                )}
              >
                <div className="min-w-0">
                  {entry.item.task ? (
                    <TaskCheckbox checked={Boolean(entry.item.checked)} side={side} />
                  ) : null}
                  {runs ? (
                    split.isLoose ? (
                      <p className="inline">{renderStyledRuns(runs, `eq-${index}`)}</p>
                    ) : (
                      renderStyledRuns(runs, `eq-${index}`)
                    )
                  ) : split.leadInlineTokens !== null ? (
                    <Markdown
                      content={rewriteImages(appendDefinitions(entry.item.text, defs), assetBaseUrl)}
                      experimental_document={linkDocument}
                    />
                  ) : null}
                  {nestedMd ? (
                    <div className="mt-1.5">
                      <Markdown
                        content={rewriteImages(nestedMd, assetBaseUrl)}
                        experimental_document={linkDocument}
                      />
                    </div>
                  ) : null}
                </div>
              </li>
            );
          }

          // modified list item (supports recursive nested lists/blocks & task toggles)
          const oldSplit = splitListItemTokens(entry.oldItem);
          const newSplit = splitListItemTokens(entry.newItem);
          const oldRuns = oldSplit.leadInlineTokens
            ? flattenInlineTokens(oldSplit.leadInlineTokens, assetBaseUrl)
            : null;
          const newRuns = newSplit.leadInlineTokens
            ? flattenInlineTokens(newSplit.leadInlineTokens, assetBaseUrl)
            : null;
          const displayItem = side === "old" ? entry.oldItem : entry.newItem;
          const isLoose = oldSplit.isLoose || newSplit.isLoose;
          const hasNested = Boolean(oldSplit.nestedMarkdown || newSplit.nestedMarkdown);

          return (
            <li
              key={`mod-${index}`}
              className={cn(
                "px-1 py-0.5",
                displayItem.task && !allTaskItems && "list-none -ml-4",
              )}
            >
              <div className="min-w-0">
                {displayItem.task ? (
                  <TaskCheckbox
                    checked={Boolean(displayItem.checked)}
                    changed={entry.checkboxChanged}
                    side={side}
                  />
                ) : null}
                {oldRuns && newRuns ? (
                  isLoose ? (
                    <p className="inline">
                      <InlineDiffRuns oldRuns={oldRuns} newRuns={newRuns} side={side} />
                    </p>
                  ) : (
                    <InlineDiffRuns oldRuns={oldRuns} newRuns={newRuns} side={side} />
                  )
                ) : (
                  <Markdown
                    content={rewriteImages(
                      appendDefinitions(displayItem.text, side === "old" ? oldDefs : newDefs),
                      assetBaseUrl,
                    )}
                    experimental_document={linkDocument}
                  />
                )}
                {hasNested && depth < MAX_NESTED_DIFF_DEPTH ? (
                  <div className="mt-1.5">
                    <NestedBlocksDiff
                      oldMarkdown={appendDefinitions(oldSplit.nestedMarkdown, oldDefs)}
                      newMarkdown={appendDefinitions(newSplit.nestedMarkdown, newDefs)}
                      side={side}
                      assetBaseUrl={assetBaseUrl}
                      linkDocument={linkDocument}
                      depth={depth + 1}
                    />
                  </div>
                ) : hasNested ? (
                  <div className="mt-1.5">
                    <Markdown
                      content={rewriteImages(
                        appendDefinitions(
                          side === "old" ? oldSplit.nestedMarkdown : newSplit.nestedMarkdown,
                          side === "old" ? oldDefs : newDefs,
                        ),
                        assetBaseUrl,
                      )}
                      experimental_document={linkDocument}
                    />
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ListTag>
    </div>
  );
}

const CALLOUT_STYLES: Readonly<
  Record<CalloutType, { icon: string; border: string; title: string; bg: string }>
> = {
  NOTE: {
    icon: "Info",
    border: "border-sky-500/70",
    title: "text-sky-700 dark:text-sky-300",
    bg: "bg-sky-500/5",
  },
  TIP: {
    icon: "Star",
    border: "border-emerald-500/70",
    title: "text-emerald-700 dark:text-emerald-300",
    bg: "bg-emerald-500/5",
  },
  IMPORTANT: {
    icon: "AlertCircle",
    border: "border-violet-500/70",
    title: "text-violet-700 dark:text-violet-300",
    bg: "bg-violet-500/5",
  },
  WARNING: {
    icon: "AlertTriangle",
    border: "border-amber-500/75",
    title: "text-amber-700 dark:text-amber-300",
    bg: "bg-amber-500/6",
  },
  CAUTION: {
    icon: "AlertTriangle",
    border: "border-rose-500/75",
    title: "text-rose-700 dark:text-rose-300",
    bg: "bg-rose-500/6",
  },
};

function BlockquoteDiffView({
  oldQuote,
  newQuote,
  oldDefs,
  newDefs,
  side,
  assetBaseUrl,
  linkDocument,
  depth,
}: {
  oldQuote: Tokens.Blockquote;
  newQuote: Tokens.Blockquote;
  oldDefs: string;
  newDefs: string;
  side: DiffSide;
  assetBaseUrl: string | null;
  linkDocument: MarkdownDocument;
  depth: number;
}) {
  const t = useMessages(messages);
  const oldCallout = parseCalloutBlockquote(oldQuote.text ?? "");
  const newCallout = parseCalloutBlockquote(newQuote.text ?? "");
  const activeCallout = side === "old" ? oldCallout : newCallout;
  const oldBody = appendDefinitions(oldCallout ? oldCallout.bodyMarkdown : (oldQuote.text ?? ""), oldDefs);
  const newBody = appendDefinitions(newCallout ? newCallout.bodyMarkdown : (newQuote.text ?? ""), newDefs);

  if (activeCallout) {
    const theme = CALLOUT_STYLES[activeCallout.calloutType];
    const typeChanged =
      oldCallout && newCallout && oldCallout.calloutType !== newCallout.calloutType;
    return (
      <blockquote
        className={cn(
          "rounded-r-md border-l-3 px-3.5 py-2.5 text-sm leading-relaxed",
          theme.border,
          theme.bg,
        )}
      >
        <div className={cn("mb-1.5 flex items-center gap-1.5 text-xs font-semibold", theme.title)}>
          <Icon name={theme.icon} className="size-3.5 shrink-0" />
          <span>{t.calloutTitle(activeCallout.calloutType)}</span>
          {typeChanged && side !== "old" ? (
            <span data-diff-del="" className="doc-review-diff-meta-pill ml-1 font-normal select-none">
              {t.calloutTitle(oldCallout.calloutType)} → {t.calloutTitle(newCallout.calloutType)}
            </span>
          ) : null}
        </div>
        <NestedBlocksDiff
          oldMarkdown={oldBody}
          newMarkdown={newBody}
          side={side}
          assetBaseUrl={assetBaseUrl}
          linkDocument={linkDocument}
          depth={depth}
        />
      </blockquote>
    );
  }

  return (
    <blockquote className="border-l-2 border-border/80 pl-4 text-sm leading-relaxed text-muted-foreground">
      <NestedBlocksDiff
        oldMarkdown={oldBody}
        newMarkdown={newBody}
        side={side}
        assetBaseUrl={assetBaseUrl}
        linkDocument={linkDocument}
        depth={depth}
      />
    </blockquote>
  );
}

function CodeBlockDiffView({
  oldCodeTok,
  newCodeTok,
  oldMarkdown,
  newMarkdown,
  side,
  linkDocument,
}: {
  oldCodeTok: Tokens.Code;
  newCodeTok: Tokens.Code;
  oldMarkdown: string;
  newMarkdown: string;
  side: DiffSide;
  linkDocument: MarkdownDocument;
}) {
  const t = useMessages(messages);
  const oldCode = useMemo(() => normalizeLineEndings(oldCodeTok.text), [oldCodeTok.text]);
  const newCode = useMemo(() => normalizeLineEndings(newCodeTok.text), [newCodeTok.text]);
  const oldLang = (oldCodeTok.lang ?? "").trim();
  const newLang = (newCodeTok.lang ?? "").trim();
  const langChanged = oldLang !== newLang;
  const path = useMemo(() => codeLanguagePath(newLang || oldLang), [newLang, oldLang]);

  const patch = useMemo(
    () => (side === "both" ? buildUnifiedPatch(oldCode, newCode, path, path, 3) : ""),
    [side, oldCode, newCode, path],
  );

  const lineOps = useMemo(
    () => (side !== "both" ? diffLines(oldCode, newCode).ops : null),
    [side, oldCode, newCode],
  );

  if (side === "both") {
    if (!patch) {
      return (
        <div className="space-y-1">
          {langChanged ? (
            <div data-diff-del="" className="select-none">
              <span className="doc-review-diff-meta-pill">
                {t.codeLangChanged(oldLang, newLang)}
              </span>
            </div>
          ) : null}
          <Markdown content={newMarkdown} experimental_document={linkDocument} />
        </div>
      );
    }

    return (
      <div
        data-diff-code-opaque=""
        className="doc-review-diff-code-block overflow-hidden rounded-md border border-border"
      >
        {langChanged ? (
          <div
            data-diff-del=""
            className="flex items-center justify-between border-b border-border bg-muted/40 px-2.5 py-1 text-[11px] text-muted-foreground select-none"
          >
            <span>{t.codeLangChanged(oldLang, newLang)}</span>
          </div>
        ) : null}
        <Diff
          path={path}
          patch={patch}
          view="unified"
          overflow="scroll"
          showLineNumbers={true}
          experimental_fullFileContents={{
            old: { path, content: oldCode },
            new: { path, content: newCode },
          }}
        />
      </div>
    );
  }

  // Split mode: render clean single-side line-tinted code block (no duplicated unified diff).
  if (!lineOps || oldCode === newCode) {
    return (
      <Markdown
        content={side === "old" ? oldMarkdown : newMarkdown}
        experimental_document={linkDocument}
      />
    );
  }

  const sideLines = lineOps.filter((op) =>
    side === "old" ? op.kind !== "ins" : op.kind !== "del",
  );
  const displayLang = side === "old" ? oldLang : newLang;

  return (
    <div className="doc-review-diff-code-block overflow-hidden rounded-md border border-border bg-muted/25">
      {displayLang ? (
        <div className="border-b border-border/70 bg-muted/40 px-2.5 py-1 font-mono text-[11px] text-muted-foreground select-none">
          {displayLang}
        </div>
      ) : null}
      <pre className="overflow-x-auto py-2 font-mono text-xs leading-relaxed">
        <code>
          {sideLines.map((op, idx) => (
            <div
              key={idx}
              className={cn(
                "px-3 whitespace-pre",
                op.kind === "del" && "doc-review-diff-code-del",
                op.kind === "ins" && "doc-review-diff-code-ins",
              )}
            >
              {op.text.replace(/\n$/, "") || " "}
            </div>
          ))}
        </code>
      </pre>
    </div>
  );
}

export interface ModifiedBlockContentProps {
  oldMarkdown: string;
  newMarkdown: string;
  oldRawMarkdown: string;
  newRawMarkdown: string;
  side?: DiffSide;
  assetBaseUrl: string | null;
  linkDocument: MarkdownDocument;
  depth?: number;
}

/**
 * Shared structured renderer for any modified/moved block across both Inline
 * (`side="both"`) and Split (`side="old"` / `side="new"`) modes.
 */
export const ModifiedBlockContent = memo(function ModifiedBlockContent({
  oldMarkdown,
  newMarkdown,
  oldRawMarkdown,
  newRawMarkdown,
  side = "both",
  assetBaseUrl,
  linkDocument,
  depth = 0,
}: ModifiedBlockContentProps) {
  const t = useMessages(messages);

  const oldRenderedMd = useMemo(
    () => rewriteImages(oldMarkdown, assetBaseUrl),
    [oldMarkdown, assetBaseUrl],
  );
  const newRenderedMd = useMemo(
    () => rewriteImages(newMarkdown, assetBaseUrl),
    [newMarkdown, assetBaseUrl],
  );

  return useMemo((): ReactNode => {
    const oldTok = primaryToken(oldMarkdown);
    const newTok = primaryToken(newMarkdown);

    // 1. Headings (with depth-change pill H2 -> H3)
    if (oldTok && newTok && oldTok.type === "heading" && newTok.type === "heading") {
      const oldHeading = oldTok as Tokens.Heading;
      const newHeading = newTok as Tokens.Heading;
      const oldRuns = flattenInlineTokens(oldHeading.tokens ?? [], assetBaseUrl);
      const newRuns = flattenInlineTokens(newHeading.tokens ?? [], assetBaseUrl);
      if (oldRuns && newRuns) {
        const depthChanged = oldHeading.depth !== newHeading.depth;
        const headingDepth = side === "old" ? oldHeading.depth : newHeading.depth;
        return (
          <HeadingElement depth={headingDepth}>
            <InlineDiffRuns oldRuns={oldRuns} newRuns={newRuns} side={side} />
            {depthChanged && side !== "old" ? (
              <span
                data-diff-del=""
                className="doc-review-diff-meta-pill ml-2 align-middle font-normal tracking-normal select-none"
              >
                {t.headingChanged(oldHeading.depth, newHeading.depth)}
              </span>
            ) : null}
          </HeadingElement>
        );
      }
    }

    // 2. Standalone image paragraphs -> Before / After image card
    const oldStandaloneImg = isStandaloneImageParagraph(oldTok);
    const newStandaloneImg = isStandaloneImageParagraph(newTok);
    if (oldStandaloneImg && newStandaloneImg) {
      const oldSrc = resolveImageSrc(oldStandaloneImg.href, assetBaseUrl);
      const newSrc = resolveImageSrc(newStandaloneImg.href, assetBaseUrl);
      if (oldSrc && newSrc) {
        return (
          <ImageComparisonCard
            oldImage={{
              src: oldSrc,
              rawHref: oldStandaloneImg.href,
              alt: oldStandaloneImg.text ?? "",
              title: oldStandaloneImg.title || undefined,
            }}
            newImage={{
              src: newSrc,
              rawHref: newStandaloneImg.href,
              alt: newStandaloneImg.text ?? "",
              title: newStandaloneImg.title || undefined,
            }}
            side={side}
          />
        );
      }
    }

    // 3. Paragraphs (with heavy-rewrite cutoff)
    if (oldTok && newTok && oldTok.type === "paragraph" && newTok.type === "paragraph") {
      const oldRuns = flattenInlineTokens((oldTok as Tokens.Paragraph).tokens ?? [], assetBaseUrl);
      const newRuns = flattenInlineTokens((newTok as Tokens.Paragraph).tokens ?? [], assetBaseUrl);
      if (oldRuns && newRuns) {
        const oldPlain = oldRuns.map((r) => r.text).join("");
        const newPlain = newRuns.map((r) => r.text).join("");
        const heavy = isHeavyRewrite(diffInline(oldPlain, newPlain));
        if (heavy) {
          if (side === "old") {
            return (
              <p className="doc-review-diff-rewrite-old rounded-sm px-2 py-1 text-sm leading-relaxed">
                {renderStyledRuns(oldRuns, "rw-old", "removed")}
              </p>
            );
          }
          if (side === "new") {
            return (
              <p className="doc-review-diff-rewrite-new rounded-sm px-2 py-1 text-sm leading-relaxed">
                {renderStyledRuns(newRuns, "rw-new", "added")}
              </p>
            );
          }
          return (
            <div className="space-y-1.5">
              <p
                data-diff-del=""
                className="doc-review-diff-rewrite-old rounded-sm px-2 py-1 text-sm leading-relaxed"
              >
                {renderStyledRuns(oldRuns, "rw-old", "removed")}
              </p>
              <p className="doc-review-diff-rewrite-new rounded-sm px-2 py-1 text-sm leading-relaxed">
                {renderStyledRuns(newRuns, "rw-new", "added")}
              </p>
            </div>
          );
        }
        return (
          <p className="text-sm leading-relaxed">
            <InlineDiffRuns oldRuns={oldRuns} newRuns={newRuns} side={side} />
          </p>
        );
      }
    }

    // 4. Tables -> 2D structured rendered table diff
    if (oldTok && newTok && oldTok.type === "table" && newTok.type === "table") {
      return (
        <TableDiffView
          oldMarkdown={oldMarkdown}
          newMarkdown={newMarkdown}
          side={side}
          assetBaseUrl={assetBaseUrl}
          linkDocument={linkDocument}
        />
      );
    }

    // 5. Blockquotes & GitHub Callouts (recursive)
    if (
      oldTok &&
      newTok &&
      oldTok.type === "blockquote" &&
      newTok.type === "blockquote" &&
      depth < MAX_NESTED_DIFF_DEPTH
    ) {
      return (
        <BlockquoteDiffView
          oldQuote={oldTok as Tokens.Blockquote}
          newQuote={newTok as Tokens.Blockquote}
          oldDefs={extractLinkDefinitions(oldMarkdown)}
          newDefs={extractLinkDefinitions(newMarkdown)}
          side={side}
          assetBaseUrl={assetBaseUrl}
          linkDocument={linkDocument}
          depth={depth}
        />
      );
    }

    // 6. Lists & Task Lists (recursive)
    if (oldTok && newTok && oldTok.type === "list" && newTok.type === "list") {
      return (
        <ListDiffView
          oldList={oldTok as Tokens.List}
          newList={newTok as Tokens.List}
          oldDefs={extractLinkDefinitions(oldMarkdown)}
          newDefs={extractLinkDefinitions(newMarkdown)}
          side={side}
          assetBaseUrl={assetBaseUrl}
          linkDocument={linkDocument}
          depth={depth}
        />
      );
    }

    // 7. Fenced code blocks -> single embedded experimental_Diff (no duplication!)
    if (oldTok && newTok && oldTok.type === "code" && newTok.type === "code") {
      return (
        <CodeBlockDiffView
          oldCodeTok={oldTok as Tokens.Code}
          newCodeTok={newTok as Tokens.Code}
          oldMarkdown={oldRenderedMd}
          newMarkdown={newRenderedMd}
          side={side}
          linkDocument={linkDocument}
        />
      );
    }

    // 8. Rare fallback (unsupported raw HTML block or mismatched block kinds):
    // show old rendered block tinted rose above new rendered block tinted emerald — never raw LineDiffDrawer!
    if (side === "old") {
      return (
        <div className="doc-review-diff-rewrite-old rounded-sm px-2 py-1">
          <Markdown content={oldRenderedMd} experimental_document={linkDocument} />
        </div>
      );
    }
    if (side === "new") {
      return (
        <div className="doc-review-diff-rewrite-new rounded-sm px-2 py-1">
          <Markdown content={newRenderedMd} experimental_document={linkDocument} />
        </div>
      );
    }
    if (oldRawMarkdown.trim() === newRawMarkdown.trim()) {
      return <Markdown content={newRenderedMd} experimental_document={linkDocument} />;
    }
    return (
      <div className="space-y-2">
        <div data-diff-del="" className="doc-review-diff-rewrite-old rounded-sm px-2 py-1">
          <Markdown content={oldRenderedMd} experimental_document={linkDocument} />
        </div>
        <div className="doc-review-diff-rewrite-new rounded-sm px-2 py-1">
          <Markdown content={newRenderedMd} experimental_document={linkDocument} />
        </div>
      </div>
    );
  }, [
    oldMarkdown,
    newMarkdown,
    oldRawMarkdown,
    newRawMarkdown,
    oldRenderedMd,
    newRenderedMd,
    side,
    assetBaseUrl,
    linkDocument,
    depth,
    t,
  ]);
});

const RemovedGroupBlock = memo(function RemovedGroupBlock({
  group,
  assetBaseUrl,
  linkDocument,
  isActive,
}: {
  group: RemovedBlockGroup;
  assetBaseUrl: string | null;
  linkDocument: MarkdownDocument;
  isActive: boolean;
}) {
  const t = useMessages(messages);
  const autoCollapsed = group.blocks.length > 1 || group.totalLines > REMOVED_AUTO_COLLAPSE_LINES;
  const [expanded, setExpanded] = useState(!autoCollapsed);

  const renderedBlocks = useMemo(
    () =>
      group.blocks.map((block) => ({
        changeIndex: block.changeIndex,
        start: block.oldBlock.start,
        markdown: rewriteImages(block.oldBlock.markdown, assetBaseUrl),
      })),
    [group.blocks, assetBaseUrl],
  );

  return (
    <div
      data-diff-change={group.firstChangeIndex}
      data-diff-del=""
      className={cn(
        "doc-review-diff-removed-wrap",
        expanded && "doc-review-diff-gutter-removed",
        isActive && "doc-review-diff-active",
      )}
    >
      {!expanded ? (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="doc-review-diff-removed-pill inline-flex max-w-full items-center gap-1.5 rounded-md border px-2.5 py-1 text-left text-xs transition-colors"
        >
          <Icon name="ChevronRight" className="size-3.5 shrink-0" />
          <span className="shrink-0 font-medium">{t.removedLines(group.totalLines)}</span>
          {group.preview ? (
            <span className="min-w-0 truncate opacity-70">
              : &ldquo;{group.preview}&rdquo;
            </span>
          ) : null}
          <span className="shrink-0 opacity-75">— {t.show}</span>
        </button>
      ) : (
        <div className="doc-review-diff-removed">
          {autoCollapsed ? (
            <div className="mb-1.5 flex items-center justify-between text-[11px] text-rose-700 select-none dark:text-rose-300">
              <span className="font-medium">{t.removedLines(group.totalLines)}</span>
              <button
                type="button"
                onClick={() => setExpanded(false)}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-rose-500/15"
              >
                <Icon name="ChevronDown" className="size-3" />
                {t.hide}
              </button>
            </div>
          ) : null}
          <div className="doc-review-diff-removed-body space-y-2.5">
            {renderedBlocks.map((item, idx) => (
              <div key={`${item.start}-${idx}`}>
                <Markdown content={item.markdown} experimental_document={linkDocument} />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
});

const MovedFromBlock = memo(function MovedFromBlock({
  block,
}: {
  block: Extract<DiffBlock, { kind: "moved-from" }>;
}) {
  const t = useMessages(messages);
  const preview = useMemo(
    () => extractPreviewSnippet(block.oldBlock.rawMarkdown, 56),
    [block.oldBlock.rawMarkdown],
  );
  return (
    <div data-diff-del="" className="doc-review-diff-moved-from-wrap select-none">
      <div className="doc-review-diff-moved-from-pill inline-flex max-w-full items-center gap-1.5 rounded-md border px-2.5 py-0.5 text-xs">
        <Icon name="MoveTo" className="size-3 shrink-0 opacity-75" />
        <span className="shrink-0 font-medium">{t.movedElsewhere}</span>
        {preview ? <span className="min-w-0 truncate opacity-75">: &ldquo;{preview}&rdquo;</span> : null}
      </div>
    </div>
  );
});

const MovedDiffBlock = memo(function MovedDiffBlock({
  block,
  assetBaseUrl,
  linkDocument,
  isActive,
}: {
  block: Extract<DiffBlock, { kind: "moved" }>;
  assetBaseUrl: string | null;
  linkDocument: MarkdownDocument;
  isActive: boolean;
}) {
  const t = useMessages(messages);
  const renderedMarkdown = useMemo(
    () => rewriteImages(block.newBlock.markdown, assetBaseUrl),
    [block.newBlock.markdown, assetBaseUrl],
  );

  return (
    <div
      data-diff-change={block.changeIndex}
      className={cn(
        "doc-review-diff-moved",
        isActive && "doc-review-diff-active",
      )}
    >
      <div className="mb-1 flex items-center gap-1.5 select-none">
        <span className="doc-review-diff-moved-pill inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium">
          <Icon name="MoveTo" className="size-3 shrink-0" />
          {block.edited ? t.movedAndEdited : t.moved}
        </span>
      </div>
      <div
        data-block=""
        data-start={block.newBlock.start}
        data-end={block.newBlock.end}
        className="doc-review-block"
      >
        {block.edited ? (
          <ModifiedBlockContent
            oldMarkdown={block.oldBlock.markdown}
            newMarkdown={block.newBlock.markdown}
            oldRawMarkdown={block.oldBlock.rawMarkdown}
            newRawMarkdown={block.newBlock.rawMarkdown}
            side="both"
            assetBaseUrl={assetBaseUrl}
            linkDocument={linkDocument}
          />
        ) : (
          <Markdown content={renderedMarkdown} experimental_document={linkDocument} />
        )}
      </div>
    </div>
  );
});

const ModifiedDiffBlock = memo(function ModifiedDiffBlock({
  block,
  assetBaseUrl,
  linkDocument,
  isActive,
}: {
  block: Extract<DiffBlock, { kind: "modified" }>;
  assetBaseUrl: string | null;
  linkDocument: MarkdownDocument;
  isActive: boolean;
}) {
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
      <ModifiedBlockContent
        oldMarkdown={block.oldBlock.markdown}
        newMarkdown={block.newBlock.markdown}
        oldRawMarkdown={block.oldBlock.rawMarkdown}
        newRawMarkdown={block.newBlock.rawMarkdown}
        side="both"
        assetBaseUrl={assetBaseUrl}
        linkDocument={linkDocument}
      />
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
  activeChangeIndex: number | null;
  diffResult?: MarkdownDiffResult;
}

export function MarkdownDiffBlocks({
  diffKey,
  oldContent,
  newContent,
  assetBaseUrl,
  linkDocument,
  activeChangeIndex,
  diffResult,
}: MarkdownDiffBlocksProps) {
  const t = useMessages(messages);
  const computed = useMemo(
    () => diffResult ?? diffMarkdownBlocks(oldContent, newContent),
    [diffResult, oldContent, newContent],
  );
  const grouped = useMemo(() => groupDiffBlocks(computed.blocks), [computed.blocks]);

  if (grouped.length === 0) {
    return <p className="text-sm text-muted-foreground">{t.empty}</p>;
  }

  const keyPrefix = diffKey ? `${diffKey}:` : "";

  return (
    <>
      {grouped.map((item, index) => {
        if (item.kind === "equal") {
          return (
            <EqualDiffBlock
              key={`eq:${item.newBlock.start}:${index}`}
              block={item}
              assetBaseUrl={assetBaseUrl}
              linkDocument={linkDocument}
            />
          );
        }
        if (item.kind === "moved-from") {
          return (
            <MovedFromBlock
              key={`${keyPrefix}mf:${item.moveId}:${item.oldBlock.start}`}
              block={item}
            />
          );
        }
        if (item.kind === "removed-group") {
          const isActive = activeChangeIndex === item.firstChangeIndex;
          return (
            <RemovedGroupBlock
              key={`${keyPrefix}rmg:${item.firstChangeIndex}:${item.blocks.length}`}
              group={item}
              assetBaseUrl={assetBaseUrl}
              linkDocument={linkDocument}
              isActive={isActive}
            />
          );
        }
        const isActive = activeChangeIndex === item.changeIndex;
        if (item.kind === "added") {
          return (
            <AddedDiffBlock
              key={`add:${item.newBlock.start}:${item.changeIndex}`}
              block={item}
              assetBaseUrl={assetBaseUrl}
              linkDocument={linkDocument}
              isActive={isActive}
            />
          );
        }
        if (item.kind === "moved") {
          return (
            <MovedDiffBlock
              key={`${keyPrefix}mov:${item.newBlock.start}:${item.changeIndex}`}
              block={item}
              assetBaseUrl={assetBaseUrl}
              linkDocument={linkDocument}
              isActive={isActive}
            />
          );
        }
        return (
          <ModifiedDiffBlock
            key={`${keyPrefix}mod:${item.newBlock.start}:${item.changeIndex}`}
            block={item}
            assetBaseUrl={assetBaseUrl}
            linkDocument={linkDocument}
            isActive={isActive}
          />
        );
      })}
    </>
  );
}
