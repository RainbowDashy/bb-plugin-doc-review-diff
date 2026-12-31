// Shared by the server and panel: no Node or DOM dependencies.
import { Lexer, type Token, type Tokens } from "marked";

export type TableAlign = "center" | "left" | "right" | null;
export type TableDiffKind = "equal" | "added" | "removed" | "modified";

export interface TableData {
  header: Tokens.TableCell[];
  align: TableAlign[];
  rows: Tokens.TableCell[][];
}

export interface TableDiffColumn {
  kind: TableDiffKind;
  oldIndex: number | null;
  newIndex: number | null;
  align: TableAlign;
}

export interface TableDiffCell {
  kind: TableDiffKind;
  oldCell: Tokens.TableCell | null;
  newCell: Tokens.TableCell | null;
}

export interface TableDiffRow {
  kind: TableDiffKind;
  oldRowIndex: number | null;
  newRowIndex: number | null;
  cells: TableDiffCell[];
}

export interface TableDiffResult {
  columns: TableDiffColumn[];
  header: TableDiffCell[];
  rows: TableDiffRow[];
}

export interface TableDiffOptions {
  tokenize?: (text: string) => string[];
}

const MAX_TABLE_MATRIX = 50_000;
const COLUMN_PAIR_THRESHOLD = 0.35;
const ROW_PAIR_THRESHOLD = 0.35;
const BODY_SAMPLE_LIMIT = 40;

const FALLBACK_WORD_RE =
  /[A-Za-z0-9_]+(?:[./:-][A-Za-z0-9_]+)*|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}_]+|[^\s]/gu;

function defaultTokenize(text: string): string[] {
  return text.match(FALLBACK_WORD_RE) ?? [];
}

/** Parses a single GFM Markdown table block (optionally with trailing link reference definitions). */
export function parseMarkdownTable(markdown: string): TableData | null {
  try {
    const tokens = Lexer.lex(markdown, { gfm: true });
    const meaningful = tokens.filter((tok) => tok.type !== "space" && tok.type !== "def");
    if (meaningful.length !== 1 || meaningful[0]!.type !== "table") return null;
    const table = meaningful[0] as Tokens.Table;
    return {
      header: table.header,
      align: table.align,
      rows: table.rows,
    };
  } catch {
    return null;
  }
}

function normalizeCellText(cell: Tokens.TableCell | null | undefined): string {
  return (cell?.text ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
}

function collectTokenTargets(tokens: readonly Token[] | undefined, out: string[]): void {
  if (!tokens) return;
  for (const token of tokens) {
    if (token.type === "link" || token.type === "image") {
      const target = token as Tokens.Link | Tokens.Image;
      out.push(`${token.type}:${target.href}:${target.title ?? ""}`);
    }
    const nested = (token as { tokens?: Token[] }).tokens;
    if (nested && nested.length > 0) collectTokenTargets(nested, out);
  }
}

function cellEqual(a: Tokens.TableCell | null, b: Tokens.TableCell | null): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  if (normalizeCellText(a) !== normalizeCellText(b)) return false;
  const targetsA: string[] = [];
  const targetsB: string[] = [];
  collectTokenTargets(a.tokens, targetsA);
  collectTokenTargets(b.tokens, targetsB);
  if (targetsA.length !== targetsB.length) return false;
  for (let i = 0; i < targetsA.length; i += 1) {
    if (targetsA[i] !== targetsB[i]) return false;
  }
  return true;
}

function wordTokenSet(text: string, tokenize: (value: string) => string[]): Set<string> {
  const normalized = text.normalize("NFKC").toLowerCase();
  const tokens = tokenize(normalized).filter((tok) => /[\p{L}\p{N}]/u.test(tok));
  if (tokens.length > 0) return new Set(tokens);
  const trimmed = normalized.replace(/\s+/g, "");
  return trimmed ? new Set(Array.from(trimmed)) : new Set();
}

function diceSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let common = 0;
  for (const tok of a) if (b.has(tok)) common += 1;
  return (2 * common) / (a.size + b.size);
}

interface AlignStep {
  kind: "equal" | "del" | "ins";
  oldIndex: number;
  newIndex: number;
}

function boundedLcs(a: readonly string[], b: readonly string[], maxCells: number): AlignStep[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const steps: AlignStep[] = [];
  for (let i = 0; i < start; i += 1) steps.push({ kind: "equal", oldIndex: i, newIndex: i });
  const n = endA - start;
  const m = endB - start;
  let i = start;
  let j = start;
  if (n * m <= maxCells) {
    const width = m + 1;
    const dp = new Uint32Array((n + 1) * width);
    for (let x = n - 1; x >= 0; x -= 1) {
      for (let y = m - 1; y >= 0; y -= 1) {
        dp[x * width + y] =
          a[start + x] === b[start + y]
            ? 1 + dp[(x + 1) * width + y + 1]!
            : Math.max(dp[(x + 1) * width + y]!, dp[x * width + y + 1]!);
      }
    }
    while (i < endA && j < endB) {
      if (a[i] === b[j]) steps.push({ kind: "equal", oldIndex: i++, newIndex: j++ });
      else if (dp[(i - start + 1) * width + j - start]! >= dp[(i - start) * width + j - start + 1]!) {
        steps.push({ kind: "del", oldIndex: i++, newIndex: j });
      } else {
        steps.push({ kind: "ins", oldIndex: i, newIndex: j++ });
      }
    }
  }
  while (i < endA) steps.push({ kind: "del", oldIndex: i++, newIndex: j });
  while (j < endB) steps.push({ kind: "ins", oldIndex: i, newIndex: j++ });
  while (i < a.length) steps.push({ kind: "equal", oldIndex: i++, newIndex: j++ });
  return steps;
}

function pairHunkBySimilarity<T>(
  removed: readonly T[],
  added: readonly T[],
  threshold: number,
  scorePair: (oldItem: T, newItem: T) => number,
): Array<
  | { kind: "modified"; oldItem: T; newItem: T }
  | { kind: "removed"; oldItem: T }
  | { kind: "added"; newItem: T }
> {
  const n = removed.length;
  const m = added.length;
  const bounded = n * m <= MAX_TABLE_MATRIX;
  const width = m + 1;
  const scores = new Float32Array(bounded ? (n + 1) * width : 0);
  const sims = new Float32Array(bounded ? n * m : 0);
  if (bounded) {
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        const sim = scorePair(removed[i]!, added[j]!);
        const kept = sim >= threshold ? sim : 0;
        sims[i * m + j] = kept;
        scores[i * width + j] = Math.max(
          scores[(i + 1) * width + j]!,
          scores[i * width + j + 1]!,
          kept > 0 ? kept + scores[(i + 1) * width + j + 1]! : 0,
        );
      }
    }
  }
  const out: Array<
    | { kind: "modified"; oldItem: T; newItem: T }
    | { kind: "removed"; oldItem: T }
    | { kind: "added"; newItem: T }
  > = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    const sim = bounded && i < n && j < m ? sims[i * m + j]! : 0;
    if (sim > 0 && scores[i * width + j]! <= sim + scores[(i + 1) * width + j + 1]! + 1e-5) {
      out.push({ kind: "modified", oldItem: removed[i++]!, newItem: added[j++]! });
    } else if (i < n && (j >= m || !bounded || scores[(i + 1) * width + j]! >= scores[i * width + j + 1]!)) {
      out.push({ kind: "removed", oldItem: removed[i++]! });
    } else {
      out.push({ kind: "added", newItem: added[j++]! });
    }
  }
  return out;
}

