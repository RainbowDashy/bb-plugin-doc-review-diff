// Shared by the server and panel: no Node or DOM dependencies.
import { splitBlocks, type MdBlock } from "./md-blocks.js";

export type DiffKind = "equal" | "del" | "ins";
/** One source line, including its newline when present. */
export interface LineDiffOp { kind: DiffKind; text: string }
export interface InlineDiffSegment { kind: DiffKind; text: string }
export type DiffBlock =
  | { kind: "equal"; oldBlock: MdBlock; newBlock: MdBlock }
  | { kind: "added"; newBlock: MdBlock; changeIndex: number }
  | { kind: "removed"; oldBlock: MdBlock; changeIndex: number }
  | { kind: "modified"; oldBlock: MdBlock; newBlock: MdBlock; changeIndex: number };
export interface MarkdownDiffResult {
  blocks: DiffBlock[];
  stats: { added: number; removed: number; changeCount: number };
}

interface Step { kind: DiffKind; oldIndex: number; newIndex: number }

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

export function tokenizeInline(text: string): string[] {
  return text.match(/[A-Za-z0-9_]+|\s+|[^\s]/gu) ?? [];
}

export function diffInline(oldText: string, newText: string): InlineDiffSegment[] {
  const a = tokenizeInline(oldText), b = tokenizeInline(newText);
  const result: InlineDiffSegment[] = [];
  for (const step of sequenceDiff(a, b)) {
    const text = step.kind === "ins" ? b[step.newIndex]! : a[step.oldIndex]!;
    const last = result.at(-1);
    if (last?.kind === step.kind) last.text += text;
    else result.push({ kind: step.kind, text });
  }
  return result;
}

function blockKind(text: string): string {
  if (/^\s*(```|~~~| {4}|\t)/.test(text)) return "code";
  if (/^ {0,3}#{1,6}\s|\n {0,3}(?:=+|-+)\s*(?:\n|$)/.test(text)) return "heading";
  if (/^.*\|.*\n\s*\|?\s*:?-{3,}/.test(text)) return "table";
  if (/^\s*>/.test(text)) return "quote";
  if (/^\s*(?:[-+*]|\d+[.)])\s/.test(text)) return "list";
  return "prose";
}

function blockTokens(block: MdBlock): Set<string> {
  return new Set(tokenizeInline(block.rawMarkdown.normalize("NFKC").toLowerCase()).filter((t) => /[\p{L}\p{N}]/u.test(t)));
}

export function diffMarkdownBlocks(oldText: string, newText: string): MarkdownDiffResult {
  const a = splitBlocks(oldText), b = splitBlocks(newText);
  const steps = sequenceDiff(a.map((x) => x.rawMarkdown.trim()), b.map((x) => x.rawMarkdown.trim()));
  const blocks: DiffBlock[] = [];
  let changeIndex = 0;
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
    const bounded = n * m <= 100_000;
    const width = m + 1;
    const scores = new Float32Array(bounded ? (n + 1) * width : 0);
    const similarities = new Float32Array(bounded ? n * m : 0);
    if (bounded) {
      const oldTokens = removed.map(blockTokens), newTokens = added.map(blockTokens);
      const oldKinds = removed.map((x) => blockKind(x.rawMarkdown)), newKinds = added.map((x) => blockKind(x.rawMarkdown));
      for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
        let similarity = 0;
        if (oldKinds[i] === newKinds[j]) {
          const x = oldTokens[i]!, y = newTokens[j]!;
          let common = 0;
          for (const token of x) if (y.has(token)) common++;
          similarity = x.size + y.size ? 2 * common / (x.size + y.size) : 0;
        }
        similarities[i * m + j] = similarity >= 0.32 ? similarity : 0;
        scores[i * width + j] = Math.max(scores[(i + 1) * width + j]!, scores[i * width + j + 1]!,
          similarity >= 0.32 ? similarity + scores[(i + 1) * width + j + 1]! : 0);
      }
    }
    let i = 0, j = 0;
    while (i < n || j < m) {
      const similarity = bounded && i < n && j < m ? similarities[i * m + j]! : 0;
      if (similarity && scores[i * width + j]! <= similarity + scores[(i + 1) * width + j + 1]! + 0.00001) {
        blocks.push({ kind: "modified", oldBlock: removed[i++]!, newBlock: added[j++]!, changeIndex: changeIndex++ });
      } else if (i < n && (j >= m || !bounded || scores[(i + 1) * width + j]! >= scores[i * width + j + 1]!)) {
        blocks.push({ kind: "removed", oldBlock: removed[i++]!, changeIndex: changeIndex++ });
      } else blocks.push({ kind: "added", newBlock: added[j++]!, changeIndex: changeIndex++ });
    }
  }
  const { added, removed } = diffLines(oldText, newText);
  return { blocks, stats: { added, removed, changeCount: changeIndex } };
}
