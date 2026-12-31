// Formatting and baseline selection helpers for Markdown revision snapshots.
import type { DocRevisionMeta } from "../src/types";

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function sameCalendarDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function sameMinuteOnDay(a: Date, b: Date): boolean {
  return (
    sameCalendarDay(a, b) &&
    a.getHours() === b.getHours() &&
    a.getMinutes() === b.getMinutes()
  );
}

/**
 * Formats a revision timestamp for compact picker display:
 * - Same calendar day as `nowMs`: `HH:mm` (24-hour). If two or more timestamps
 *   in `allTimestamps` share the same calendar day and `HH:mm`, formats
 *   colliding entries as `HH:mm:ss`.
 * - Same year, different day: `MM-DD HH:mm`.
 * - Different year: `YYYY-MM-DD HH:mm`.
 */
export function formatRevisionTime(
  timestampMs: number,
  allTimestamps: readonly number[],
  nowMs: number = Date.now(),
): string {
  const date = new Date(timestampMs);
  const now = new Date(nowMs);
  const hhmm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;

  if (sameCalendarDay(date, now)) {
    let matches = 0;
    let hasOtherInMinute = false;
    for (const candidate of allTimestamps) {
      if (sameMinuteOnDay(new Date(candidate), date)) {
        matches += 1;
        if (candidate !== timestampMs) hasOtherInMinute = true;
        if (matches >= 2) break;
      }
    }
    if (matches >= 2 || hasOtherInMinute) {
      return `${hhmm}:${pad2(date.getSeconds())}`;
    }
    return hhmm;
  }

  const mmdd = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  if (date.getFullYear() === now.getFullYear()) {
    return `${mmdd} ${hhmm}`;
  }
  return `${date.getFullYear()}-${mmdd} ${hhmm}`;
}

/** Concise relative timestamp for hover tooltips. */
export function formatRelativeTime(
  timestampMs: number,
  nowMs: number = Date.now(),
  lang: "en" | "ru" = "en",
): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 60) return lang === "ru" ? "только что" : "just now";

  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return lang === "ru" ? `${diffMin} мин назад` : `${diffMin}m ago`;

  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return lang === "ru" ? `${diffHr} ч назад` : `${diffHr}h ago`;

  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return lang === "ru" ? `${diffDay} дн назад` : `${diffDay}d ago`;

  const diffMo = Math.floor(diffDay / 30);
  if (diffMo < 12) return lang === "ru" ? `${diffMo} мес назад` : `${diffMo}mo ago`;

  const diffYr = Math.floor(diffDay / 365);
  return lang === "ru" ? `${diffYr} г назад` : `${diffYr}y ago`;
}

/**
 * Picks the default baseline snapshot to compare against the live file:
 * 1. Newest revision with `reason === "send"` and `contentHash !== currentHash`.
 * 2. Otherwise newest revision with `contentHash !== currentHash`.
 * 3. Otherwise `null`.
 */
export function pickDefaultBaseline(
  revisions: readonly DocRevisionMeta[],
  currentHash: string | null,
): DocRevisionMeta | null {
  let bestSend: DocRevisionMeta | null = null;
  let bestAny: DocRevisionMeta | null = null;

  for (const rev of revisions) {
    if (currentHash !== null && rev.contentHash === currentHash) continue;
    if (rev.reason === "send") {
      if (!bestSend || rev.createdAt > bestSend.createdAt) bestSend = rev;
    }
    if (!bestAny || rev.createdAt > bestAny.createdAt) bestAny = rev;
  }

  return bestSend ?? bestAny;
}
