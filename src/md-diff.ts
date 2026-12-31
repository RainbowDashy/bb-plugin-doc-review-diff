// Shared by the server and panel: no Node or DOM dependencies.
import { splitBlocks, type MdBlock } from "./md-blocks.js";
import {
  diffTableData as diffTableDataCore,
  parseMarkdownTable,
  type TableAlign,
  type TableData,
  type TableDiffCell,
  type TableDiffColumn,
  type TableDiffKind,
  type TableDiffResult,
  type TableDiffRow,
} from "./md-table-diff.js";

export {
  parseMarkdownTable,
  type TableAlign,
  type TableData,
  type TableDiffCell,
  type TableDiffColumn,
  type TableDiffKind,
  type TableDiffResult,
  type TableDiffRow,
};

export type DiffKind = "equal" | "del" | "ins";
/** One source line, including its newline when present. */
export interface LineDiffOp { kind: DiffKind; text: string }
export interface InlineDiffSegment { kind: DiffKind; text: string }
export interface DiffInlineOptions { semantic?: boolean }

export type DiffBlock =
  | { kind: "equal"; oldBlock: MdBlock; newBlock: MdBlock }
  | { kind: "added"; newBlock: MdBlock; changeIndex: number }
  | { kind: "removed"; oldBlock: MdBlock; changeIndex: number }
  | { kind: "modified"; oldBlock: MdBlock; newBlock: MdBlock; changeIndex: number }
  | { kind: "moved"; oldBlock: MdBlock; newBlock: MdBlock; edited: boolean; moveId: number; changeIndex: number }
  | { kind: "moved-from"; oldBlock: MdBlock; moveId: number };

export interface MarkdownDiffResult {
  blocks: DiffBlock[];
  stats: { added: number; removed: number; changeCount: number };
}

interface Step { kind: DiffKind; oldIndex: number; newIndex: number }

const BLOCK_PAIR_THRESHOLD = 0.38;
const MOVE_SIMILARITY_THRESHOLD = 0.82;
const MOVE_MIN_CHARS = 24;
const MOVE_MIN_TOKENS = 4;
const MAX_BLOCK_PAIR_MATRIX = 100_000;

const STOPWORDS = new Set([
  // Trivial 1-char CJK function words
  "的", "了", "在", "是", "和", "与", "对", "为", "中", "上", "下", "不", "也",
  "都", "就", "而", "及", "或", "有", "将", "把", "被", "给", "等", "着", "过",
  // Trivial English function words
  "the", "a", "an", "to", "of", "in", "on", "for", "and", "or", "is", "are",
  "be", "as", "by", "at", "it",
]);

/** Trim common ends before allocating a bounded LCS matrix. Large rewrites
 * become a replacement hunk, keeping memory and running time predictable. */
function sequenceDiff(a: readonly string[], b: readonly string[]): Step[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const steps: Step[] = [];
  for (let i = 0; i < start; i++) steps.push({ kind: "equal", oldIndex: i, newIndex: i });
  const n = endA - start, m = endB - start;
  let i = start, j = start;
  if (n + m <= 4000 && n * m <= 4_000_000) {
    const width = m + 1;
    const dp = new Uint32Array((n + 1) * width);
    for (let x = n - 1; x >= 0; x--) {
      for (let y = m - 1; y >= 0; y--) {
        dp[x * width + y] = a[start + x] === b[start + y]
          ? 1 + dp[(x + 1) * width + y + 1]!
          : Math.max(dp[(x + 1) * width + y]!, dp[x * width + y + 1]!);
      }
    }
    while (i < endA && j < endB) {
      if (a[i] === b[j]) steps.push({ kind: "equal", oldIndex: i++, newIndex: j++ });
      else if (dp[(i - start + 1) * width + j - start]! >= dp[(i - start) * width + j - start + 1]!) {
        steps.push({ kind: "del", oldIndex: i++, newIndex: j });
      } else steps.push({ kind: "ins", oldIndex: i, newIndex: j++ });
    }
  }
  while (i < endA) steps.push({ kind: "del", oldIndex: i++, newIndex: j });
  while (j < endB) steps.push({ kind: "ins", oldIndex: i, newIndex: j++ });
  while (i < a.length) steps.push({ kind: "equal", oldIndex: i++, newIndex: j++ });
  return steps;
}

