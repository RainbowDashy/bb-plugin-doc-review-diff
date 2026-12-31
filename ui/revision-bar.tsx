// Slim secondary revision & comparison bar shown below the main toolbar in
// Markdown Diff and Source modes.
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { defineMessages, intlLocale, pluralRu, useLang, useMessages } from "@/lib/i18n";
import type { DocRevisionMeta, SiblingFile } from "../src/types";
import { formatRelativeTime, formatRevisionTime } from "./revision-format";

export type BaselineSelection =
  | { kind: "auto" }
  | { kind: "revision"; revisionId: string }
  | { kind: "sibling"; name: string };

export type ResolvedBaseline =
  | { kind: "revision"; revisionId: string }
  | { kind: "sibling"; name: string }
  | null;

export type TargetSelection =
  | { kind: "current" }
  | { kind: "revision"; revisionId: string };

const messages = defineMessages(
  {
    compare: "Compare:",
    noBaseline: "No snapshot",
    current: "Current",
    snapshots: "Snapshots",
    noSnapshots: "No snapshots yet",
    otherFiles: "Other files in folder",
    beforeSend: "Before send",
    beforeSendCount: (n: string) => `Before send (${n})`,
    opened: "Opened",
    checkpoint: "Checkpoint",
    noChanges: "No changes",
    changes: (n: number) => `${n} ${n === 1 ? "change" : "changes"}`,
    loading: "Loading…",
    prevChange: "Previous change",
    nextChange: "Next change",
    hideRemoved: "Hide removed",
    showRemoved: "Show removed",
    inline: "Inline",
    inlineTitle: "Inline track changes",
    splitTitle: "Side-by-side rendered diff",
    diffLayoutLabel: "Rendered diff layout",
    unified: "Unified",
    split: "Split",
    saveSnapshot: "Save snapshot",
    saveSnapshotTitle: "Save a manual snapshot of the current file",
    baselineLabel: "Select baseline version to compare from",
    targetLabel: "Select target version to compare to",
    sourceLayout: "Diff layout",
  },
  {
    compare: "Сравнить:",
    noBaseline: "Нет снимка",
    current: "Текущая",
    snapshots: "Снимки",
    noSnapshots: "Снимков пока нет",
    otherFiles: "Другие файлы в папке",
    beforeSend: "До отправки",
    beforeSendCount: (n) => `До отправки (${n})`,
    opened: "Открыт",
    checkpoint: "Точка",
    noChanges: "Нет изменений",
    changes: (n) => `${n} ${pluralRu(n, ["изменение", "изменения", "изменений"])}`,
    loading: "Загрузка…",
    prevChange: "Предыдущее изменение",
    nextChange: "Следующее изменение",
    hideRemoved: "Скрыть удалённое",
    showRemoved: "Показать удалённое",
    inline: "В тексте",
    inlineTitle: "Изменения прямо в тексте",
    splitTitle: "Сравнение рядом",
    diffLayoutLabel: "Вид изменений",
    unified: "Единый",
    split: "Рядом",
    saveSnapshot: "Снимок",
    saveSnapshotTitle: "Сохранить снимок текущей версии файла",
    baselineLabel: "Выбрать базовую версию для сравнения",
    targetLabel: "Выбрать целевую версию для сравнения",
    sourceLayout: "Вид diff",
  },
);

function milestoneLabel(
  rev: DocRevisionMeta,
  t: (typeof messages)["en"],
): string | null {
  if (rev.reason === "send") {
    const match = rev.note ? /^(\d+)\b/.exec(rev.note.trim()) : null;
    return match ? t.beforeSendCount(match[1]!) : t.beforeSend;
  }
  if (rev.reason === "open") return t.opened;
  if (rev.reason === "manual") return rev.note?.trim() || t.checkpoint;
  return null;
}

function revisionTooltip(rev: DocRevisionMeta, nowMs: number, lang: "en" | "ru"): string {
  const full = new Date(rev.createdAt).toLocaleString(intlLocale(lang));
  const rel = formatRelativeTime(rev.createdAt, nowMs, lang);
  return `${full} (${rel})`;
}

