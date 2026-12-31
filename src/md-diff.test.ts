import { describe, expect, it } from "vitest";
import { parsePatchFiles } from "@pierre/diffs";
import { buildUnifiedPatch, diffInline, diffLines, diffMarkdownBlocks, normalizeLineEndings, tokenizeInline } from "./md-diff";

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

describe("inline diff", () => {
  it("keeps English words and whitespace whole, splitting CJK and punctuation", () => {
    expect(tokenizeInline("Hello_world 你好，世界！\t日本語 한글."))
      .toEqual(["Hello_world", " ", "你", "好", "，", "世", "界", "！", "\t", "日", "本", "語", " ", "한", "글", "."]);
  });
  it("marks only changed CJK characters and English words", () => {
    expect(diffInline("你好 world!", "你早 earth!" )).toEqual([
      { kind: "equal", text: "你" }, { kind: "del", text: "好" }, { kind: "ins", text: "早" },
      { kind: "equal", text: " " }, { kind: "del", text: "world" }, { kind: "ins", text: "earth" },
      { kind: "equal", text: "!" },
    ]);
    expect(diffInline("", "")).toEqual([]);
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
    const result = diffMarkdownBlocks("Hello old world.\n\nSecond old paragraph.", "Completely unrelated.\n\nHello new world.\n\nSecond new paragraph.");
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
});
