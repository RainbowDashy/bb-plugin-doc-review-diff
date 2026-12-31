import { describe, expect, it } from "vitest";
import { Lexer, type Tokens } from "marked";
import type { DiffBlock } from "../src/md-diff";
import {
  IMAGE_PLACEHOLDER,
  alignEqualRunStyles,
  classifyHref,
  codeLanguagePath,
  computeNavigableChanges,
  diffInlineStyles,
  diffListItems,
  extractPreviewSnippet,
  flattenInlineTokens,
  groupDiffBlocks,
  isStandaloneImageParagraph,
  parseCalloutBlockquote,
  primaryToken,
  resolveImageSrc,
  sanitizeLinkHref,
  splitListItemTokens,
} from "./markdown-diff-helpers";

function lexParagraphTokens(md: string) {
  const tok = primaryToken(md);
  if (!tok || tok.type !== "paragraph") throw new Error(`Expected paragraph for: ${md}`);
  return (tok as Tokens.Paragraph).tokens ?? [];
}

function lexList(md: string): Tokens.List {
  const tok = primaryToken(md);
  if (!tok || tok.type !== "list") throw new Error(`Expected list for: ${md}`);
  return tok as Tokens.List;
}

describe("sanitizeLinkHref and classifyHref", () => {
  it("allows relative markdown links, fragments, and safe external URLs", () => {
    expect(sanitizeLinkHref("./spec.md")).toBe("./spec.md");
    expect(sanitizeLinkHref("docs/a.md")).toBe("docs/a.md");
    expect(sanitizeLinkHref("../README.md#intro")).toBe("../README.md#intro");
    expect(sanitizeLinkHref("plan.md:42")).toBe("plan.md:42");
    expect(sanitizeLinkHref("#section-1")).toBe("#section-1");
    expect(sanitizeLinkHref("https://example.com/docs?q=1")).toBe("https://example.com/docs?q=1");
    expect(sanitizeLinkHref("http://localhost:3000")).toBe("http://localhost:3000");
    expect(sanitizeLinkHref("mailto:team@example.com")).toBe("mailto:team@example.com");

    expect(classifyHref("#section-1")).toBe("fragment");
    expect(classifyHref("https://example.com")).toBe("external");
    expect(classifyHref("mailto:team@example.com")).toBe("external");
    expect(classifyHref("./spec.md")).toBe("relative");
    expect(classifyHref("docs/a.md")).toBe("relative");
  });

  it("blocks javascript:, data:, vbscript:, leading /, protocol-relative URLs, entity smuggling, and control-char smuggling", () => {
    expect(sanitizeLinkHref("javascript:alert(1)")).toBeUndefined();
    expect(sanitizeLinkHref("  JavaScript:void(0)")).toBeUndefined();
    expect(sanitizeLinkHref("data:text/html,<script>alert(1)</script>")).toBeUndefined();
    expect(sanitizeLinkHref("vbscript:msgbox(1)")).toBeUndefined();
    expect(sanitizeLinkHref("file:///etc/passwd")).toBeUndefined();
    expect(sanitizeLinkHref("//evil.example/phish")).toBeUndefined();
    expect(sanitizeLinkHref("/etc/passwd")).toBeUndefined();
    expect(sanitizeLinkHref("/docs/spec.md")).toBeUndefined();
    expect(sanitizeLinkHref("\\windows\\system32")).toBeUndefined();
    expect(sanitizeLinkHref("javascript&colon;alert(1)")).toBeUndefined();
    expect(sanitizeLinkHref("javascript&#58;alert(1)")).toBeUndefined();
    expect(sanitizeLinkHref("javascript&#x3a;alert(1)")).toBeUndefined();
    expect(sanitizeLinkHref("javascript&#58alert(1)")).toBeUndefined();
    expect(sanitizeLinkHref("&#106;avascript:alert(1)")).toBeUndefined();
    expect(sanitizeLinkHref("java&#09;script:alert(1)")).toBeUndefined();
    expect(sanitizeLinkHref("java\tscript:alert(1)")).toBeUndefined();
    expect(sanitizeLinkHref("java\nscript:alert(1)")).toBeUndefined();
    expect(sanitizeLinkHref("")).toBeUndefined();

    // Entities after the scheme/path delimiter remain valid for safe URLs.
    expect(sanitizeLinkHref("https://example.com/a?x=1&amp;y=2")).toBe(
      "https://example.com/a?x=1&amp;y=2",
    );
    expect(sanitizeLinkHref("docs/a&amp;b.md")).toBe("docs/a&amp;b.md");
    expect(sanitizeLinkHref("mailto:a&amp;b@example.com")).toBe("mailto:a&amp;b@example.com");
  });
});