export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

function lines(text: string): string[] {
  return normalizeLineEndings(text).match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

export function diffLines(oldText: string, newText: string): { ops: LineDiffOp[]; added: number; removed: number } {
  const a = lines(oldText), b = lines(newText);
  let added = 0, removed = 0;
  const ops = sequenceDiff(a, b).map((step) => {
    if (step.kind === "ins") added++;
    if (step.kind === "del") removed++;
    return { kind: step.kind, text: step.kind === "ins" ? b[step.newIndex]! : a[step.oldIndex]! };
  });
  return { ops, added, removed };
}

export function buildUnifiedPatch(oldText: string, newText: string, oldLabel: string, newLabel: string, contextLines = 3): string {
  const { ops, added, removed } = diffLines(oldText, newText);
  if (!added && !removed) return "";
  const context = Number.isFinite(contextLines) ? Math.max(0, Math.floor(contextLines)) : 3;
  const ranges: { start: number; end: number }[] = [];
  ops.forEach((op, index) => {
    if (op.kind === "equal") return;
    const start = Math.max(0, index - context), end = Math.min(ops.length, index + context + 1);
    const last = ranges.at(-1);
    if (last && start <= last.end) last.end = end;
    else ranges.push({ start, end });
  });
  const oldPositions = [1], newPositions = [1];
  for (const op of ops) {
    oldPositions.push(oldPositions.at(-1)! + (op.kind === "ins" ? 0 : 1));
    newPositions.push(newPositions.at(-1)! + (op.kind === "del" ? 0 : 1));
  }
  const label = (value: string) => value.replace(/[\r\n\t]/g, " ");
  let patch = `--- a/${label(oldLabel)}\n+++ b/${label(newLabel)}\n`;
  for (const { start, end } of ranges) {
    const oldCount = oldPositions[end]! - oldPositions[start]!;
    const newCount = newPositions[end]! - newPositions[start]!;
    patch += `@@ -${oldPositions[start]! - (oldCount === 0 ? 1 : 0)},${oldCount} +${newPositions[start]! - (newCount === 0 ? 1 : 0)},${newCount} @@\n`;
    for (let i = start; i < end; i++) {
      const op = ops[i]!;
      patch += (op.kind === "equal" ? " " : op.kind === "del" ? "-" : "+") + op.text;
      if (!op.text.endsWith("\n")) patch += "\n\\ No newline at end of file\n";
    }
  }
  return patch;
}

// Lazily cached CJK-aware word segmenter (null when unavailable in the runtime).
let cachedWordSegmenter: Intl.Segmenter | null | undefined;

function getWordSegmenter(): Intl.Segmenter | null {
  if (cachedWordSegmenter !== undefined) return cachedWordSegmenter;
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    try {
      cachedWordSegmenter = new Intl.Segmenter("zh", { granularity: "word" });
    } catch {
      cachedWordSegmenter = null;
    }
  } else {
    cachedWordSegmenter = null;
  }
  return cachedWordSegmenter;
}

// Protect cohesive ASCII identifiers/paths/versions (foo-bar, foo_bar, v1.2.3, src/md-diff.ts)
// without splitting accented Latin words (e.g. café), plus whitespace runs as single tokens.
const PROTECTED_INLINE_RE =
  /(?<![\p{Script=Latin}\p{Mark}])[A-Za-z0-9_]+(?:[./:-][A-Za-z0-9_]+)*(?![\p{Script=Latin}\p{Mark}])|\s+/gu;

const FALLBACK_GAP_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}_]+|[^\s]/gu;

function pushSegmentedGap(gap: string, out: string[], segmenter: Intl.Segmenter | null): void {
  if (gap.length === 1) {
    out.push(gap);
    return;
  }
  if (segmenter) {
    for (const part of segmenter.segment(gap)) {
      if (part.segment) out.push(part.segment);
    }
    return;
  }
  const matched = gap.match(FALLBACK_GAP_RE);
  if (matched) out.push(...matched);
}

