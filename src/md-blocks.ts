import { Lexer } from "marked";

export interface MdBlock {
  /** 1-based, inclusive source lines. */
  start: number;
  end: number;
  markdown: string;
}

function countLines(text: string): number {
  let lines = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) lines += 1;
  }
  return lines;
}

/** Link reference definitions, appended to every block so `[x][ref]` still resolves. */
function referenceDefinitions(source: string): string {
  return source
    .split("\n")
    .filter((line) => /^ {0,3}\[[^\]\n]+\]:\s*\S/.test(line))
    .join("\n");
}

export function splitBlocks(input: string): MdBlock[] {
  const source = input.replace(/\r\n?/g, "\n");
  const blocks: MdBlock[] = [];
  let offset = 0;
  let line = 1;

  // YAML front matter renders as a code block so it can be commented too.
  const front = /^---\n([\s\S]*?)\n(?:---|\.\.\.)\n/.exec(source);
  if (front) {
    const raw = front[0];
    const lines = countLines(raw);
    blocks.push({ start: 1, end: lines, markdown: "```yaml\n" + front[1] + "\n```" });
    offset = raw.length;
    line = lines + 1;
  }

  const body = source.slice(offset);
  const definitions = referenceDefinitions(body);
  let tokens: ReturnType<typeof Lexer.lex>;
  try {
    tokens = Lexer.lex(body, { gfm: true });
  } catch {
    return [{ start: line, end: line + countLines(body), markdown: body }];
  }

  let cursor = 0;
  let cursorLine = line;
  for (const token of tokens) {
    const raw = token.raw;
    if (!raw) continue;
    let at = body.indexOf(raw, cursor);
    if (at < 0) at = cursor;
    const startLine = cursorLine + countLines(body.slice(cursor, at));
    const trailing = raw.replace(/\n+$/, "");
    const endLine = startLine + countLines(trailing);
    cursor = at + raw.length;
    cursorLine = startLine + countLines(raw);
    if (token.type === "space" || token.type === "def" || !trailing.trim()) continue;
    blocks.push({
      start: startLine,
      end: endLine,
      markdown: definitions ? `${trailing}\n\n${definitions}` : trailing,
    });
  }
  return blocks;
}

