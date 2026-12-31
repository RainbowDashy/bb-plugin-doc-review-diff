import { describe, expect, it } from "vitest";
import { parsePatchFiles } from "@pierre/diffs";
import {
  buildUnifiedPatch,
  cleanupSemantic,
  diffInline,
  diffLines,
  diffMarkdownBlocks,
  isHeavyRewrite,
  normalizeLineEndings,
  tokenizeInline,
  type InlineDiffSegment,
} from "./md-diff";

function reconstructOld(segments: readonly InlineDiffSegment[]): string {
  return segments.filter((s) => s.kind !== "ins").map((s) => s.text).join("");
}

function reconstructNew(segments: readonly InlineDiffSegment[]): string {
  return segments.filter((s) => s.kind !== "del").map((s) => s.text).join("");
}

describe("line diff", () => {
  it("normalizes CRLF and CR and handles empty files and end-of-file newlines", () => {
    expect(normalizeLineEndings("a\r\nb\rc\n")).toBe("a\nb\nc\n");
    expect(diffLines("a\r\nb\r\n", "a\nb\n")).toMatchObject({ added: 0, removed: 0 });
    expect(diffLines("a\rb\r", "a\nb\n")).toMatchObject({ added: 0, removed: 0 });
    expect(diffLines("a\r\nb\rc", "a\nb\nc")).toMatchObject({ added: 0, removed: 0 });
    expect(buildUnifiedPatch("a\rb\r", "a\rx\r", "old.md", "new.md"))
      .toBe("--- a/old.md\n+++ b/new.md\n@@ -1,2 +1,2 @@\n a\n-b\n+x\n");
    expect(diffLines("", "a\n")).toMatchObject({ added: 1, removed: 0 });
    expect(diffLines("a\n", "")).toMatchObject({ added: 0, removed: 1 });
    expect(diffLines("a", "a\n")).toMatchObject({ added: 1, removed: 1 });
  });

  it("finds a minimal diff and reconstructs both sides", () => {
    const old = "start\na\nb\nc\nend\n", next = "start\nb\nx\nc\nend\n";
    const result = diffLines(old, next);
    expect(result).toMatchObject({ added: 1, removed: 1 });
    expect(result.ops.filter((x) => x.kind !== "ins").map((x) => x.text).join("")).toBe(old);
    expect(result.ops.filter((x) => x.kind !== "del").map((x) => x.text).join("")).toBe(next);
  });

  it("bounds a large rewrite while preserving common ends", () => {
    const old = "head\n" + "old\n".repeat(10_000) + "tail\n";
    const next = "head\n" + "new\n".repeat(10_000) + "tail\n";
    const result = diffLines(old, next);
    expect(result).toMatchObject({ added: 10_000, removed: 10_000 });
    expect(result.ops[0]?.kind).toBe("equal");
    expect(result.ops.at(-1)?.kind).toBe("equal");
  });
});

describe("unified patches", () => {
  it("formats headers, hunk ranges and context", () => {
    expect(buildUnifiedPatch("a\nb\nc\n", "a\nx\nc\n", "old.md", "new.md"))
      .toBe("--- a/old.md\n+++ b/new.md\n@@ -1,3 +1,3 @@\n a\n-b\n+x\n c\n");
    expect(buildUnifiedPatch("a", "a", "a", "b")).toBe("");
  });

  it("uses zero-length ranges for empty sides and marks missing newlines", () => {
    expect(buildUnifiedPatch("", "x", "a", "b", 0))
      .toBe("--- a/a\n+++ b/b\n@@ -0,0 +1,1 @@\n+x\n\\ No newline at end of file\n");
    expect(buildUnifiedPatch("x\n", "", "a", "b", 0)).toContain("@@ -1,1 +0,0 @@");
  });

  it.each([
    ["a\nb\nc\n", "a\nx\nc\n"], ["", "x"], ["x", ""], ["a", "a\n"],
    ["a\nb\n", "b\na\n"],
  ])("round-trips through the source diff parser: %j -> %j", (old, next) => {
    const patch = buildUnifiedPatch(old, next, "baseline.md", "current.md");
    const file = parsePatchFiles(patch)[0]!.files[0]!;
    expect(file.deletionLines.join("")).toBe(old);
    expect(file.additionLines.join("")).toBe(next);
  });

  it("separates distant hunks", () => {
    const old = Array.from({ length: 20 }, (_, i) => `${i}\n`).join("");
    const next = old.replace("1\n", "one\n").replace("18\n", "eighteen\n");
    expect(buildUnifiedPatch(old, next, "a", "b", 1).match(/^@@/gm)).toHaveLength(2);
  });
});