export function tokenizeInline(text: string): string[] {
  if (!text) return [];
  const segmenter = getWordSegmenter();
  const out: string[] = [];
  let last = 0;
  for (const match of text.matchAll(PROTECTED_INLINE_RE)) {
    const idx = match.index;
    if (idx > last) pushSegmentedGap(text.slice(last, idx), out, segmenter);
    out.push(match[0]);
    last = idx + match[0].length;
  }
  if (last < text.length) pushSegmentedGap(text.slice(last), out, segmenter);
  return out;
}

function nonWhitespaceLength(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    if (ch > 32 && ch !== 160 && ch !== 0x3000) count += 1;
    else if (ch > 127 && !/\s/.test(text[i]!)) count += 1;
  }
  return count;
}

function normalizeSegments(segments: readonly InlineDiffSegment[]): InlineDiffSegment[] {
  const out: InlineDiffSegment[] = [];
  let delBuf = "";
  let insBuf = "";
  const flushEdits = () => {
    if (delBuf) {
      out.push({ kind: "del", text: delBuf });
      delBuf = "";
    }
    if (insBuf) {
      out.push({ kind: "ins", text: insBuf });
      insBuf = "";
    }
  };
  for (const seg of segments) {
    if (!seg.text) continue;
    if (seg.kind === "equal") {
      flushEdits();
      const last = out.at(-1);
      if (last?.kind === "equal") last.text += seg.text;
      else out.push({ kind: "equal", text: seg.text });
    } else if (seg.kind === "del") {
      delBuf += seg.text;
    } else {
      insBuf += seg.text;
    }
  }
  flushEdits();
  return out;
}

function isTrivialSeparator(text: string): boolean {
  if (text.includes("\n") || text.includes("\r")) return false;
  if (/[\p{L}\p{N}]/u.test(text)) return false;
  return nonWhitespaceLength(text) <= 3;
}

function shouldEliminateEquality(
  eqText: string,
  prevDel: string,
  prevIns: string,
  nextDel: string,
  nextIns: string,
): boolean {
  if (eqText.includes("\n") || eqText.includes("\r")) return false;
  const prevLen = Math.max(nonWhitespaceLength(prevDel), nonWhitespaceLength(prevIns));
  const nextLen = Math.max(nonWhitespaceLength(nextDel), nonWhitespaceLength(nextIns));
  if (prevLen === 0 || nextLen === 0) return false;
  if (isTrivialSeparator(eqText)) return true;

  const eqLen = nonWhitespaceLength(eqText);
  const minEditLen = Math.min(prevLen, nextLen);
  if (eqLen < 4 && eqLen <= minEditLen) return true;

  if (eqLen <= 6 && eqLen < minEditLen) {
    const words = tokenizeInline(eqText).filter((tok) => /[\p{L}\p{N}]/u.test(tok));
    if (words.length <= 2) return true;
  }
  return false;
}

function trimCommonTokenEdges(delText: string, insText: string): InlineDiffSegment[] {
  if (!delText && !insText) return [];
  if (!delText) return [{ kind: "ins", text: insText }];
  if (!insText) return [{ kind: "del", text: delText }];

  const delTokens = tokenizeInline(delText);
  const insTokens = tokenizeInline(insText);
  let prefix = 0;
  while (prefix < delTokens.length && prefix < insTokens.length && delTokens[prefix] === insTokens[prefix]) {
    prefix += 1;
  }
  let delEnd = delTokens.length;
  let insEnd = insTokens.length;
  while (delEnd > prefix && insEnd > prefix && delTokens[delEnd - 1] === insTokens[insEnd - 1]) {
    delEnd -= 1;
    insEnd -= 1;
  }

  const out: InlineDiffSegment[] = [];
  if (prefix > 0) out.push({ kind: "equal", text: delTokens.slice(0, prefix).join("") });
  if (delEnd > prefix) out.push({ kind: "del", text: delTokens.slice(prefix, delEnd).join("") });
  if (insEnd > prefix) out.push({ kind: "ins", text: insTokens.slice(prefix, insEnd).join("") });
  if (delEnd < delTokens.length) out.push({ kind: "equal", text: delTokens.slice(delEnd).join("") });
  return out;
}

const WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const SENTENCE_PUNCT_RE = /^[.!?。！？]+$/;

function boundaryScore(leftToken: string | undefined, rightToken: string | undefined): number {
  if (leftToken === undefined || rightToken === undefined) return 6;
  if (leftToken.includes("\n") || rightToken.includes("\n")) return 5;
  const leftWs = /^\s+$/.test(leftToken);
  const rightWs = /^\s+$/.test(rightToken);
  if (leftWs && !rightWs) return 4;
  if (!leftWs && rightWs) return 3;
  if (SENTENCE_PUNCT_RE.test(leftToken)) return 4;
  const leftWord = WORD_CHAR_RE.test(leftToken);
  const rightWord = WORD_CHAR_RE.test(rightToken);
  if (!leftWord && rightWord) return 3;
  if (leftWord && !rightWord) return 2;
  return 1;
}

function shiftEditBoundaries(segments: InlineDiffSegment[]): InlineDiffSegment[] {
  const out = segments.map((seg) => ({ ...seg }));
  for (let i = 1; i < out.length - 1; i += 1) {
    const prev = out[i - 1]!;
    const curr = out[i]!;
    const next = out[i + 1]!;
    if (prev.kind !== "equal" || curr.kind === "equal" || next.kind !== "equal") continue;

    const left = tokenizeInline(prev.text);
    const mid = tokenizeInline(curr.text);
    const right = tokenizeInline(next.text);
    if (mid.length === 0) continue;

    // Slide as far left as possible, then scan right to pick the cleanest token boundary.
    while (left.length > 0 && left[left.length - 1] === mid[mid.length - 1]) {
      const tok = left.pop()!;
      mid.pop();
      mid.unshift(tok);
      right.unshift(tok);
    }

    let bestScore =
      boundaryScore(left[left.length - 1], mid[0]) +
      boundaryScore(mid[mid.length - 1], right[0]);
    let bestLeft = left.slice();
    let bestMid = mid.slice();
    let bestRight = right.slice();

    while (right.length > 0 && mid[0] === right[0]) {
      const tok = right.shift()!;
      mid.shift();
      left.push(tok);
      mid.push(tok);
      const score =
        boundaryScore(left[left.length - 1], mid[0]) +
        boundaryScore(mid[mid.length - 1], right[0]);
      if (score >= bestScore) {
        bestScore = score;
        bestLeft = left.slice();
        bestMid = mid.slice();
        bestRight = right.slice();
      }
    }

    prev.text = bestLeft.join("");
    curr.text = bestMid.join("");
    next.text = bestRight.join("");
  }
  return normalizeSegments(out);
}

/** Semantic cleanup for inline diffs: eliminates tiny equality islands between edits,
 * normalizes edit ordering to del-then-ins, trims common token edges, and shifts boundaries cleanly. */
