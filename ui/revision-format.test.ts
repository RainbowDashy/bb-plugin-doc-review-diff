import { describe, expect, it } from "vitest";
import type { DocRevisionMeta } from "../src/types";
import {
  formatRelativeTime,
  formatRevisionTime,
  pickDefaultBaseline,
} from "./revision-format";

function localTs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second = 0,
): number {
  return new Date(year, month - 1, day, hour, minute, second).getTime();
}

function makeRev(overrides: Partial<DocRevisionMeta> & { id: string }): DocRevisionMeta {
  return {
    docId: "doc_1",
    contentHash: `hash_${overrides.id}`,
    sizeBytes: 120,
    reason: "auto",
    note: null,
    linesAdded: 0,
    linesRemoved: 0,
    createdAt: 1000,
    ...overrides,
  };
}

describe("formatRevisionTime", () => {
  const now = localTs(2026, 6, 15, 22, 45, 0);

  it("formats same-day unique timestamps as HH:mm", () => {
    const t1 = localTs(2026, 6, 15, 9, 5, 12);
    const t2 = localTs(2026, 6, 15, 22, 30, 45);
    expect(formatRevisionTime(t1, [t1, t2], now)).toBe("09:05");
    expect(formatRevisionTime(t2, [t1, t2], now)).toBe("22:30");
  });

  it("adds seconds when two same-day timestamps share HH:mm", () => {
    const t1 = localTs(2026, 6, 15, 22, 30, 5);
    const t2 = localTs(2026, 6, 15, 22, 30, 42);
    const t3 = localTs(2026, 6, 15, 21, 10, 9);
    const all = [t2, t1, t3];
    expect(formatRevisionTime(t1, all, now)).toBe("22:30:05");
    expect(formatRevisionTime(t2, all, now)).toBe("22:30:42");
    expect(formatRevisionTime(t3, all, now)).toBe("21:10");
  });

  it("formats same-year different-day timestamps as MM-DD HH:mm", () => {
    const earlier = localTs(2026, 4, 2, 8, 7, 30);
    expect(formatRevisionTime(earlier, [earlier], now)).toBe("04-02 08:07");
  });

  it("formats different-year timestamps as YYYY-MM-DD HH:mm", () => {
    const prevYear = localTs(2025, 12, 31, 23, 59, 59);
    expect(formatRevisionTime(prevYear, [prevYear], now)).toBe("2025-12-31 23:59");
  });
});

describe("formatRelativeTime", () => {
  const now = 1_700_000_000_000;

  it("formats seconds, minutes, hours, days, months, and years", () => {
    expect(formatRelativeTime(now, now)).toBe("just now");
    expect(formatRelativeTime(now - 45_000, now)).toBe("just now");
    expect(formatRelativeTime(now - 3 * 60_000, now)).toBe("3m ago");
    expect(formatRelativeTime(now - 2 * 3600_000, now)).toBe("2h ago");
    expect(formatRelativeTime(now - 5 * 86400_000, now)).toBe("5d ago");
    expect(formatRelativeTime(now - 70 * 86400_000, now)).toBe("2mo ago");
    expect(formatRelativeTime(now - 400 * 86400_000, now)).toBe("1y ago");
  });

  it("clamps future timestamps to just now and supports Russian", () => {
    expect(formatRelativeTime(now + 10_000, now)).toBe("just now");
    expect(formatRelativeTime(now - 10_000, now, "ru")).toBe("только что");
    expect(formatRelativeTime(now - 3 * 60_000, now, "ru")).toBe("3 мин назад");
  });
});

describe("pickDefaultBaseline", () => {
  it("prefers newest send revision whose hash differs from currentHash", () => {
    const revisions = [
      makeRev({ id: "r4", reason: "auto", contentHash: "cur", createdAt: 400 }),
      makeRev({ id: "r3", reason: "auto", contentHash: "h3", createdAt: 300 }),
      makeRev({ id: "r2", reason: "send", contentHash: "h2", createdAt: 200 }),
      makeRev({ id: "r1", reason: "send", contentHash: "h1", createdAt: 100 }),
    ];
    expect(pickDefaultBaseline(revisions, "cur")?.id).toBe("r2");
  });

  it("skips a send revision matching currentHash and falls back to older send or newest differing revision", () => {
    const revisions = [
      makeRev({ id: "r3", reason: "send", contentHash: "cur", createdAt: 300 }),
      makeRev({ id: "r2", reason: "auto", contentHash: "h2", createdAt: 200 }),
      makeRev({ id: "r1", reason: "open", contentHash: "h1", createdAt: 100 }),
    ];
    expect(pickDefaultBaseline(revisions, "cur")?.id).toBe("r2");
  });

  it("returns null when all revisions match currentHash or list is empty", () => {
    expect(pickDefaultBaseline([], "cur")).toBeNull();
    expect(
      pickDefaultBaseline([makeRev({ id: "r1", reason: "open", contentHash: "cur", createdAt: 100 })], "cur"),
    ).toBeNull();
  });

  it("handles unsorted revision arrays and preserves first item on timestamp tie", () => {
    const revisions = [
      makeRev({ id: "r2", reason: "auto", contentHash: "h2", createdAt: 200 }),
      makeRev({ id: "r1", reason: "auto", contentHash: "h1", createdAt: 200 }),
      makeRev({ id: "r3", reason: "auto", contentHash: "h3", createdAt: 300 }),
    ];
    expect(pickDefaultBaseline(revisions, "cur")?.id).toBe("r3");
  });
});