describe("resolveImageSrc and inline HTML flattening", () => {
  it("parses whitelisted inline HTML tags (<kbd>, <br>, <sup>, <sub>, <mark>) safely", () => {
    const runs = flattenInlineTokens(
      lexParagraphTokens(
        "Press <kbd>Cmd</kbd>+<kbd>K</kbd> for H<sub>2</sub>O &amp; x<sup>2</sup><br/>and <mark>note</mark>",
      ),
    );
    expect(runs).not.toBeNull();
    expect(runs!.find((r) => r.text === "Cmd")?.style.kbd).toBe(true);
    expect(runs!.find((r) => r.text === "K")?.style.kbd).toBe(true);
    expect(runs!.find((r) => r.text === "2" && r.style.sub)).toBeDefined();
    expect(runs!.find((r) => r.text === "2" && r.style.sup)).toBeDefined();
    expect(runs!.some((r) => r.text === "\n")).toBe(true);
    expect(runs!.find((r) => r.text === "note")?.style.mark).toBe(true);
    expect(runs!.map((r) => r.text).join("")).toContain("&");
  });

  it("rejects non-whitelisted raw HTML tags instead of passing them through", () => {
    expect(
      flattenInlineTokens(lexParagraphTokens("Hello <script>alert(1)</script> world")),
    ).toBeNull();
    expect(
      flattenInlineTokens(lexParagraphTokens('Look <span onclick="x()">here</span>')),
    ).toBeNull();
    expect(
      flattenInlineTokens(lexParagraphTokens('Embed <iframe src="https://evil.test"></iframe> here')),
    ).toBeNull();
  });

  it("flattens inline images with resolved asset URLs and detects standalone image paragraphs", () => {
    const base = "https://local.bb/assets/doc1";
    expect(resolveImageSrc("./arch.png", base)).toBe("https://local.bb/assets/doc1/arch.png");
    expect(resolveImageSrc("../secret.png", base)).toBeNull();
    expect(resolveImageSrc("..\\secret.png", base)).toBeNull();
    expect(resolveImageSrc("images\\..\\..\\secret.png", base)).toBeNull();
    expect(resolveImageSrc("\\etc\\passwd", base)).toBeNull();
    expect(resolveImageSrc("images\\arch.png", base)).toBe(
      "https://local.bb/assets/doc1/images/arch.png",
    );
    expect(resolveImageSrc("javascript:alert(1)", base)).toBeNull();
    expect(resolveImageSrc("data:image/svg+xml,<svg/>", base)).toBeNull();

    const paraTok = primaryToken('![System diagram](./arch.png "Arch")');
    expect(isStandaloneImageParagraph(paraTok)?.href).toBe("./arch.png");

    const runs = flattenInlineTokens(
      lexParagraphTokens("See ![Diagram](./arch.png) now."),
      base,
    );
    expect(runs).not.toBeNull();
    const imgRun = runs!.find((r) => r.text === IMAGE_PLACEHOLDER);
    expect(imgRun?.image).toEqual({
      src: "https://local.bb/assets/doc1/arch.png",
      rawHref: "./arch.png",
      alt: "Diagram",
      title: undefined,
    });
  });

  it("strips unsafe link hrefs during inline flattening while preserving link text", () => {
    const runs = flattenInlineTokens(
      lexParagraphTokens("Click [here](javascript:alert(1)) or [spec](./spec.md)."),
    );
    expect(runs).not.toBeNull();
    expect(runs!.find((r) => r.text === "here")?.style.href).toBeUndefined();
    expect(runs!.find((r) => r.text === "spec")?.style.href).toBe("./spec.md");
  });
});