describe("tokenizeInline & inline diff", () => {
  it("uses Intl.Segmenter for CJK words and keeps cohesive technical ASCII tokens intact", () => {
    expect(tokenizeInline("Hello_world 你好，世界！\t日本語 한글."))
      .toEqual(["Hello_world", " ", "你好", "，", "世界", "！", "\t", "日本語", " ", "한글", "."]);

    const tech = "更新 src/md-diff.ts 以支持 v1.2.3 的 foo-bar 和 foo_bar (2026-12-31)。";
    const tokens = tokenizeInline(tech);
    expect(tokens.join("")).toBe(tech);
    expect(tokens).toContain("src/md-diff.ts");
    expect(tokens).toContain("v1.2.3");
    expect(tokens).toContain("foo-bar");
    expect(tokens).toContain("foo_bar");
    expect(tokens).toContain("2026-12-31");

    expect(tokenizeInline("café naïve Привет   мир")).toEqual(["café", " ", "naïve", " ", "Привет", "   ", "мир"]);
    expect(tokenizeInline("")).toEqual([]);
  });

  it("supports semantic cleanup by default and raw token diff when semantic is false", () => {
    const raw = diffInline("你好 world!", "你早 earth!", { semantic: false });
    expect(reconstructOld(raw)).toBe("你好 world!");
    expect(reconstructNew(raw)).toBe("你早 earth!");
    expect(raw.some((s) => s.kind === "equal" && s.text === " ")).toBe(true);

    const cleaned = diffInline("你好 world!", "你早 earth!");
    expect(cleaned).toEqual([
      { kind: "del", text: "你好 world" },
      { kind: "ins", text: "你早 earth" },
      { kind: "equal", text: "!" },
    ]);
    expect(diffInline("", "")).toEqual([]);
  });

  it("dramatically reduces fragmented chunks on rephrased bilingual prose while staying lossless", () => {
    const oldText =
      "我们在服务端为每次 API 请求增加内存缓存机制，并在超时后主动清理过期数据。";
    const newText =
      "系统会在客户端对所有 RPC 查询引入本地磁盘索引，同时在后台自动淘汰无效记录。";

    const raw = diffInline(oldText, newText, { semantic: false });
    const cleaned = diffInline(oldText, newText);

    expect(reconstructOld(cleaned)).toBe(oldText);
    expect(reconstructNew(cleaned)).toBe(newText);
    expect(cleaned.length).toBeLessThan(raw.length);
    // Semantic cleanup should collapse incidental 1-char equalities ("在", "，", "后")
    expect(cleaned.length).toBeLessThanOrEqual(4);
  });

  it("preserves targeted edits and shifts edit boundaries cleanly", () => {
    const targeted = diffInline(
      "The quick brown fox jumps over the lazy dog.",
      "The fast brown fox leaps over the sleepy dog.",
    );
    expect(targeted).toEqual([
      { kind: "equal", text: "The " },
      { kind: "del", text: "quick" },
      { kind: "ins", text: "fast" },
      { kind: "equal", text: " brown fox " },
      { kind: "del", text: "jumps" },
      { kind: "ins", text: "leaps" },
      { kind: "equal", text: " over the " },
      { kind: "del", text: "lazy" },
      { kind: "ins", text: "sleepy" },
      { kind: "equal", text: " dog." },
    ]);

    expect(diffInline("alpha, beta, gamma", "alpha, gamma")).toEqual([
      { kind: "equal", text: "alpha, " },
      { kind: "del", text: "beta, " },
      { kind: "equal", text: "gamma" },
    ]);

    expect(diffInline("甲、乙、丙", "甲、丙")).toEqual([
      { kind: "equal", text: "甲、" },
      { kind: "del", text: "乙、" },
      { kind: "equal", text: "丙" },
    ]);
  });

  it("normalizes edit ordering to del-then-ins and never coalesces across newlines", () => {
    const normalized = cleanupSemantic([
      { kind: "ins", text: "new" },
      { kind: "del", text: "old" },
      { kind: "equal", text: "\n" },
      { kind: "ins", text: "second" },
      { kind: "del", text: "first" },
    ]);
    expect(normalized).toEqual([
      { kind: "del", text: "old" },
      { kind: "ins", text: "new" },
      { kind: "equal", text: "\n" },
      { kind: "del", text: "first" },
      { kind: "ins", text: "second" },
    ]);
  });
});

