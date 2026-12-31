import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  contextAround,
  findQuoteRange,
  isExcludedFromAnchors,
  isInsideDeleted,
  rangeTextExcludingDeleted,
} from "./text-ranges";

interface MockNode {
  nodeType: number;
  parentNode: MockNode | null;
  childNodes: MockNode[];
  data?: string;
  attrs?: Record<string, string>;
  hasAttribute?: (name: string) => boolean;
}

function textNode(data: string): MockNode {
  return { nodeType: 3, parentNode: null, childNodes: [], data };
}

function el(attrs: Record<string, string>, children: MockNode[]): MockNode {
  const node: MockNode = {
    nodeType: 1,
    parentNode: null,
    childNodes: children,
    attrs,
    hasAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(attrs, name);
    },
  };
  for (const child of children) child.parentNode = node;
  return node;
}

function commonAncestor(a: MockNode, b: MockNode): MockNode {
  const ancestors = new Set<MockNode>();
  let cur: MockNode | null = a;
  while (cur) {
    ancestors.add(cur);
    cur = cur.parentNode;
  }
  cur = b;
  while (cur) {
    if (ancestors.has(cur)) return cur;
    cur = cur.parentNode;
  }
  throw new Error("Disconnected mock nodes");
}

function mockRange(): Range {
  const state = {
    startContainer: null as unknown as Node,
    startOffset: 0,
    endContainer: null as unknown as Node,
    endOffset: 0,
    get collapsed() {
      return this.startContainer === this.endContainer && this.startOffset === this.endOffset;
    },
    get commonAncestorContainer() {
      return commonAncestor(
        this.startContainer as unknown as MockNode,
        this.endContainer as unknown as MockNode,
      ) as unknown as Node;
    },
    setStart(node: Node, offset: number) {
      this.startContainer = node;
      this.startOffset = offset;
    },
    setEnd(node: Node, offset: number) {
      this.endContainer = node;
      this.endOffset = offset;
    },
  };
  return state as unknown as Range;
}

