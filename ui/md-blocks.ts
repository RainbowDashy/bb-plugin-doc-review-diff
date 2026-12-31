// Splits Markdown into top-level blocks that remember their source lines, so
// a selection in the rendered view maps back to line numbers in the file.
export { splitBlocks, type MdBlock } from "../src/md-blocks.js";

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * Points relative image paths at a URL that serves the document's folder.
 * bb's Markdown renderer reads a src that starts with "/" as a path on disk,
 * so an origin-relative preview URL gets the page origin in front.
 */
export function rewriteImages(
  markdown: string,
  baseUrl: string | null,
  origin: string | undefined = globalThis.location?.origin,
): string {
  if (!baseUrl) return markdown;
  const absolute = baseUrl.startsWith("/") && !baseUrl.startsWith("//") && origin ? new URL(baseUrl, origin).href : baseUrl;
  const base = absolute.replace(/\/+$/, "");
  const resolve = (target: string): string => {
    if (SCHEME.test(target) || target.startsWith("/") || target.startsWith("#")) return target;
    const clean = target.replace(/^\.\//, "");
    if (clean.split("/").some((segment) => segment === "..")) return target;
    return `${base}/${clean.split("/").map(encodeURIComponent).join("/")}`;
  };
  return markdown
    .replace(
      /(!\[[^\]]*\]\(\s*)(?:<([^>]+)>|([^)\s]+))/g,
      (_, head: string, angled: string | undefined, plain: string | undefined) =>
        angled !== undefined ? `${head}<${resolve(angled)}>` : `${head}${resolve(plain ?? "")}`,
    )
    .replace(/(<img\b[^>]*\bsrc=["'])([^"']+)(["'])/gi, (_, head: string, target: string, tail: string) => `${head}${resolve(target)}${tail}`);
}

function normalizeForSearch(text: string): string {
  return text
    .replace(/[*_`~#>|\\[\]()!]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * Narrows a selection to the source lines that contain it. Rendered text
 * drops Markdown syntax, so both sides are normalized before matching; when
 * nothing matches, the block's own range stands.
 */
export function narrowLines(
  sourceLines: readonly string[],
  range: { start: number; end: number },
  quote: string,
): { start: number; end: number } {
  const wanted = normalizeForSearch(quote);
  if (!wanted) return range;
  const offsets: { line: number; from: number }[] = [];
  let joined = "";
  for (let line = range.start; line <= range.end; line += 1) {
    const text = normalizeForSearch(sourceLines[line - 1] ?? "");
    if (!text) continue;
    if (joined) joined += " ";
    offsets.push({ line, from: joined.length });
    joined += text;
  }
  const lineAt = (position: number): number => {
    let found = range.start;
    for (const entry of offsets) {
      if (entry.from <= position) found = entry.line;
      else break;
    }
    return found;
  };
  const exact = joined.indexOf(wanted);
  if (exact >= 0) {
    return { start: lineAt(exact), end: lineAt(exact + wanted.length - 1) };
  }
  const head = wanted.slice(0, 40);
  const tail = wanted.slice(-40);
  const headAt = joined.indexOf(head);
  const tailAt = joined.lastIndexOf(tail);
  if (headAt >= 0 && tailAt >= headAt) {
    return { start: lineAt(headAt), end: lineAt(tailAt + tail.length - 1) };
  }
  if (headAt >= 0) return { start: lineAt(headAt), end: range.end };
  if (tailAt >= 0) return { start: range.start, end: lineAt(tailAt + tail.length - 1) };
  return range;
}

/** Heading text or a link fragment reduced to letters and digits, so GitHub, GitLab, and hand-written slugs all compare equal. */
export function headingKey(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * The heading a `#fragment` link points at, as an index into `headings`, or -1.
 * A `-N` suffix picks the N-th repeat of a heading, the way GitHub numbers
 * duplicate slugs.
 */
export function findHeading(fragment: string, headings: readonly string[]): number {
  let decoded = fragment.replace(/^#/, "");
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // A stray "%" stays as typed.
  }
  const keys = headings.map(headingKey);
  const exact = keys.indexOf(headingKey(decoded));
  if (exact >= 0 && headingKey(decoded)) return exact;
  const repeat = /^(.*)-(\d+)$/.exec(decoded);
  if (!repeat) return -1;
  const base = headingKey(repeat[1] ?? "");
  let seen = -1;
  for (let index = 0; index < keys.length; index += 1) {
    if (keys[index] !== base || !base) continue;
    seen += 1;
    if (seen === Number(repeat[2])) return index;
  }
  return -1;
}

/**
 * The folder an opener path is relative to: the absolute path with the
 * opener's relative path taken off its end. Null when they do not line up.
 */
export function documentRoot(absPath: string, relativePath: string): string | null {
  const relative = relativePath.replace(/^\.?\/+/, "").replace(/\/+$/, "");
  if (!relative) return null;
  if (absPath === `/${relative}`) return "/";
  if (!absPath.endsWith(`/${relative}`)) return null;
  return absPath.slice(0, absPath.length - relative.length - 1) || "/";
}