function columnBodyTokens(rows: readonly Tokens.TableCell[][], colIndex: number, tokenize: (v: string) => string[]): Set<string> {
  const limit = Math.min(rows.length, BODY_SAMPLE_LIMIT);
  const tokens = new Set<string>();
  for (let r = 0; r < limit; r += 1) {
    const text = normalizeCellText(rows[r]?.[colIndex]);
    if (!text) continue;
    for (const tok of wordTokenSet(text, tokenize)) tokens.add(tok);
  }
  return tokens;
}

function alignColumns(
  oldTable: TableData,
  newTable: TableData,
  tokenize: (text: string) => string[],
): TableDiffColumn[] {
  const oldKeys = oldTable.header.map((cell) => normalizeCellText(cell).toLowerCase());
  const newKeys = newTable.header.map((cell) => normalizeCellText(cell).toLowerCase());
  const steps = boundedLcs(oldKeys, newKeys, MAX_TABLE_MATRIX);

  const oldHeaderSets = oldTable.header.map((cell) => wordTokenSet(normalizeCellText(cell), tokenize));
  const newHeaderSets = newTable.header.map((cell) => wordTokenSet(normalizeCellText(cell), tokenize));
  const oldBodySets = new Map<number, Set<string>>();
  const newBodySets = new Map<number, Set<string>>();

  const getOldBodySet = (idx: number) => {
    let set = oldBodySets.get(idx);
    if (!set) {
      set = columnBodyTokens(oldTable.rows, idx, tokenize);
      oldBodySets.set(idx, set);
    }
    return set;
  };
  const getNewBodySet = (idx: number) => {
    let set = newBodySets.get(idx);
    if (!set) {
      set = columnBodyTokens(newTable.rows, idx, tokenize);
      newBodySets.set(idx, set);
    }
    return set;
  };

  const columns: TableDiffColumn[] = [];
  for (let at = 0; at < steps.length; ) {
    const step = steps[at]!;
    if (step.kind === "equal") {
      const oldCell = oldTable.header[step.oldIndex] ?? null;
      const newCell = newTable.header[step.newIndex] ?? null;
      columns.push({
        kind: cellEqual(oldCell, newCell) ? "equal" : "modified",
        oldIndex: step.oldIndex,
        newIndex: step.newIndex,
        align: newTable.align[step.newIndex] ?? oldTable.align[step.oldIndex] ?? null,
      });
      at += 1;
      continue;
    }
    const removed: number[] = [];
    const added: number[] = [];
    while (at < steps.length && steps[at]!.kind !== "equal") {
      const s = steps[at++]!;
      if (s.kind === "del") removed.push(s.oldIndex);
      else added.push(s.newIndex);
    }
    const paired = pairHunkBySimilarity(removed, added, COLUMN_PAIR_THRESHOLD, (oldIdx, newIdx) => {
      const headerSim = diceSimilarity(oldHeaderSets[oldIdx]!, newHeaderSets[newIdx]!);
      const bodySim =
        oldTable.rows.length > 0 && newTable.rows.length > 0
          ? diceSimilarity(getOldBodySet(oldIdx), getNewBodySet(newIdx))
          : 0;
      return Math.max(headerSim, bodySim);
    });
    for (const entry of paired) {
      if (entry.kind === "modified") {
        const oldCell = oldTable.header[entry.oldItem] ?? null;
        const newCell = newTable.header[entry.newItem] ?? null;
        columns.push({
          kind: cellEqual(oldCell, newCell) ? "equal" : "modified",
          oldIndex: entry.oldItem,
          newIndex: entry.newItem,
          align: newTable.align[entry.newItem] ?? oldTable.align[entry.oldItem] ?? null,
        });
      } else if (entry.kind === "removed") {
        columns.push({
          kind: "removed",
          oldIndex: entry.oldItem,
          newIndex: null,
          align: oldTable.align[entry.oldItem] ?? null,
        });
      } else {
        columns.push({
          kind: "added",
          oldIndex: null,
          newIndex: entry.newItem,
          align: newTable.align[entry.newItem] ?? null,
        });
      }
    }
  }
  return columns;
}