describe("isHeavyRewrite", () => {
  it("returns true on heavily rewritten paragraphs (both confetti and collapsed rewrites)", () => {
    const rewrittenCn = diffInline(
      "当前方案在每次写入磁盘前都会同步刷新索引，这会导致高并发场景下出现明显的尾延迟抖动。",
      "为了降低 p99 耗时，新架构改为后台异步批量落盘，并通过 WAL 日志保障崩溃恢复的一致性。",
    );
    expect(isHeavyRewrite(rewrittenCn)).toBe(true);

    // Explicit multi-cluster confetti with <30% unchanged text
    const confetti: InlineDiffSegment[] = [
      { kind: "del", text: "Legacy sync" },
      { kind: "ins", text: "Modern async" },
      { kind: "equal", text: " worker " },
      { kind: "del", text: "blocks on disk" },
      { kind: "ins", text: "streams batches" },
      { kind: "equal", text: " and " },
      { kind: "del", text: "drops errors" },
      { kind: "ins", text: "retries safely" },
    ];
    expect(isHeavyRewrite(confetti)).toBe(true);
  });

  it("returns false on targeted edits, short replacements, and pure additions/deletions", () => {
    expect(
      isHeavyRewrite(
        diffInline(
          "When starting the server, we load config from disk and validate the schema.",
          "When starting the server, we fetch config from SQLite and validate the schema.",
        ),
      ),
    ).toBe(false);

    // Short replacement (< 24 changed chars)
    expect(isHeavyRewrite(diffInline("Use Redis.", "Use SQLite."))).toBe(false);

    // Pure insertion
    expect(
      isHeavyRewrite(
        diffInline(
          "Overview:",
          "Overview: this document describes the storage engine, snapshot retention, and recovery flow.",
        ),
      ),
    ).toBe(false);

    // Pure deletion
    expect(
      isHeavyRewrite(
        diffInline(
          "Overview: this document describes the storage engine, snapshot retention, and recovery flow.",
          "Overview:",
        ),
      ),
    ).toBe(false);
  });
});