describe("text-ranges diff awareness", () => {
  const originalDocument = globalThis.document;

  beforeEach(() => {
    (globalThis as unknown as { document: { createRange: () => Range } }).document = {
      createRange: mockRange,
    };
  });

  afterEach(() => {
    (globalThis as unknown as { document: Document }).document = originalDocument;
  });

  it("detects nodes inside [data-diff-del] subtrees", () => {
    const delText = textNode("old");
    const delEl = el({ "data-diff-del": "" }, [el({}, [delText])]);
    const insText = textNode("new");
    const insEl = el({ "data-diff-ins": "" }, [insText]);
    const block = el({ "data-block": "" }, [delEl, insEl]);

    expect(isInsideDeleted(delText as unknown as Node)).toBe(true);
    expect(isInsideDeleted(delEl as unknown as Node)).toBe(true);
    expect(isInsideDeleted(insText as unknown as Node)).toBe(false);
    expect(isInsideDeleted(block as unknown as Node)).toBe(false);
  });

  it("excludes [data-diff-del] text when extracting selection ranges", () => {
    const prefix = textNode("Use ");
    const delText = textNode("slow ");
    const insText = textNode("fast ");
    const suffix = textNode("indexing.");
    el({ "data-block": "" }, [
      prefix,
      el({ "data-diff-del": "" }, [delText]),
      el({ "data-diff-ins": "" }, [insText]),
      suffix,
    ]);

    const range = mockRange();
    range.setStart(prefix as unknown as Node, 0);
    range.setEnd(suffix as unknown as Node, suffix.data!.length);
    expect(rangeTextExcludingDeleted(range)).toBe("Use fast indexing.");

    // Selection starting inside a deleted span and ending in live text still captures live text only.
    const crossRange = mockRange();
    crossRange.setStart(delText as unknown as Node, 1);
    crossRange.setEnd(suffix as unknown as Node, 4);
    expect(rangeTextExcludingDeleted(crossRange)).toBe("fast inde");

    // Selection entirely inside a deleted span yields empty text.
    const delOnly = mockRange();
    delOnly.setStart(delText as unknown as Node, 0);
    delOnly.setEnd(delText as unknown as Node, 4);
    expect(rangeTextExcludingDeleted(delOnly)).toBe("");
  });

  it("matches quotes across inline deleted spans in findQuoteRange", () => {
    const t1 = textNode("The ");
    const delText = textNode("legacy");
    const insText = textNode("modern");
    const t2 = textNode(" engine runs quickly.");
    const block = el({ "data-block": "" }, [
      t1,
      el({ "data-diff-del": "" }, [delText]),
      el({ "data-diff-ins": "" }, [insText]),
      t2,
    ]);

    const range = findQuoteRange([block as unknown as Element], "The modern engine");
    expect(range).not.toBeNull();
    expect(rangeTextExcludingDeleted(range!)).toBe("The modern engine");

    // Deleted text is never matched.
    expect(findQuoteRange([block as unknown as Element], "legacy")).toBeNull();
  });

  it("ignores deleted spans in contextAround prefix and suffix", () => {
    const t1 = textNode("Before ");
    const delBefore = textNode("OLD_BEFORE ");
    const target = textNode("target phrase");
    const delAfter = textNode(" OLD_AFTER");
    const t2 = textNode(" after.");
    const block = el({ "data-block": "" }, [
      t1,
      el({ "data-diff-del": "" }, [delBefore]),
      target,
      el({ "data-diff-del": "" }, [delAfter]),
      t2,
    ]);

    const range = mockRange();
    range.setStart(target as unknown as Node, 0);
    range.setEnd(target as unknown as Node, target.data!.length);

    const ctx = contextAround(
      range,
      block as unknown as Element,
      block as unknown as Element,
    );
    expect(ctx.prefix).toBe("Before");
    expect(ctx.suffix).toBe("after.");
  });

  it("excludes [data-diff-code-opaque] from anchors and quote extraction without marking it as deleted", () => {
    const before = textNode("Intro ");
    const lineNum = textNode("12 ");
    const oldLine = textNode("-const x = 1;");
    const newLine = textNode("+const x = 2;");
    const after = textNode(" outro.");
    const opaqueCode = el({ "data-diff-code-opaque": "" }, [
      el({}, [lineNum]),
      el({}, [oldLine]),
      el({}, [newLine]),
    ]);
    const block = el({ "data-block": "" }, [before, opaqueCode, after]);

    // Opaque code blocks are excluded from anchors, NOT treated as [data-diff-del]
    // (so Clean mode never hides them).
    expect(isExcludedFromAnchors(newLine as unknown as Node)).toBe(true);
    expect(isExcludedFromAnchors(opaqueCode as unknown as Node)).toBe(true);
    expect(isInsideDeleted(newLine as unknown as Node)).toBe(false);
    expect(isInsideDeleted(opaqueCode as unknown as Node)).toBe(false);

    // Selection spanning across the opaque code block omits line numbers & diff lines.
    const acrossRange = mockRange();
    acrossRange.setStart(before as unknown as Node, 0);
    acrossRange.setEnd(after as unknown as Node, after.data!.length);
    expect(rangeTextExcludingDeleted(acrossRange)).toBe("Intro  outro.");

    // Selection strictly inside the opaque code block yields empty text.
    const insideRange = mockRange();
    insideRange.setStart(newLine as unknown as Node, 0);
    insideRange.setEnd(newLine as unknown as Node, newLine.data!.length);
    expect(rangeTextExcludingDeleted(insideRange)).toBe("");

    // Quote matching ignores opaque code text and line numbers, while matching surrounding text.
    expect(findQuoteRange([block as unknown as Element], "const x = 2;")).toBeNull();
    expect(findQuoteRange([block as unknown as Element], "12")).toBeNull();
    const matched = findQuoteRange([block as unknown as Element], "Intro outro.");
    expect(matched).not.toBeNull();
    expect(rangeTextExcludingDeleted(matched!)).toBe("Intro  outro.");
  });

  it("excludes [data-diff-ui] pills from anchors while keeping [data-diff-del] distinct", () => {
    const pillText = textNode("Moved");
    const pill = el({ "data-diff-ui": "" }, [pillText]);
    const body = textNode("Relocated paragraph.");
    const block = el({ "data-block": "" }, [pill, body]);

    expect(isExcludedFromAnchors(pillText as unknown as Node)).toBe(true);
    expect(isInsideDeleted(pillText as unknown as Node)).toBe(false);
    expect(findQuoteRange([block as unknown as Element], "Moved")).toBeNull();
    const matched = findQuoteRange([block as unknown as Element], "Relocated paragraph.");
    expect(matched).not.toBeNull();
  });
});