describe("formatting and link-URL change detection", () => {
  it("detects inline formatting and link target changes on equal text runs", () => {
    expect(diffInlineStyles({ bold: false }, { bold: true, code: true })).toEqual([
      { kind: "format-added", flag: "bold" },
      { kind: "format-added", flag: "code" },
    ]);
    expect(diffInlineStyles({ href: "./v1.md" }, { href: "./v2.md" })).toEqual([
      { kind: "link-changed", oldHref: "./v1.md", newHref: "./v2.md" },
    ]);

    const oldRuns = flattenInlineTokens(lexParagraphTokens("Read [the spec](./v1.md) carefully."))!;
    const newRuns = flattenInlineTokens(lexParagraphTokens("Read [**the spec**](./v2.md) carefully."))!;
    const aligned = alignEqualRunStyles(oldRuns, newRuns);
    const changed = aligned.find((r) => r.text === "the spec");
    expect(changed?.changes).toEqual([
      { kind: "format-added", flag: "bold" },
      { kind: "link-changed", oldHref: "./v1.md", newHref: "./v2.md" },
    ]);
  });
});

describe("task-list and nested-list diffing", () => {
  it("marks toggled task checkboxes (- [ ] -> - [x]) as modified with checkboxChanged", () => {
    const oldList = lexList("- [ ] Ship Wave B\n- [x] Ship Wave A\n");
    const newList = lexList("- [x] Ship Wave B\n- [x] Ship Wave A\n");
    const entries = diffListItems(oldList.items, newList.items);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      kind: "modified",
      checkboxChanged: true,
    });
    expect(entries[1]?.kind).toBe("equal");
  });

  it("splits loose multi-paragraph items and nested lists for recursive diffing", () => {
    const list = lexList(
      "- Lead paragraph\n\n  Second paragraph\n\n  - Nested bullet\n",
    );
    const split = splitListItemTokens(list.items[0]!);
    expect(split.isLoose).toBe(true);
    expect(split.leadInlineTokens).not.toBeNull();
    expect(flattenInlineTokens(split.leadInlineTokens!)?.map((r) => r.text).join("")).toBe(
      "Lead paragraph",
    );
    expect(split.nestedMarkdown).toContain("Second paragraph");
    expect(split.nestedMarkdown).toContain("- Nested bullet");
  });
});

describe("removed-block grouping, preview snippets, callouts, and code paths", () => {
  it("groups consecutive removed blocks and extracts clean 1-line preview snippets", () => {
    const makeRemoved = (start: number, end: number, raw: string, changeIndex: number): DiffBlock => ({
      kind: "removed",
      oldBlock: { start, end, markdown: raw, rawMarkdown: raw },
      changeIndex,
    });

    const blocks: DiffBlock[] = [
      makeRemoved(1, 3, "## Concurrency and timeouts\nBody", 0),
      makeRemoved(5, 10, "- First item\n- Second item", 1),
      {
        kind: "added",
        newBlock: { start: 1, end: 2, markdown: "New para", rawMarkdown: "New para" },
        changeIndex: 2,
      },
      makeRemoved(12, 12, "Tail line", 3),
    ];

    const grouped = groupDiffBlocks(blocks);
    expect(grouped).toHaveLength(3);
    expect(grouped[0]).toMatchObject({
      kind: "removed-group",
      firstChangeIndex: 0,
      changeIndices: [0, 1],
      totalLines: 9,
      preview: "Concurrency and timeouts",
    });
    expect(grouped[1]?.kind).toBe("added");
    expect(grouped[2]).toMatchObject({
      kind: "removed-group",
      firstChangeIndex: 3,
      totalLines: 1,
      preview: "Tail line",
    });
  });

  it("strips markdown syntax and truncates long preview snippets cleanly", () => {
    expect(extractPreviewSnippet("### **Important** [Link Text](./a.md)")).toBe(
      "Important Link Text",
    );
    const long = extractPreviewSnippet("A".repeat(80), 20);
    expect(long.length).toBeLessThanOrEqual(20);
    expect(long.endsWith("…")).toBe(true);
  });

  it("parses GitHub callout blockquotes and maps code languages to paths", () => {
    const tokens = Lexer.lex("> [!WARNING]\n> Watch out!\n>\n> - Item 1\n", { gfm: true });
    const bq = tokens[0] as Tokens.Blockquote;
    expect(parseCalloutBlockquote(bq.text)).toEqual({
      calloutType: "WARNING",
      bodyMarkdown: "Watch out!\n\n- Item 1",
    });

    expect(codeLanguagePath("typescript")).toBe("snippet.ts");
    expect(codeLanguagePath("bash title=run.sh")).toBe("snippet.sh");
    expect(codeLanguagePath("dockerfile")).toBe("Dockerfile");
    expect(codeLanguagePath("")).toBe("snippet.txt");
  });
});