export function cleanupSemantic(segments: readonly InlineDiffSegment[]): InlineDiffSegment[] {
  const normalized = normalizeSegments(segments);
  if (normalized.length <= 2) return normalized;

  type StreamItem =
    | { kind: "equal"; text: string }
    | { kind: "edit"; del: string; ins: string };

  const stack: StreamItem[] = [];
  const pushEdit = (del: string, ins: string) => {
    const top = stack.at(-1);
    if (top?.kind === "edit") {
      top.del += del;
      top.ins += ins;
    } else {
      stack.push({ kind: "edit", del, ins });
    }
    while (stack.length >= 3) {
      const prev = stack[stack.length - 3]!;
      const mid = stack[stack.length - 2]!;
      const curr = stack[stack.length - 1]!;
      if (prev.kind !== "edit" || mid.kind !== "equal" || curr.kind !== "edit") break;
      if (!shouldEliminateEquality(mid.text, prev.del, prev.ins, curr.del, curr.ins)) break;
      stack.pop();
      stack.pop();
      prev.del += mid.text + curr.del;
      prev.ins += mid.text + curr.ins;
    }
  };

  for (let i = 0; i < normalized.length; ) {
    const seg = normalized[i]!;
    if (seg.kind === "equal") {
      stack.push({ kind: "equal", text: seg.text });
      i += 1;
      continue;
    }
    let del = "";
    let ins = "";
    while (i < normalized.length && normalized[i]!.kind !== "equal") {
      const cur = normalized[i++]!;
      if (cur.kind === "del") del += cur.text;
      else ins += cur.text;
    }
    pushEdit(del, ins);
  }

  const rebuilt: InlineDiffSegment[] = [];
  for (const item of stack) {
    if (item.kind === "equal") {
      rebuilt.push({ kind: "equal", text: item.text });
    } else {
      rebuilt.push(...trimCommonTokenEdges(item.del, item.ins));
    }
  }
  return shiftEditBoundaries(normalizeSegments(rebuilt));
}

export function diffInline(
  oldText: string,
  newText: string,
  options?: DiffInlineOptions,
): InlineDiffSegment[] {
  const a = tokenizeInline(oldText), b = tokenizeInline(newText);
  const result: InlineDiffSegment[] = [];
  for (const step of sequenceDiff(a, b)) {
    const text = step.kind === "ins" ? b[step.newIndex]! : a[step.oldIndex]!;
    const last = result.at(-1);
    if (last?.kind === step.kind) last.text += text;
    else result.push({ kind: step.kind, text });
  }
  if (options?.semantic === false) return result;
  return cleanupSemantic(result);
}

/** Returns true when an inline diff represents a heavy rewrite (>70% changed)
 * that is cleaner rendered as stacked old → new blocks rather than interleaved inline spans. */
export function isHeavyRewrite(segments: readonly InlineDiffSegment[]): boolean {
  let equalChars = 0;
  let delChars = 0;
  let insChars = 0;
  let editClusters = 0;
  let inEdit = false;

  for (const seg of segments) {
    const len = nonWhitespaceLength(seg.text);
    if (seg.kind === "equal") {
      equalChars += len;
      if (len > 0) inEdit = false;
    } else {
      if (seg.kind === "del") delChars += len;
      else insChars += len;
      if (!inEdit && len > 0) {
        editClusters += 1;
        inEdit = true;
      }
    }
  }

  const changedChars = delChars + insChars;
  if (changedChars < 24 || delChars === 0 || insChars === 0) return false;
  const denom = equalChars + changedChars / 2;
  const equalRatio = denom > 0 ? equalChars / denom : 1;
  if (equalRatio >= 0.3) return false;
  return editClusters >= 3 || (equalRatio < 0.2 && delChars >= 12 && insChars >= 12);
}

