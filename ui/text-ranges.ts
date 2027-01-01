// DOM text search and CSS Custom Highlight plumbing for the Markdown view.

interface TextIndex {
  /** Whitespace-collapsed text of the scope. */
  text: string;
  /** For each character of `text`, the node and offset it came from. */
  nodes: Text[];
  offsets: number[];
}

function hasElementAttr(node: Node | null, name: string): boolean {
  return Boolean(
    node &&
      "hasAttribute" in node &&
      typeof (node as Element).hasAttribute === "function" &&
      (node as Element).hasAttribute(name),
  );
}

function isDiffDelElement(node: Node | null): boolean {
  return hasElementAttr(node, "data-diff-del");
}

function isExcludedAnchorElement(node: Node | null): boolean {
  return (
    hasElementAttr(node, "data-diff-del") ||
    hasElementAttr(node, "data-diff-code-opaque") ||
    hasElementAttr(node, "data-diff-ui")
  );
}

/** True when `node` is or lies inside a `[data-diff-del]` deleted-diff element. */
export function isInsideDeleted(node: Node | null): boolean {
  let current: Node | null = node;
  while (current) {
    if (isDiffDelElement(current)) return true;
    current = current.parentNode ?? null;
  }
  return false;
}

/**
 * True when `node` is or lies inside a DOM subtree excluded from comment anchors
 * (`[data-diff-del]`, host-owned `[data-diff-code-opaque]`, or `[data-diff-ui]`).
 */
export function isExcludedFromAnchors(node: Node | null): boolean {
  let current: Node | null = node;
  while (current) {
    if (isExcludedAnchorElement(current)) return true;
    current = current.parentNode ?? null;
  }
  return false;
}

function collectLiveTextNodes(node: Node, out: Text[]): void {
  if (isExcludedAnchorElement(node)) return;
  if (node.nodeType === 3) {
    out.push(node as Text);
    return;
  }
  const children = node.childNodes;
  for (let i = 0; i < children.length; i += 1) {
    collectLiveTextNodes(children[i]!, out);
  }
}