export function RevisionBar({
  viewMode,
  revisions,
  siblings,
  currentHash,
  resolvedBaseline,
  targetSelection,
  stats,
  loadingCompare,
  navigableChanges,
  activeChangeIndex,
  diffLayout,
  hideRemoved,
  sourceView,
  savingSnapshot,
  compact,
  roomy,
  onSelectBaseline,
  onSelectTarget,
  onPrevChange,
  onNextChange,
  onChangeDiffLayout,
  onToggleHideRemoved,
  onChangeSourceView,
  onSaveSnapshot,
}: {
  viewMode: "diff" | "source";
  revisions: readonly DocRevisionMeta[];
  siblings: readonly SiblingFile[];
  currentHash: string | null;
  resolvedBaseline: ResolvedBaseline;
  targetSelection: TargetSelection;
  stats: { added: number; removed: number; changeCount: number } | null;
  loadingCompare: boolean;
  navigableChanges: readonly number[];
  activeChangeIndex: number | null;
  diffLayout: "inline" | "split";
  hideRemoved: boolean;
  sourceView: "unified" | "split";
  savingSnapshot: boolean;
  compact: boolean;
  roomy: boolean;
  onSelectBaseline: (selection: BaselineSelection) => void;
  onSelectTarget: (selection: TargetSelection) => void;
  onPrevChange: () => void;
  onNextChange: () => void;
  onChangeDiffLayout: (layout: "inline" | "split") => void;
  onToggleHideRemoved: () => void;
  onChangeSourceView: (view: "unified" | "split") => void;
  onSaveSnapshot: () => void;
}) {
  const t = useMessages(messages);
  const lang = useLang();
  const [openMenu, setOpenMenu] = useState<"baseline" | "target" | null>(null);
  const baselineBox = useRef<HTMLDivElement>(null);
  const targetBox = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: Event) => {
      const target = event.target as Node;
      const box = openMenu === "baseline" ? baselineBox.current : targetBox.current;
      if (!box?.contains(target)) setOpenMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenMenu(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  // Freeze `nowMs` per revision list / open change so relative tooltips stay fresh when opened.
  const nowMs = useMemo(() => Date.now(), [revisions, openMenu]); // eslint-disable-line react-hooks/exhaustive-deps
  const allTimestamps = useMemo(() => revisions.map((r) => r.createdAt), [revisions]);
  const revById = useMemo(() => new Map(revisions.map((r) => [r.id, r])), [revisions]);

  const baselineRev =
    resolvedBaseline?.kind === "revision" ? revById.get(resolvedBaseline.revisionId) ?? null : null;
  const targetRev =
    targetSelection.kind === "revision" ? revById.get(targetSelection.revisionId) ?? null : null;

  const baselineTriggerText = (() => {
    if (resolvedBaseline?.kind === "sibling") return resolvedBaseline.name;
    if (baselineRev) {
      const ts = formatRevisionTime(baselineRev.createdAt, allTimestamps, nowMs);
      const tag = milestoneLabel(baselineRev, t);
      return tag && !compact ? `${ts} · ${tag}` : ts;
    }
    return t.noBaseline;
  })();

  const baselineTitle = (() => {
    if (resolvedBaseline?.kind === "sibling") return resolvedBaseline.name;
    if (baselineRev) return revisionTooltip(baselineRev, nowMs, lang);
    return t.baselineLabel;
  })();

  const targetTriggerText = targetRev
    ? formatRevisionTime(targetRev.createdAt, allTimestamps, nowMs)
    : t.current;
  const targetTitle = targetRev ? revisionTooltip(targetRev, nowMs, lang) : t.targetLabel;

  const navigableCount = navigableChanges.length;
  const activeNavigablePos =
    activeChangeIndex !== null ? navigableChanges.indexOf(activeChangeIndex) : -1;
  const hasDiffStats = stats !== null && (stats.added > 0 || stats.removed > 0 || stats.changeCount > 0);

  return (
    <div
      className={cn(
        "@container flex shrink-0 flex-wrap items-center justify-between gap-y-1.5 border-b border-border bg-muted/25 py-1.5 text-xs",
        compact ? "gap-x-1.5 px-2" : "gap-x-2.5 px-3",
      )}
    >
      {/* Left: Baseline -> Target pickers */}
      <div className="relative flex min-w-0 flex-wrap items-center gap-1.5">
        {!compact ? <span className="shrink-0 text-muted-foreground">{t.compare}</span> : null}

        {/* Baseline dropdown */}
        <div ref={baselineBox} className={compact ? undefined : "relative"}>
          <button
            type="button"
            title={baselineTitle}
            aria-label={t.baselineLabel}
            aria-expanded={openMenu === "baseline"}
            onClick={() => setOpenMenu((cur) => (cur === "baseline" ? null : "baseline"))}
            className="inline-flex h-7 max-w-56 items-center gap-1.5 rounded-md border border-border bg-background px-2 text-xs text-foreground shadow-2xs hover:bg-accent"
          >
            <Icon
              name={resolvedBaseline?.kind === "sibling" ? "FileText" : "Clock"}
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="truncate tabular-nums">{baselineTriggerText}</span>
            <Icon name="ChevronDown" className="size-3 shrink-0 text-muted-foreground" />
          </button>

          {openMenu === "baseline" ? (
            <div className="absolute left-0 top-full z-50 mt-1 max-h-80 w-76 max-w-[min(19rem,calc(100cqw-1rem),calc(100vw-1rem))] overflow-y-auto rounded-md border border-border bg-popover p-1 text-xs text-popover-foreground shadow-lg">
              <div className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
                {t.snapshots}
              </div>
              {revisions.length === 0 ? (
                <div className="px-2 py-2 text-muted-foreground">{t.noSnapshots}</div>
              ) : (
                revisions.map((rev) => {
                  const selected =
                    resolvedBaseline?.kind === "revision" && resolvedBaseline.revisionId === rev.id;
                  const tag = milestoneLabel(rev, t);
                  const isCurrent = currentHash !== null && rev.contentHash === currentHash;
                  return (
                    <button
                      key={rev.id}
                      type="button"
                      title={revisionTooltip(rev, nowMs, lang)}
                      onClick={() => {
                        setOpenMenu(null);
                        onSelectBaseline({ kind: "revision", revisionId: rev.id });
                      }}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-accent",
                        selected && "bg-accent/70",
                      )}
                    >
                      <span className="w-3.5 shrink-0">
                        {selected ? <Icon name="Check" className="size-3.5 text-primary" /> : null}
                      </span>
                      <span className="shrink-0 font-medium tabular-nums">
                        {formatRevisionTime(rev.createdAt, allTimestamps, nowMs)}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-muted-foreground">
                        {tag ?? ""}
                      </span>
                      {isCurrent ? (
                        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-foreground">
                          {t.current}
                        </span>
                      ) : null}
                      {rev.linesAdded > 0 || rev.linesRemoved > 0 ? (
                        <span className="shrink-0 space-x-1 tabular-nums text-[11px]">
                          {rev.linesAdded > 0 ? (
                            <span className="text-emerald-600 dark:text-emerald-400">
                              +{rev.linesAdded}
                            </span>
                          ) : null}
                          {rev.linesRemoved > 0 ? (
                            <span className="text-rose-600 dark:text-rose-400">
                              -{rev.linesRemoved}
                            </span>
                          ) : null}
                        </span>
                      ) : null}
                    </button>
                  );
                })
              )}

              {siblings.length > 0 ? (
                <>
                  <div className="my-1 border-t border-border" />
                  <div className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
                    {t.otherFiles}
                  </div>
                  {siblings.map((sib) => {
                    const selected =
                      resolvedBaseline?.kind === "sibling" && resolvedBaseline.name === sib.name;
                    const sibTitle = sib.mtimeMs
                      ? `${sib.name} — ${new Date(sib.mtimeMs).toLocaleString(intlLocale(lang))} (${formatRelativeTime(sib.mtimeMs, nowMs, lang)})`
                      : sib.name;
                    return (
                      <button
                        key={sib.name}
                        type="button"
                        title={sibTitle}
                        onClick={() => {
                          setOpenMenu(null);
                          onSelectBaseline({ kind: "sibling", name: sib.name });
                        }}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-accent",
                          selected && "bg-accent/70",
                        )}
                      >
                        <span className="w-3.5 shrink-0">
                          {selected ? <Icon name="Check" className="size-3.5 text-primary" /> : null}
                        </span>
                        <Icon name="FileText" className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate">{sib.name}</span>
                      </button>
                    );
                  })}
                </>
              ) : null}
            </div>
          ) : null}
        </div>

        <Icon name="ArrowRight" className="size-3 shrink-0 text-muted-foreground" aria-hidden />

        {/* Target dropdown */}
        <div ref={targetBox} className={compact ? undefined : "relative"}>
          <button
            type="button"
            title={targetTitle}
            aria-label={t.targetLabel}
            aria-expanded={openMenu === "target"}
            onClick={() => setOpenMenu((cur) => (cur === "target" ? null : "target"))}
            className="inline-flex h-7 max-w-44 items-center gap-1.5 rounded-md border border-border bg-background px-2 text-xs text-foreground shadow-2xs hover:bg-accent"
          >
            <span className="truncate tabular-nums">{targetTriggerText}</span>
            <Icon name="ChevronDown" className="size-3 shrink-0 text-muted-foreground" />
          </button>

          {openMenu === "target" ? (
            <div
              className={cn(
                "absolute top-full z-50 mt-1 max-h-80 max-w-[min(17rem,calc(100cqw-1rem),calc(100vw-1rem))] overflow-y-auto rounded-md border border-border bg-popover p-1 text-xs text-popover-foreground shadow-lg",
                compact ? "left-0 w-68" : "right-0 w-60",
              )}
            >
              <button
                type="button"
                onClick={() => {
                  setOpenMenu(null);
                  onSelectTarget({ kind: "current" });
                }}
                className={cn(
                  "flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-accent",
                  targetSelection.kind === "current" && "bg-accent/70",
                )}
              >
                <span className="w-3.5 shrink-0">
                  {targetSelection.kind === "current" ? (
                    <Icon name="Check" className="size-3.5 text-primary" />
                  ) : null}
                </span>
                <span className="font-medium">{t.current}</span>
              </button>
              {revisions.length > 0 ? (
                <>
                  <div className="my-1 border-t border-border" />
                  <div className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
                    {t.snapshots}
                  </div>
                  {revisions.map((rev) => {
                    const selected =
                      targetSelection.kind === "revision" && targetSelection.revisionId === rev.id;
                    const tag = milestoneLabel(rev, t);
                    return (
                      <button
                        key={rev.id}
                        type="button"
                        title={revisionTooltip(rev, nowMs, lang)}
                        onClick={() => {
                          setOpenMenu(null);
                          onSelectTarget({ kind: "revision", revisionId: rev.id });
                        }}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-accent",
                          selected && "bg-accent/70",
                        )}
                      >
                        <span className="w-3.5 shrink-0">
                          {selected ? <Icon name="Check" className="size-3.5 text-primary" /> : null}
                        </span>
                        <span className="shrink-0 font-medium tabular-nums">
                          {formatRevisionTime(rev.createdAt, allTimestamps, nowMs)}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-muted-foreground">
                          {tag ?? ""}
                        </span>
                      </button>
                    );
                  })}
                </>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {/* Right: Summary, navigation, mode toggle, save snapshot */}
      <div className="flex flex-wrap items-center gap-1.5">
        {loadingCompare ? (
          <span className="inline-flex items-center gap-1 text-muted-foreground">
            <Icon name="Loading" className="size-3 animate-spin" />
            {!compact ? <span>{t.loading}</span> : null}
          </span>
        ) : resolvedBaseline ? (
          hasDiffStats && stats ? (
            <span className="inline-flex items-center gap-1.5 tabular-nums text-muted-foreground">
              <span className="font-medium text-emerald-600 dark:text-emerald-400">
                +{stats.added}
              </span>
              <span className="font-medium text-rose-600 dark:text-rose-400">
                -{stats.removed}
              </span>
              {!compact && stats.changeCount > 0 ? (
                <>
                  <span aria-hidden>·</span>
                  <span>{t.changes(stats.changeCount)}</span>
                </>
              ) : null}
            </span>
          ) : (
            <span className="text-muted-foreground">{t.noChanges}</span>
          )
        ) : (
          <span className="text-muted-foreground">{t.noChanges}</span>
        )}

        {viewMode === "diff" && navigableCount > 0 ? (
          <div className="inline-flex items-center rounded-md border border-border bg-background p-0.5">
            <button
              type="button"
              onClick={onPrevChange}
              title={t.prevChange}
              aria-label={t.prevChange}
              className="inline-flex size-6 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Icon name="ArrowUp" className="size-3.5" />
            </button>
            <span className="px-1.5 text-[11px] tabular-nums text-muted-foreground">
              {activeNavigablePos >= 0
                ? `${activeNavigablePos + 1}/${navigableCount}`
                : `0/${navigableCount}`}
            </span>
            <button
              type="button"
              onClick={onNextChange}
              title={t.nextChange}
              aria-label={t.nextChange}
              className="inline-flex size-6 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Icon name="ArrowDown" className="size-3.5" />
            </button>
          </div>
        ) : null}

        {viewMode === "diff" ? (
          <>
            <div
              className="inline-flex rounded-md border border-border bg-background p-0.5"
              role="group"
              aria-label={t.diffLayoutLabel}
            >
              {(["inline", "split"] as const).map((layout) => (
                <button
                  key={layout}
                  type="button"
                  aria-pressed={diffLayout === layout}
                  title={layout === "inline" ? t.inlineTitle : t.splitTitle}
                  onClick={() => onChangeDiffLayout(layout)}
                  className={cn(
                    "inline-flex h-6 items-center gap-1 rounded-[4px] px-2 text-xs",
                    diffLayout === layout
                      ? "bg-accent text-accent-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Icon name={layout === "inline" ? "Rows2" : "Columns2"} className="size-3.5" />
                  {!compact ? (layout === "inline" ? t.inline : t.split) : null}
                </button>
              ))}
            </div>
            {diffLayout === "inline" ? (
              <span className="inline-flex" title={hideRemoved ? t.showRemoved : t.hideRemoved}>
                <Button
                  type="button"
                  variant={hideRemoved ? "secondary" : "ghost"}
                  size="sm"
                  className="h-7 gap-1.5 px-2 text-xs"
                  aria-pressed={hideRemoved}
                  aria-label={hideRemoved ? t.showRemoved : t.hideRemoved}
                  onClick={onToggleHideRemoved}
                >
                  <Icon name={hideRemoved ? "Eye" : "EyeOff"} className="size-3.5" />
                  {roomy ? (hideRemoved ? t.showRemoved : t.hideRemoved) : null}
                </Button>
              </span>
            ) : null}
          </>
        ) : (
          <div
            className="inline-flex rounded-md border border-border bg-background p-0.5"
            role="group"
            aria-label={t.sourceLayout}
          >
            {(["unified", "split"] as const).map((layout) => (
              <button
                key={layout}
                type="button"
                aria-pressed={sourceView === layout}
                title={layout === "unified" ? t.unified : t.split}
                onClick={() => onChangeSourceView(layout)}
                className={cn(
                  "inline-flex h-6 items-center gap-1 rounded-[4px] px-2 text-xs",
                  sourceView === layout
                    ? "bg-accent text-accent-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon name={layout === "unified" ? "Rows2" : "Columns2"} className="size-3.5" />
                {!compact ? (layout === "unified" ? t.unified : t.split) : null}
              </button>
            ))}
          </div>
        )}

        <span className="inline-flex" title={t.saveSnapshotTitle}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
            disabled={savingSnapshot}
            aria-label={t.saveSnapshot}
            onClick={onSaveSnapshot}
          >
            {savingSnapshot ? (
              <Icon name="Loading" className="size-3.5 animate-spin" />
            ) : (
              <Icon name="Pin" className="size-3.5" />
            )}
            {roomy ? t.saveSnapshot : null}
          </Button>
        </span>
      </div>
    </div>
  );
}