function rowSignature(row: readonly Tokens.TableCell[], colIndices: readonly number[]): string {
  return colIndices.map((idx) => normalizeCellText(row[idx])).join("\u0000");
}

function alignRows(
  oldTable: TableData,
  newTable: TableData,
  columns: readonly TableDiffColumn[],
  tokenize: (text: string) => string[],
): TableDiffRow[] {
  const sharedCols = columns.filter(
    (col): col is TableDiffColumn & { oldIndex: number; newIndex: number } =>
      col.oldIndex !== null && col.newIndex !== null,
  );
  const oldKeyCols =
    sharedCols.length > 0
      ? sharedCols.map((c) => c.oldIndex)
      : oldTable.header.map((_, idx) => idx);
  const newKeyCols =
    sharedCols.length > 0
      ? sharedCols.map((c) => c.newIndex)
      : newTable.header.map((_, idx) => idx);

  const oldSigs = oldTable.rows.map((row) => rowSignature(row, oldKeyCols));
  const newSigs = newTable.rows.map((row) => rowSignature(row, newKeyCols));
  const steps = boundedLcs(oldSigs, newSigs, MAX_TABLE_MATRIX);

  // Column 0 acts as the primary row key; weight it higher so two rows that only
  // share a generic status cell do not falsely pair, while an exact row-key match pairs.
  const keyColCount = sharedCols.length;
  const primaryColWeight = keyColCount > 1 ? Math.max(2, (keyColCount - 1) * 0.65) : 1;

  const cellSimilarity = (oldCell: Tokens.TableCell | null, newCell: Tokens.TableCell | null): number => {
    const oldNorm = normalizeCellText(oldCell);
    const newNorm = normalizeCellText(newCell);
    if (!oldNorm && !newNorm) return -1;
    if (oldNorm === newNorm) return 1;
    if (!oldNorm || !newNorm) return 0;
    return diceSimilarity(wordTokenSet(oldNorm, tokenize), wordTokenSet(newNorm, tokenize));
  };

  const scoreRowPair = (oldRowIdx: number, newRowIdx: number): number => {
    const oldRow = oldTable.rows[oldRowIdx]!;
    const newRow = newTable.rows[newRowIdx]!;
    if (sharedCols.length === 0) {
      const oldAll = wordTokenSet(oldRow.map(normalizeCellText).join(" "), tokenize);
      const newAll = wordTokenSet(newRow.map(normalizeCellText).join(" "), tokenize);
      return diceSimilarity(oldAll, newAll);
    }
    let weightedSum = 0;
    let totalWeight = 0;
    for (let k = 0; k < sharedCols.length; k += 1) {
      const col = sharedCols[k]!;
      const sim = cellSimilarity(oldRow[col.oldIndex] ?? null, newRow[col.newIndex] ?? null);
      if (sim < 0) continue;
      const isPrimary = k === 0 && (col.oldIndex === 0 || col.newIndex === 0);
      const weight = isPrimary ? primaryColWeight : 1;
      weightedSum += weight * sim;
      totalWeight += weight;
    }
    return totalWeight > 0 ? weightedSum / totalWeight : 0;
  };

  const buildPairedRow = (oldRowIndex: number, newRowIndex: number): TableDiffRow => {
    const oldRow = oldTable.rows[oldRowIndex]!;
    const newRow = newTable.rows[newRowIndex]!;
    let anyChanged = false;
    const cells: TableDiffCell[] = columns.map((col) => {
      if (col.kind === "added") {
        anyChanged = true;
        return { kind: "added", oldCell: null, newCell: newRow[col.newIndex!] ?? null };
      }
      if (col.kind === "removed") {
        anyChanged = true;
        return { kind: "removed", oldCell: oldRow[col.oldIndex!] ?? null, newCell: null };
      }
      const oldCell = oldRow[col.oldIndex!] ?? null;
      const newCell = newRow[col.newIndex!] ?? null;
      if (cellEqual(oldCell, newCell)) {
        return { kind: "equal", oldCell, newCell };
      }
      anyChanged = true;
      return { kind: "modified", oldCell, newCell };
    });
    return {
      kind: anyChanged ? "modified" : "equal",
      oldRowIndex,
      newRowIndex,
      cells,
    };
  };

  const buildRemovedRow = (oldRowIndex: number): TableDiffRow => {
    const oldRow = oldTable.rows[oldRowIndex]!;
    return {
      kind: "removed",
      oldRowIndex,
      newRowIndex: null,
      cells: columns.map((col) => ({
        kind: "removed",
        oldCell: col.oldIndex !== null ? (oldRow[col.oldIndex] ?? null) : null,
        newCell: null,
      })),
    };
  };

  const buildAddedRow = (newRowIndex: number): TableDiffRow => {
    const newRow = newTable.rows[newRowIndex]!;
    return {
      kind: "added",
      oldRowIndex: null,
      newRowIndex,
      cells: columns.map((col) => ({
        kind: "added",
        oldCell: null,
        newCell: col.newIndex !== null ? (newRow[col.newIndex] ?? null) : null,
      })),
    };
  };

  const rows: TableDiffRow[] = [];
  for (let at = 0; at < steps.length; ) {
    const step = steps[at]!;
    if (step.kind === "equal") {
      rows.push(buildPairedRow(step.oldIndex, step.newIndex));
      at += 1;
      continue;
    }
    const removed: number[] = [];
    const added: number[] = [];
    while (at < steps.length && steps[at]!.kind !== "equal") {
      const s = steps[at++]!;
      if (s.kind === "del") removed.push(s.oldIndex);
      else added.push(s.newIndex);
    }
    const paired = pairHunkBySimilarity(removed, added, ROW_PAIR_THRESHOLD, scoreRowPair);
    for (const entry of paired) {
      if (entry.kind === "modified") rows.push(buildPairedRow(entry.oldItem, entry.newItem));
      else if (entry.kind === "removed") rows.push(buildRemovedRow(entry.oldItem));
      else rows.push(buildAddedRow(entry.newItem));
    }
  }
  return rows;
}

