import { describe, expect, it } from "vitest";
import { diffMarkdownTable, parseMarkdownTable } from "./md-diff";

describe("diffMarkdownTable", () => {
  it("returns null for non-table markdown", () => {
    expect(parseMarkdownTable("Just a paragraph.")).toBeNull();
    expect(diffMarkdownTable("Not a table", "| A |\n| - |\n| 1 |")).toBeNull();
  });

  it("diffs a single-cell edit while leaving untouched rows equal and preserving Tokens.TableCell", () => {
    const oldMd = [
      "| Service | Latency | Docs |",
      "| :--- | ---: | :---: |",
      "| **Auth** | `12ms` | [guide][g] |",
      "| Billing | `45ms` | [billing][b] |",
      "",
      "[g]: https://example.com/auth",
      "[b]: https://example.com/billing",
    ].join("\n");
    const newMd = [
      "| Service | Latency | Docs |",
      "| :--- | ---: | :---: |",
      "| **Auth** | `8ms` | [guide][g] |",
      "| Billing | `45ms` | [billing][b] |",
      "",
      "[g]: https://example.com/auth",
      "[b]: https://example.com/billing",
    ].join("\n");

    const diff = diffMarkdownTable(oldMd, newMd)!;
    expect(diff).not.toBeNull();
    expect(diff.columns.map((c) => c.kind)).toEqual(["equal", "equal", "equal"]);
    expect(diff.columns.map((c) => c.align)).toEqual(["left", "right", "center"]);
    expect(diff.header.map((h) => h.kind)).toEqual(["equal", "equal", "equal"]);

    expect(diff.rows.map((r) => r.kind)).toEqual(["modified", "equal"]);
    expect(diff.rows[0]!.cells.map((c) => c.kind)).toEqual(["equal", "modified", "equal"]);
    expect(diff.rows[0]!.cells[1]!.oldCell?.text).toBe("`12ms`");
    expect(diff.rows[0]!.cells[1]!.newCell?.text).toBe("`8ms`");
    expect(diff.rows[0]!.cells[1]!.newCell?.tokens[0]?.type).toBe("codespan");

    // Reference links remain resolved in Tokens.TableCell.tokens for rich Wave B rendering
    const docsToken = diff.rows[0]!.cells[2]!.newCell?.tokens[0];
    expect(docsToken?.type).toBe("link");
    expect((docsToken as { href?: string }).href).toBe("https://example.com/auth");
  });

  it("detects reference-link URL edits inside cells even when link text is unchanged", () => {
    const oldMd = "| Name | Link |\n| --- | --- |\n| Spec | [open][r] |\n\n[r]: https://example.com/v1";
    const newMd = "| Name | Link |\n| --- | --- |\n| Spec | [open][r] |\n\n[r]: https://example.com/v2";

    const diff = diffMarkdownTable(oldMd, newMd)!;
    expect(diff.rows.map((r) => r.kind)).toEqual(["modified"]);
    expect(diff.rows[0]!.cells.map((c) => c.kind)).toEqual(["equal", "modified"]);
  });

  it("handles added and removed rows without falsely pairing unrelated rows that share a status cell", () => {
    const oldMd = [
      "| Feature | Owner | Status |",
      "| --- | --- | --- |",
      "| Auth | Alice | Done |",
      "| Legacy Export | Bob | Done |",
      "| Search | Carol | Draft |",
    ].join("\n");
    const newMd = [
      "| Feature | Owner | Status |",
      "| --- | --- | --- |",
      "| Auth | Alice | Done |",
      "| Telemetry | Dave | Done |",
      "| Search | Carol | Shipped |",
      "| Webhooks | Eve | Planned |",
    ].join("\n");

    const diff = diffMarkdownTable(oldMd, newMd)!;
    expect(diff.rows.map((r) => r.kind)).toEqual(["equal", "removed", "added", "modified", "added"]);
    expect(diff.rows[1]!.cells[0]!.oldCell?.text).toBe("Legacy Export");
    expect(diff.rows[2]!.cells[0]!.newCell?.text).toBe("Telemetry");
    expect(diff.rows[3]!.cells.map((c) => c.kind)).toEqual(["equal", "equal", "modified"]);
    expect(diff.rows[4]!.cells[0]!.newCell?.text).toBe("Webhooks");
  });

  it("pairs same-key rows (column 0 match) even on wide tables when metadata columns change", () => {
    const oldMd = [
      "| Key | Owner | Stage | Priority | SLA |",
      "| --- | --- | --- | --- | --- |",
      "| Indexer | Alice | Alpha | P2 | 500ms |",
    ].join("\n");
    const newMd = [
      "| Key | Owner | Stage | Priority | SLA |",
      "| --- | --- | --- | --- | --- |",
      "| Indexer | Bob | GA | P0 | 50ms |",
    ].join("\n");

    const diff = diffMarkdownTable(oldMd, newMd)!;
    expect(diff.rows.map((r) => r.kind)).toEqual(["modified"]);
    expect(diff.rows[0]!.cells.map((c) => c.kind)).toEqual(["equal", "modified", "modified", "modified", "modified"]);
  });

  it("handles added and removed columns while keeping shared cells intact", () => {
    const oldMd = [
      "| 模块 | 负责人 | 状态 |",
      "| --- | --- | --- |",
      "| 渲染引擎 | 张三 | 进行中 |",
      "| 存储层 | 李四 | 已完成 |",
    ].join("\n");
    const newMd = [
      "| 模块 | 状态 | 备注 |",
      "| --- | --- | --- |",
      "| 渲染引擎 | 已完成 | 首版上线 |",
      "| 存储层 | 已完成 | 保持稳定 |",
    ].join("\n");

    const diff = diffMarkdownTable(oldMd, newMd)!;
    expect(diff.columns.map((c) => ({ kind: c.kind, old: c.oldIndex, next: c.newIndex }))).toEqual([
      { kind: "equal", old: 0, next: 0 },
      { kind: "removed", old: 1, next: null },
      { kind: "equal", old: 2, next: 1 },
      { kind: "added", old: null, next: 2 },
    ]);
    expect(diff.header.map((h) => h.kind)).toEqual(["equal", "removed", "equal", "added"]);
    expect(diff.rows.map((r) => r.kind)).toEqual(["modified", "modified"]);
    // Row 0: 模块 equal, 负责人 removed, 状态 modified, 备注 added
    expect(diff.rows[0]!.cells.map((c) => c.kind)).toEqual(["equal", "removed", "modified", "added"]);
    // Row 1: 模块 equal, 负责人 removed, 状态 equal, 备注 added
    expect(diff.rows[1]!.cells.map((c) => c.kind)).toEqual(["equal", "removed", "equal", "added"]);
  });

  it("pairs renamed column headers when body values match", () => {
    const oldMd = [
      "| Metric | Value |",
      "| --- | --- |",
      "| P50 | 12ms |",
      "| P99 | 48ms |",
    ].join("\n");
    const newMd = [
      "| Metric | Score |",
      "| --- | --- |",
      "| P50 | 12ms |",
      "| P99 | 48ms |",
    ].join("\n");

    const diff = diffMarkdownTable(oldMd, newMd)!;
    expect(diff.columns.map((c) => c.kind)).toEqual(["equal", "modified"]);
    expect(diff.header.map((h) => h.kind)).toEqual(["equal", "modified"]);
    expect(diff.rows.map((r) => r.kind)).toEqual(["equal", "equal"]);
  });

  it("handles header-only tables and safely bounds giant tables", () => {
    const headerOnly = diffMarkdownTable("| A | B |\n| - | - |", "| A | B | C |\n| - | - | - |")!;
    expect(headerOnly.columns.map((c) => c.kind)).toEqual(["equal", "equal", "added"]);
    expect(headerOnly.rows).toEqual([]);

    // 260 x 260 = 67,600 > 50,000 bound — must still complete quickly and keep shared ends
    const makeBig = (prefix: string) =>
      [
        "| ID | Value |",
        "| --- | --- |",
        "| head | same |",
        ...Array.from({ length: 260 }, (_, i) => `| ${prefix}-${i} | val-${i} |`),
        "| tail | same |",
      ].join("\n");

    const bigDiff = diffMarkdownTable(makeBig("old"), makeBig("new"))!;
    expect(bigDiff.rows[0]?.kind).toBe("equal");
    expect(bigDiff.rows.at(-1)?.kind).toBe("equal");
    expect(bigDiff.rows.length).toBe(522);
  });
});