describe("computeNavigableChanges", () => {
  const sampleBlocks: DiffBlock[] = [
    {
      kind: "equal",
      oldBlock: { start: 1, end: 1, markdown: "# Title", rawMarkdown: "# Title" },
      newBlock: { start: 1, end: 1, markdown: "# Title", rawMarkdown: "# Title" },
    },
    {
      kind: "removed",
      oldBlock: { start: 3, end: 4, markdown: "Removed A", rawMarkdown: "Removed A" },
      changeIndex: 0,
    },
    {
      kind: "removed",
      oldBlock: { start: 6, end: 7, markdown: "Removed B", rawMarkdown: "Removed B" },
      changeIndex: 1,
    },
    {
      kind: "moved-from",
      oldBlock: { start: 9, end: 9, markdown: "Relocated", rawMarkdown: "Relocated" },
      moveId: 1,
    },
    {
      kind: "added",
      newBlock: { start: 3, end: 3, markdown: "Added", rawMarkdown: "Added" },
      changeIndex: 2,
    },
    {
      kind: "modified",
      oldBlock: { start: 11, end: 11, markdown: "Old", rawMarkdown: "Old" },
      newBlock: { start: 5, end: 5, markdown: "New", rawMarkdown: "New" },
      changeIndex: 3,
    },
    {
      kind: "moved",
      oldBlock: { start: 9, end: 9, markdown: "Relocated", rawMarkdown: "Relocated" },
      newBlock: { start: 7, end: 7, markdown: "Relocated", rawMarkdown: "Relocated" },
      moveId: 1,
      edited: false,
      changeIndex: 4,
    },
    {
      kind: "removed",
      oldBlock: { start: 13, end: 13, markdown: "Tail removed", rawMarkdown: "Tail removed" },
      changeIndex: 5,
    },
  ];

  it("emits one stop per removed-group in inline mode when removed blocks are shown", () => {
    expect(
      computeNavigableChanges(sampleBlocks, { hideRemoved: false, diffLayout: "inline" }),
    ).toEqual([0, 2, 3, 4, 5]);
  });

  it("skips removed-groups entirely in inline mode when hideRemoved is enabled", () => {
    expect(
      computeNavigableChanges(sampleBlocks, { hideRemoved: true, diffLayout: "inline" }),
    ).toEqual([2, 3, 4]);

    const onlyRemoved = sampleBlocks.filter((b) => b.kind === "removed");
    expect(
      computeNavigableChanges(onlyRemoved, { hideRemoved: true, diffLayout: "inline" }),
    ).toEqual([]);
  });

  it("emits every added, removed, modified, and moved block in split mode regardless of hideRemoved", () => {
    expect(
      computeNavigableChanges(sampleBlocks, { hideRemoved: false, diffLayout: "split" }),
    ).toEqual([0, 1, 2, 3, 4, 5]);
    expect(
      computeNavigableChanges(sampleBlocks, { hideRemoved: true, diffLayout: "split" }),
    ).toEqual([0, 1, 2, 3, 4, 5]);
  });
});