export function diffTableData(
  oldTable: TableData,
  newTable: TableData,
  options?: TableDiffOptions,
): TableDiffResult {
  const tokenize = options?.tokenize ?? defaultTokenize;
  const columns = alignColumns(oldTable, newTable, tokenize);
  const header: TableDiffCell[] = columns.map((col) => {
    const oldCell = col.oldIndex !== null ? (oldTable.header[col.oldIndex] ?? null) : null;
    const newCell = col.newIndex !== null ? (newTable.header[col.newIndex] ?? null) : null;
    if (col.kind === "added") return { kind: "added", oldCell: null, newCell };
    if (col.kind === "removed") return { kind: "removed", oldCell, newCell: null };
    return {
      kind: cellEqual(oldCell, newCell) ? "equal" : "modified",
      oldCell,
      newCell,
    };
  });
  const rows = alignRows(oldTable, newTable, columns, tokenize);
  return { columns, header, rows };
}

export function diffMarkdownTable(
  oldTable: TableData,
  newTable: TableData,
  options?: TableDiffOptions,
): TableDiffResult;
export function diffMarkdownTable(
  oldMarkdown: string,
  newMarkdown: string,
  options?: TableDiffOptions,
): TableDiffResult | null;
export function diffMarkdownTable(
  oldInput: string | TableData,
  newInput: string | TableData,
  options?: TableDiffOptions,
): TableDiffResult | null {
  const oldTable = typeof oldInput === "string" ? parseMarkdownTable(oldInput) : oldInput;
  const newTable = typeof newInput === "string" ? parseMarkdownTable(newInput) : newInput;
  if (!oldTable || !newTable) return null;
  return diffTableData(oldTable, newTable, options);
}
