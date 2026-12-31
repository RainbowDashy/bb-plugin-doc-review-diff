// Side-by-side (Split) rendered Markdown Diff: 2-column row-aligned grid
// showing Baseline (Left, read-only with data-diff-del="") against Target
// (Right, preserving [data-block]/[data-start]/[data-end] so inline commenting
// and margin pins continue to work natively).
import { memo, useMemo } from "react";
import { Markdown } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { defineMessages, useMessages } from "@/lib/i18n";
import {
  diffMarkdownBlocks,
  type DiffBlock,
  type MarkdownDiffResult,
} from "../src/md-diff";
import { ModifiedBlockContent } from "./markdown-diff-blocks";
import { extractPreviewSnippet } from "./markdown-diff-helpers";
import { rewriteImages } from "./md-blocks";
import type { MarkdownDocument } from "./markdown-doc";

const messages = defineMessages(
  {
    baseline: "Baseline",
    target: "Current",
    empty: "This file is empty.",
    moved: "Moved",
    movedAndEdited: "Moved & edited",
    movedElsewhere: "Moved elsewhere",
  },
  {
    baseline: "Базовая версия",
    target: "Текущая",
    empty: "Файл пустой.",
    moved: "Перемещено",
    movedAndEdited: "Перемещено и изменено",
    movedElsewhere: "Перемещено в другое место",
  },
);

const SplitRow = memo(function SplitRow({
  block,
  assetBaseUrl,
  linkDocument,
  isActive,
}: {
  block: DiffBlock;
  assetBaseUrl: string | null;
  linkDocument: MarkdownDocument;
  isActive: boolean;
}) {
  const t = useMessages(messages);

  const oldMd = useMemo(
    () =>
      "oldBlock" in block ? rewriteImages(block.oldBlock.markdown, assetBaseUrl) : "",
    [block, assetBaseUrl],
  );
  const newMd = useMemo(
    () =>
      "newBlock" in block ? rewriteImages(block.newBlock.markdown, assetBaseUrl) : "",
    [block, assetBaseUrl],
  );

  if (block.kind === "equal") {
    return (
      <div className="doc-review-split-row grid grid-cols-2">
        <div
          data-diff-del=""
          className="doc-review-split-cell-old min-w-0 border-r border-border/60 py-1.5 pl-4 pr-5"
        >
          <Markdown content={oldMd} experimental_document={linkDocument} />
        </div>
        <div className="doc-review-split-cell-new min-w-0 py-1.5 pl-10 pr-2">
          <div
            data-block=""
            data-start={block.newBlock.start}
            data-end={block.newBlock.end}
            className="doc-review-block"
          >
            <Markdown content={newMd} experimental_document={linkDocument} />
          </div>
        </div>
      </div>
    );
  }

  if (block.kind === "moved-from") {
    const preview = extractPreviewSnippet(block.oldBlock.rawMarkdown, 56);
    return (
      <div className="doc-review-split-row grid grid-cols-2">
        <div
          data-diff-del=""
          className="doc-review-split-cell-old min-w-0 border-r border-border/60 py-1.5 pl-4 pr-5 select-none"
        >
          <div className="doc-review-diff-moved-from-pill inline-flex max-w-full items-center gap-1.5 rounded-md border px-2.5 py-0.5 text-xs">
            <Icon name="MoveTo" className="size-3 shrink-0 opacity-75" />
            <span className="shrink-0 font-medium">{t.movedElsewhere}</span>
            {preview ? (
              <span className="min-w-0 truncate opacity-75">: &ldquo;{preview}&rdquo;</span>
            ) : null}
          </div>
        </div>
        <div className="doc-review-split-cell-new min-w-0 py-1.5 pl-10 pr-2">
          <div className="doc-review-split-spacer h-full min-h-5 rounded-sm" aria-hidden="true" />
        </div>
      </div>
    );
  }

  if (block.kind === "removed") {
    return (
      <div
        data-diff-change={block.changeIndex}
        className={cn(
          "doc-review-split-row grid grid-cols-2",
          isActive && "doc-review-diff-active",
        )}
      >
        <div
          data-diff-del=""
          className="doc-review-split-cell-old min-w-0 border-r border-border/60 py-1.5 pl-4 pr-5"
        >
          <div className="doc-review-split-removed">
            <Markdown content={oldMd} experimental_document={linkDocument} />
          </div>
        </div>
        <div className="doc-review-split-cell-new min-w-0 py-1.5 pl-10 pr-2">
          <div className="doc-review-split-spacer h-full min-h-6 rounded-sm" aria-hidden="true" />
        </div>
      </div>
    );
  }

  if (block.kind === "added") {
    return (
      <div
        data-diff-change={block.changeIndex}
        className={cn(
          "doc-review-split-row grid grid-cols-2",
          isActive && "doc-review-diff-active",
        )}
      >
        <div
          data-diff-del=""
          className="doc-review-split-cell-old min-w-0 border-r border-border/60 py-1.5 pl-4 pr-5"
        >
          <div className="doc-review-split-spacer h-full min-h-6 rounded-sm" aria-hidden="true" />
        </div>
        <div className="doc-review-split-cell-new min-w-0 py-1.5 pl-10 pr-2">
          <div
            data-block=""
            data-start={block.newBlock.start}
            data-end={block.newBlock.end}
            className="doc-review-block doc-review-diff-added"
          >
            <Markdown content={newMd} experimental_document={linkDocument} />
          </div>
        </div>
      </div>
    );
  }

  if (block.kind === "moved") {
    return (
      <div
        data-diff-change={block.changeIndex}
        className={cn(
          "doc-review-split-row grid grid-cols-2",
          isActive && "doc-review-diff-active",
        )}
      >
        <div
          data-diff-del=""
          className="doc-review-split-cell-old min-w-0 border-r border-border/60 py-1.5 pl-4 pr-5"
        >
          <div className="doc-review-diff-moved">
            <div className="mb-1 flex items-center gap-1.5 select-none">
              <span className="doc-review-diff-moved-pill inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium">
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
                side="old"
                assetBaseUrl={assetBaseUrl}
                linkDocument={linkDocument}
              />
            ) : (
              <Markdown content={oldMd} experimental_document={linkDocument} />
            )}
          </div>
        </div>
        <div className="doc-review-split-cell-new min-w-0 py-1.5 pl-10 pr-2">
          <div className="doc-review-diff-moved">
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
                  side="new"
                  assetBaseUrl={assetBaseUrl}
                  linkDocument={linkDocument}
                />
              ) : (
                <Markdown content={newMd} experimental_document={linkDocument} />
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // modified block
  return (
    <div
      data-diff-change={block.changeIndex}
      className={cn(
        "doc-review-split-row grid grid-cols-2",
        isActive && "doc-review-diff-active",
      )}
    >
      <div
        data-diff-del=""
        className="doc-review-split-cell-old min-w-0 border-r border-border/60 py-1.5 pl-4 pr-5"
      >
        <div className="doc-review-diff-modified">
          <ModifiedBlockContent
            oldMarkdown={block.oldBlock.markdown}
            newMarkdown={block.newBlock.markdown}
            oldRawMarkdown={block.oldBlock.rawMarkdown}
            newRawMarkdown={block.newBlock.rawMarkdown}
            side="old"
            assetBaseUrl={assetBaseUrl}
            linkDocument={linkDocument}
          />
        </div>
      </div>
      <div className="doc-review-split-cell-new min-w-0 py-1.5 pl-10 pr-2">
        <div
          data-block=""
          data-start={block.newBlock.start}
          data-end={block.newBlock.end}
          className="doc-review-block doc-review-diff-modified"
        >
          <ModifiedBlockContent
            oldMarkdown={block.oldBlock.markdown}
            newMarkdown={block.newBlock.markdown}
            oldRawMarkdown={block.oldBlock.rawMarkdown}
            newRawMarkdown={block.newBlock.rawMarkdown}
            side="new"
            assetBaseUrl={assetBaseUrl}
            linkDocument={linkDocument}
          />
        </div>
      </div>
    </div>
  );
});

