// Source-level Markdown diff view powered by BB's host-owned experimental_Diff.
import { useMemo } from "react";
import { experimental_Diff as Diff } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { defineMessages, useMessages } from "@/lib/i18n";
import { buildUnifiedPatch, normalizeLineEndings } from "../src/md-diff";

const messages = defineMessages(
  {
    loading: "Loading diff…",
    noDiff: "No differences between these versions.",
    noBaseline: "No earlier snapshot to compare yet. Edit the file or pick another file in the folder.",
    couldNotLoad: "Could not load comparison.",
    tryAgain: "Try again",
  },
  {
    loading: "Загружаем сравнение…",
    noDiff: "Между этими версиями нет отличий.",
    noBaseline: "Пока нет более раннего снимка. Измените файл или выберите другой файл в папке.",
    couldNotLoad: "Не удалось загрузить версию для сравнения.",
    tryAgain: "Повторить",
  },
);

export function MarkdownSourceDiff({
  oldContent,
  newContent,
  oldLabel,
  newLabel,
  filePath,
  view,
  hasBaseline,
  loading,
  error,
  onRetry,
}: {
  oldContent: string;
  newContent: string;
  oldLabel: string;
  newLabel: string;
  filePath: string;
  view: "unified" | "split";
  hasBaseline: boolean;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
}) {
  const t = useMessages(messages);
  const normalizedOld = useMemo(() => normalizeLineEndings(oldContent), [oldContent]);
  const normalizedNew = useMemo(() => normalizeLineEndings(newContent), [newContent]);
  const patch = useMemo(
    () => (hasBaseline ? buildUnifiedPatch(normalizedOld, normalizedNew, oldLabel, newLabel) : ""),
    [hasBaseline, normalizedOld, normalizedNew, oldLabel, newLabel],
  );

  if (loading) {
    return (
      <div className="flex h-full min-h-40 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
        <Icon name="Loading" className="size-5 animate-spin" />
        <p>{t.loading}</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-full min-h-40 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
        <p className="text-foreground">{t.couldNotLoad}</p>
        <p className="max-w-md text-xs">{error}</p>
        {onRetry ? (
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            {t.tryAgain}
          </Button>
        ) : null}
      </div>
    );
  }

  if (!hasBaseline) {
    return (
      <div className="flex h-full min-h-40 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
        <Icon name="Clock" className="size-5 opacity-70" />
        <p className="max-w-sm">{t.noBaseline}</p>
      </div>
    );
  }

  if (!patch) {
    return (
      <div className="flex h-full min-h-40 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
        <Icon name="CircleCheck" className="size-5 opacity-70" />
        <p>{t.noDiff}</p>
      </div>
    );
  }

  return (
    <div className="min-h-full w-full p-3">
      <Diff
        path={filePath}
        patch={patch}
        view={view}
        experimental_fullFileContents={{
          old: { path: oldLabel, content: normalizedOld },
          new: { path: newLabel, content: normalizedNew },
        }}
      />
    </div>
  );
}