function blockKind(text: string): string {
  if (/^\s*(```|~~~| {4}|\t)/.test(text)) return "code";
  if (/^ {0,3}#{1,6}\s|\n {0,3}(?:=+|-+)\s*(?:\n|$)/.test(text)) return "heading";
  if (/^.*\|.*\n\s*\|?\s*:?-{3,}/.test(text)) return "table";
  if (/^\s*>/.test(text)) return "quote";
  if (/^\s*(?:[-+*]|\d+[.)])\s/.test(text)) return "list";
  return "prose";
}

function contentBlockTokens(rawMarkdown: string): { content: Set<string>; all: Set<string> } {
  const words = tokenizeInline(rawMarkdown.normalize("NFKC").toLowerCase()).filter((t) => WORD_CHAR_RE.test(t));
  const content = new Set<string>();
  const all = new Set<string>();
  for (const token of words) {
    all.add(token);
    if (!STOPWORDS.has(token)) content.add(token);
  }
  return { content, all };
}

function blockTokens(block: MdBlock): Set<string> {
  const { content, all } = contentBlockTokens(block.rawMarkdown);
  return content.size > 0 ? content : all;
}

function diceSets(x: ReadonlySet<string>, y: ReadonlySet<string>): number {
  if (x.size === 0 && y.size === 0) return 0;
  let common = 0;
  for (const token of x) if (y.has(token)) common += 1;
  return (2 * common) / (x.size + y.size);
}

function detectMovedBlocks(blocks: DiffBlock[]): void {
  interface MoveCandidate {
    blockIndex: number;
    block: MdBlock;
    trimmed: string;
    category: string;
    tokens: Set<string>;
  }

  const removedCands: MoveCandidate[] = [];
  const addedCands: MoveCandidate[] = [];

  for (let idx = 0; idx < blocks.length; idx += 1) {
    const entry = blocks[idx]!;
    if (entry.kind !== "removed" && entry.kind !== "added") continue;
    const mdBlock = entry.kind === "removed" ? entry.oldBlock : entry.newBlock;
    const trimmed = mdBlock.rawMarkdown.trim();
    if (trimmed.length < MOVE_MIN_CHARS) continue;
    const { content } = contentBlockTokens(trimmed);
    if (content.size < MOVE_MIN_TOKENS) continue;
    const candidate: MoveCandidate = {
      blockIndex: idx,
      block: mdBlock,
      trimmed,
      category: blockKind(trimmed),
      tokens: content,
    };
    if (entry.kind === "removed") removedCands.push(candidate);
    else addedCands.push(candidate);
  }

  if (
    removedCands.length === 0 ||
    addedCands.length === 0 ||
    removedCands.length * addedCands.length > MAX_BLOCK_PAIR_MATRIX
  ) {
    return;
  }

  interface MovePair {
    r: number;
    a: number;
    similarity: number;
    exact: boolean;
    distance: number;
  }

  const pairs: MovePair[] = [];
  for (let r = 0; r < removedCands.length; r += 1) {
    const rc = removedCands[r]!;
    for (let a = 0; a < addedCands.length; a += 1) {
      const ac = addedCands[a]!;
      if (rc.category !== ac.category) continue;
      const exact = rc.trimmed === ac.trimmed;
      const similarity = exact ? 1 : diceSets(rc.tokens, ac.tokens);
      if (similarity >= MOVE_SIMILARITY_THRESHOLD) {
        pairs.push({
          r,
          a,
          similarity,
          exact,
          distance: Math.abs(rc.blockIndex - ac.blockIndex),
        });
      }
    }
  }

  if (pairs.length === 0) return;

  pairs.sort((p1, p2) => {
    if (p2.similarity !== p1.similarity) return p2.similarity - p1.similarity;
    if (p2.exact !== p1.exact) return p2.exact ? 1 : -1;
    if (p1.distance !== p2.distance) return p1.distance - p2.distance;
    return p1.a - p2.a || p1.r - p2.r;
  });

  const usedRemoved = new Set<number>();
  const usedAdded = new Set<number>();
  const matched: MovePair[] = [];
  for (const pair of pairs) {
    if (usedRemoved.has(pair.r) || usedAdded.has(pair.a)) continue;
    usedRemoved.add(pair.r);
    usedAdded.add(pair.a);
    matched.push(pair);
  }

  // Assign deterministic 1-based moveIds in destination document order.
  matched.sort((p1, p2) => addedCands[p1.a]!.blockIndex - addedCands[p2.a]!.blockIndex);
  matched.forEach((pair, index) => {
    const moveId = index + 1;
    const rc = removedCands[pair.r]!;
    const ac = addedCands[pair.a]!;
    blocks[rc.blockIndex] = {
      kind: "moved-from",
      oldBlock: rc.block,
      moveId,
    };
    blocks[ac.blockIndex] = {
      kind: "moved",
      oldBlock: rc.block,
      newBlock: ac.block,
      edited: !pair.exact,
      moveId,
      changeIndex: 0,
    };
  });
}

export function diffMarkdownBlocks(oldText: string, newText: string): MarkdownDiffResult {
  const a = splitBlocks(oldText), b = splitBlocks(newText);
  const steps = sequenceDiff(a.map((x) => x.rawMarkdown.trim()), b.map((x) => x.rawMarkdown.trim()));
  const blocks: DiffBlock[] = [];
  for (let at = 0; at < steps.length;) {
    const step = steps[at]!;
    if (step.kind === "equal") {
      blocks.push({ kind: "equal", oldBlock: a[step.oldIndex]!, newBlock: b[step.newIndex]! });
      at++;
      continue;
    }
    const removed: MdBlock[] = [], added: MdBlock[] = [];
    while (at < steps.length && steps[at]!.kind !== "equal") {
      const s = steps[at++]!;
      if (s.kind === "del") removed.push(a[s.oldIndex]!);
      else added.push(b[s.newIndex]!);
    }
    // Weighted, order-preserving matching. Bound comparisons for huge rewrites.
    const n = removed.length, m = added.length;
    const bounded = n * m <= MAX_BLOCK_PAIR_MATRIX;
    const width = m + 1;
    const scores = new Float32Array(bounded ? (n + 1) * width : 0);
    const similarities = new Float32Array(bounded ? n * m : 0);
    if (bounded) {
      const oldTokens = removed.map(blockTokens), newTokens = added.map(blockTokens);
      const oldKinds = removed.map((x) => blockKind(x.rawMarkdown)), newKinds = added.map((x) => blockKind(x.rawMarkdown));
      for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
        let similarity = 0;
        if (oldKinds[i] === newKinds[j]) {
          similarity = diceSets(oldTokens[i]!, newTokens[j]!);
        }
        similarities[i * m + j] = similarity >= BLOCK_PAIR_THRESHOLD ? similarity : 0;
        scores[i * width + j] = Math.max(
          scores[(i + 1) * width + j]!,
          scores[i * width + j + 1]!,
          similarity >= BLOCK_PAIR_THRESHOLD ? similarity + scores[(i + 1) * width + j + 1]! : 0,
        );
      }
    }
    let i = 0, j = 0;
    while (i < n || j < m) {
      const similarity = bounded && i < n && j < m ? similarities[i * m + j]! : 0;
      if (similarity && scores[i * width + j]! <= similarity + scores[(i + 1) * width + j + 1]! + 0.00001) {
        blocks.push({ kind: "modified", oldBlock: removed[i++]!, newBlock: added[j++]!, changeIndex: 0 });
      } else if (i < n && (j >= m || !bounded || scores[(i + 1) * width + j]! >= scores[i * width + j + 1]!)) {
        blocks.push({ kind: "removed", oldBlock: removed[i++]!, changeIndex: 0 });
      } else blocks.push({ kind: "added", newBlock: added[j++]!, changeIndex: 0 });
    }
  }

  detectMovedBlocks(blocks);

  let changeIndex = 0;
  for (const block of blocks) {
    if (
      block.kind === "added" ||
      block.kind === "removed" ||
      block.kind === "modified" ||
      block.kind === "moved"
    ) {
      block.changeIndex = changeIndex++;
    }
  }

  const { added, removed } = diffLines(oldText, newText);
  return { blocks, stats: { added, removed, changeCount: changeIndex } };
}

export function diffTableData(oldTable: TableData, newTable: TableData): TableDiffResult {
  return diffTableDataCore(oldTable, newTable, { tokenize: tokenizeInline });
}

export function diffMarkdownTable(oldTable: TableData, newTable: TableData): TableDiffResult;
export function diffMarkdownTable(oldMarkdown: string, newMarkdown: string): TableDiffResult | null;
export function diffMarkdownTable(
  oldInput: string | TableData,
  newInput: string | TableData,
): TableDiffResult | null {
  const oldTable = typeof oldInput === "string" ? parseMarkdownTable(oldInput) : oldInput;
  const newTable = typeof newInput === "string" ? parseMarkdownTable(newInput) : newInput;
  if (!oldTable || !newTable) return null;
  return diffTableDataCore(oldTable, newTable, { tokenize: tokenizeInline });
}