export interface MarkdownSplitDiffProps {
  diffKey?: string;
  oldContent: string;
  newContent: string;
  oldLabel?: string;
  newLabel?: string;
  assetBaseUrl: string | null;
  linkDocument?: MarkdownDocument;
  activeChangeIndex: number | null;
  diffResult?: MarkdownDiffResult;
}

export function MarkdownSplitDiff({
  diffKey,
  oldContent,
  newContent,
  oldLabel,
  newLabel,
  assetBaseUrl,
  linkDocument,
  activeChangeIndex,
  diffResult,
}: MarkdownSplitDiffProps) {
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
    <div className="doc-review-split min-w-[620px]">
      <div
        data-diff-del=""
        className="doc-review-split-header sticky top-0 z-10 mb-2 grid grid-cols-2 border-b border-border bg-background/95 py-1.5 text-[11px] font-medium text-muted-foreground backdrop-blur-xs select-none"
      >
        <div className="truncate border-r border-border/60 pl-4 pr-5">
          {oldLabel || t.baseline}
        </div>
        <div className="truncate pl-10 pr-2">
          {newLabel || t.target}
        </div>
      </div>

      <div className="space-y-1.5">
        {computed.blocks.map((block, index) => {
          const isActive =
            activeChangeIndex !== null &&
            "changeIndex" in block &&
            block.changeIndex === activeChangeIndex;
          const rowKey =
            block.kind === "equal"
              ? `eq:${block.newBlock.start}:${index}`
              : block.kind === "moved-from"
                ? `${keyPrefix}mf:${block.moveId}:${block.oldBlock.start}`
                : `${keyPrefix}${block.kind}:${block.changeIndex}:${index}`;
          return (
            <SplitRow
              key={rowKey}
              block={block}
              assetBaseUrl={assetBaseUrl}
              linkDocument={linkDocument}
              isActive={isActive}
            />
          );
        })}
      </div>
    </div>
  );
}