function indexText(scopes: readonly Element[]): TextIndex {
  const index: TextIndex = { text: "", nodes: [], offsets: [] };
  let lastWasSpace = true;
  for (const scope of scopes) {
    if (isExcludedFromAnchors(scope)) continue;
    const textNodes: Text[] = [];
    collectLiveTextNodes(scope, textNodes);
    for (const node of textNodes) {
      const value = node.data;
      for (let offset = 0; offset < value.length; offset += 1) {
        const char = value[offset]!;
        const space = /\s/.test(char);
        if (space && lastWasSpace) continue;
        index.text += space ? " " : char;
        index.nodes.push(node);
        index.offsets.push(offset);
        lastWasSpace = space;
      }
    }
    if (!lastWasSpace) {
      // Block boundaries behave like whitespace in selections.
      index.text += " ";
      index.nodes.push(index.nodes[index.nodes.length - 1]!);
      index.offsets.push(index.offsets[index.offsets.length - 1]! + 1);
      lastWasSpace = true;
    }
  }
  return index;
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Extracts text from a DOM Range while skipping any text inside `[data-diff-del]`,
 * `[data-diff-code-opaque]`, or `[data-diff-ui]` elements. Ensures selections
 * across Rendered Diff blocks quote only the live new document version.
 */
export function rangeTextExcludingDeleted(range: Range): string {
  if (range.collapsed) return "";
  const root = range.commonAncestorContainer;
  if (!root || isExcludedFromAnchors(root)) return "";

  const { startContainer, startOffset, endContainer, endOffset } = range;
  let started = false;
  let done = false;
  let out = "";

  const walk = (node: Node, excluded: boolean): void => {
    if (done) return;
    if (node.nodeType === 3) {
      const text = (node as Text).data ?? "";
      const isStart = node === startContainer;
      const isEnd = node === endContainer;
      if (isStart && isEnd) {
        if (!excluded) out += text.slice(startOffset, endOffset);
        started = true;
        done = true;
        return;
      }
      if (isStart) {
        started = true;
        if (!excluded) out += text.slice(startOffset);
        return;
      }
      if (isEnd) {
        if (started && !excluded) out += text.slice(0, endOffset);
        done = true;
        return;
      }
      if (started && !excluded) out += text;
      return;
    }

    const isStart = node === startContainer;
    const isEnd = node === endContainer;
    const nextExcluded = excluded || isExcludedAnchorElement(node);
    const children = node.childNodes;
    for (let i = 0; i <= children.length; i += 1) {
      if (isStart && i === startOffset) started = true;
      if (isEnd && i === endOffset) {
        done = true;
        break;
      }
      if (i < children.length && !done) {
        walk(children[i]!, nextExcluded);
      }
    }
  };

  walk(root, false);
  return out;
}

/**
 * Finds `quote` inside `scopes` and returns a DOM range over it. When the
 * quote occurs more than once, the occurrence whose preceding text ends with
 * `prefix` wins. Text inside `[data-diff-del]` elements is ignored.
 */
export function findQuoteRange(
  scopes: readonly Element[],
  quote: string,
  prefix = "",
): Range | null {
  const wanted = collapse(quote);
  if (!wanted || scopes.length === 0) return null;
  const index = indexText(scopes);
  const lowerText = index.text.toLowerCase();
  const lowerWanted = wanted.toLowerCase();
  const hints = collapse(prefix).toLowerCase().slice(-24);
  let best = -1;
  let at = lowerText.indexOf(lowerWanted);
  while (at >= 0) {
    if (best < 0) best = at;
    if (hints && lowerText.slice(Math.max(0, at - hints.length - 1), at).trim().endsWith(hints)) {
      best = at;
      break;
    }
    at = lowerText.indexOf(lowerWanted, at + 1);
  }
  if (best < 0) return null;
  const endChar = best + wanted.length - 1;
  const range = document.createRange();
  try {
    range.setStart(index.nodes[best]!, index.offsets[best]!);
    const endNode = index.nodes[endChar]!;
    range.setEnd(endNode, Math.min(index.offsets[endChar]! + 1, endNode.data.length));
  } catch {
    return null;
  }
  return range;
}

/** Text immediately before and after a range, within the blocks it starts and ends in. */
export function contextAround(
  range: Range,
  startScope: Element,
  endScope: Element,
): { prefix: string; suffix: string } {
  const before = document.createRange();
  before.setStart(startScope, 0);
  before.setEnd(range.startContainer, range.startOffset);
  const after = document.createRange();
  after.setStart(range.endContainer, range.endOffset);
  after.setEnd(endScope, endScope.childNodes.length);
  return {
    prefix: collapse(rangeTextExcludingDeleted(before)).slice(-60),
    suffix: collapse(rangeTextExcludingDeleted(after)).slice(0, 60),
  };
}

// --- Highlights -----------------------------------------------------------
//
// CSS highlight names are global to the page, while several review tabs can
// be open at once. Each view registers its ranges here and the registry
// publishes the union under three names styled in app.css.

type Layer = "comment" | "active" | "pending";

const LAYERS: Layer[] = ["comment", "active", "pending"];
const registry = new Map<string, Record<Layer, Range[]>>();

interface HighlightApi {
  highlights?: Map<string, unknown>;
}

function publishHighlights(): void {
  const api = (globalThis.CSS as unknown as HighlightApi | undefined)?.highlights;
  const HighlightCtor = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown })
    .Highlight;
  if (!api || !HighlightCtor) return;
  for (const layer of LAYERS) {
    const ranges = [...registry.values()].flatMap((entry) => entry[layer]);
    const name = `doc-review-diff-${layer}`;
    if (ranges.length === 0) api.delete(name);
    else api.set(name, new HighlightCtor(...ranges));
  }
}

export function setHighlights(owner: string, layers: Partial<Record<Layer, Range[]>>): void {
  registry.set(owner, {
    comment: layers.comment ?? [],
    active: layers.active ?? [],
    pending: layers.pending ?? [],
  });
  publishHighlights();
}

export function clearHighlights(owner: string): void {
  registry.delete(owner);
  publishHighlights();
}

export function supportsHighlights(): boolean {
  return Boolean(
    (globalThis.CSS as unknown as HighlightApi | undefined)?.highlights &&
      (globalThis as unknown as { Highlight?: unknown }).Highlight,
  );
}