describe("Markdown blocks", () => {
  it("retains source ranges and pairs similar prose and headings", () => {
    const result = diffMarkdownBlocks("# A title\n\nHello old world.\n", "# A better title\n\nHello new world.\n");
    expect(result.blocks.map((x) => x.kind)).toEqual(["modified", "modified"]);
    expect(result.blocks[1]).toMatchObject({ changeIndex: 1, newBlock: { start: 3, end: 3 } });
    expect(result.stats).toEqual({ added: 2, removed: 2, changeCount: 2 });
  });

  it("handles equal, added and removed blocks", () => {
    expect(diffMarkdownBlocks("# Title\n", "# Title\n\nAdded paragraph.").blocks.map((x) => x.kind))
      .toEqual(["equal", "added"]);
    expect(diffMarkdownBlocks("# Title\n\nOld paragraph.", "# Title\n").blocks.map((x) => x.kind))
      .toEqual(["equal", "removed"]);
    expect(diffMarkdownBlocks("", "").stats.changeCount).toBe(0);
  });

  it("pairs tables and code with their own category, never headings", () => {
    for (const [old, next] of [
      ["```ts\nconst a = 1;\n```", "```ts\nconst a = 2;\n```"],
      ["| Name | Value |\n| --- | --- |\n| a | old |", "| Name | Value |\n| --- | --- |\n| a | new |"],
    ]) expect(diffMarkdownBlocks(old!, next!).blocks.map((x) => x.kind)).toEqual(["modified"]);
    expect(diffMarkdownBlocks("# Name Value", "| Name | Value |\n| --- | --- |\n| a | new |").blocks.map((x) => x.kind))
      .toEqual(["removed", "added"]);
  });

  it("matches in order across added blocks and handles large rewrites", () => {
    const result = diffMarkdownBlocks(
      "Hello old world.\n\nSecond old paragraph.",
      "Completely unrelated.\n\nHello new world.\n\nSecond new paragraph.",
    );
    expect(result.blocks.map((x) => x.kind)).toEqual(["added", "modified", "modified"]);
    const large = diffMarkdownBlocks("old paragraph\n\n".repeat(500), "new section\n\n".repeat(500));
    expect(large.stats.changeCount).toBe(1000);
  });

  it("does not let reference definitions mark unchanged blocks modified or falsely pair unrelated blocks", () => {
    const defsOld = [
      "[a]: https://example.com/alpha/one",
      "[b]: https://example.com/beta/two",
      "[c]: https://example.com/gamma/three",
    ].join("\n");
    const defsNew = defsOld.replace("alpha/one", "alpha/updated");
    const onlyDefChanged = diffMarkdownBlocks(
      `First paragraph.\n\nSecond paragraph [link][a].\n\n${defsOld}\n`,
      `First paragraph.\n\nSecond paragraph [link][a].\n\n${defsNew}\n`,
    );
    expect(onlyDefChanged.blocks.map((x) => x.kind)).toEqual(["equal", "equal"]);
    expect(onlyDefChanged.stats.changeCount).toBe(0);

    const unrelated = diffMarkdownBlocks(
      `Cats sleep.\n\n${defsOld}\n`,
      `Quantum rockets.\n\n${defsOld}\n`,
    );
    expect(unrelated.blocks.map((x) => x.kind)).toEqual(["removed", "added"]);
  });

  it("does not falsely pair unrelated Chinese design-doc paragraphs sharing stopwords", () => {
    const oldDoc = [
      "# 架构设计",
      "",
      "服务端的任务调度器在每次触发执行的时候，都会为当前请求分配独立的工作线程，并在超时之后自动回收全部资源。",
      "",
      "数据库层在写入快照记录之前，会先校验事务版本号和校验和，以避免并发写入导致的数据损坏。",
    ].join("\n");
    const newDoc = [
      "# 架构设计",
      "",
      "前端面板在渲染长文档的评论列表的时候，会按页码对所有批注进行排序，并支持通过快捷键快速展开折叠详情。",
      "",
      "工具栏在窄屏布局下会自动隐藏次要图标按钮，并将版本对比与导出菜单折叠进顶部下拉入口中。",
    ].join("\n");

    const result = diffMarkdownBlocks(oldDoc, newDoc);
    expect(result.blocks.map((b) => b.kind)).toEqual(["equal", "removed", "removed", "added", "added"]);
    expect(result.stats.changeCount).toBe(4);
  });

  it("detects moved and moved-and-edited blocks with linked moveId and sequential changeIndex", () => {
    const movedExact =
      "Concurrency limits prevent worker exhaustion by capping active background indexing tasks per workspace.";
    const movedEditedOld =
      "Snapshot retention keeps the latest thirty revisions per document and prunes stale entries automatically during startup.";
    const movedEditedNew =
      "Snapshot retention keeps the latest fifty revisions per document and prunes stale entries automatically during startup.";
    const anchor = "## Architecture Overview\n\nCore pipeline stays unchanged across releases.";

    const oldDoc = [movedExact, "", anchor, "", movedEditedOld].join("\n");
    const newDoc = [movedEditedNew, "", anchor, "", movedExact].join("\n");

    const result = diffMarkdownBlocks(oldDoc, newDoc);
    const kinds = result.blocks.map((b) => b.kind);
    expect(kinds).toContain("moved");
    expect(kinds).toContain("moved-from");
    expect(kinds).not.toContain("removed");
    expect(kinds).not.toContain("added");

    const movedBlocks = result.blocks.filter((b) => b.kind === "moved");
    const originBlocks = result.blocks.filter((b) => b.kind === "moved-from");
    expect(movedBlocks).toHaveLength(2);
    expect(originBlocks).toHaveLength(2);

    // Destination edited flag accurately distinguishes exact move vs lightly edited move
    const byDest = new Map(movedBlocks.map((b) => [b.newBlock.rawMarkdown, b]));
    expect(byDest.get(movedExact)?.edited).toBe(false);
    expect(byDest.get(movedEditedNew)?.edited).toBe(true);

    // Every moved block has a matching moved-from block with identical moveId
    for (const m of movedBlocks) {
      const origin = originBlocks.find((o) => o.moveId === m.moveId);
      expect(origin).toBeDefined();
      expect(origin?.oldBlock.rawMarkdown).toBe(m.oldBlock.rawMarkdown);
    }

    // changeIndex is strictly sequential 0..changeCount-1 across primary changes only
    const primaryIndices = result.blocks
      .filter((b) => b.kind === "added" || b.kind === "removed" || b.kind === "modified" || b.kind === "moved")
      .map((b) => b.changeIndex);
    expect(primaryIndices).toEqual([0, 1]);
    expect(result.stats.changeCount).toBe(2);
  });

  it("ignores trivial short blocks and cross-category blocks during move detection", () => {
    const shortMove = diffMarkdownBlocks(
      "Short note.\n\nAnchor paragraph stays here untouched.",
      "Anchor paragraph stays here untouched.\n\nShort note.",
    );
    expect(shortMove.blocks.map((b) => b.kind)).toEqual(["removed", "equal", "added"]);

    const categoryMismatch = diffMarkdownBlocks(
      "## Detailed concurrency and timeout strategy overview\n\nAnchor paragraph stays here untouched.",
      "Anchor paragraph stays here untouched.\n\nDetailed concurrency and timeout strategy overview",
    );
    expect(categoryMismatch.blocks.map((b) => b.kind)).toEqual(["removed", "equal", "added"]);
  });
});
