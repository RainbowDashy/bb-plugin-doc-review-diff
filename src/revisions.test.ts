import Database from "better-sqlite3";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { MIGRATIONS, ReviewStore, REVISION_MAX_BYTES, type Db } from "./store";

function setup() {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  for (const sql of MIGRATIONS) db.exec(sql);
  const store = new ReviewStore(db as unknown as Db);
  const doc = store.upsertDoc(null, "/tmp/test.md", "md");
  const record = (content: string, reason: "auto" | "open" | "send" | "manual" = "auto", now = 1, note?: string) =>
    store.recordRevision({ docId: doc.id, content, reason, now, note });
  return { db, store, doc, record };
}

describe("revision snapshots", () => {
  it("migrates an existing database without altering documents or comments", () => {
    const db = new Database(":memory:");
    for (const sql of MIGRATIONS.slice(0, -2)) db.exec(sql);
    const store = new ReviewStore(db as unknown as Db);
    const doc = store.upsertDoc(null, "/existing.md", "md");
    store.createComment({ docId: doc.id, anchor: { kind: "doc" }, body: "Keep me", docVersion: null });
    for (const sql of MIGRATIONS.slice(-2)) db.exec(sql);
    expect(store.listComments(doc.id)[0]?.body).toBe("Keep me");
    expect(store.listRevisions(doc.id)).toEqual([]);
  });
  it("promotes the first auto to open, gzips UTF-8, hashes and deduplicates", () => {
    const { db, store, doc, record } = setup();
    const content = "你好\nMarkdown\n";
    const first = record(content).revision!;
    expect(first).toMatchObject({ reason: "open", sizeBytes: Buffer.byteLength(content), linesAdded: 0, linesRemoved: 0 });
    expect(first.id).toMatch(/^rev_[a-z0-9]{12}$/);
    expect(first.contentHash).toMatch(/^[0-9a-f]{64}$/);
    const row = db.prepare("SELECT content_gz FROM doc_revisions").get() as { content_gz: Buffer };
    expect(gunzipSync(row.content_gz).toString()).toBe(content);
    expect(store.getRevisionContent(doc.id, first.id)).toEqual({ meta: first, content });
    expect(record(content)).toEqual({ revision: first, changed: false });
    expect(record(content, "open").changed).toBe(false);
    expect(store.listRevisions(doc.id)[0]).not.toHaveProperty("content_gz");
  });
  it("upgrades identical content to manual and send, preserving send priority", () => {
    const { store, doc, record } = setup();
    record("a");
    expect(record("a", "manual", 2, "Checkpoint")).toMatchObject({ changed: true, revision: { reason: "manual", note: "Checkpoint" } });
    expect(record("a", "manual", 3, "Checkpoint").changed).toBe(false);
    expect(record("a", "send", 4, "1 comment")).toMatchObject({ changed: true, revision: { reason: "send" } });
    expect(record("a", "manual", 5, "Updated")).toMatchObject({ changed: true, revision: { reason: "send", note: "Updated" } });
    expect(record("a", "send", 6, "").revision?.note).toBe("");
    expect(record("a", "send").changed).toBe(false);
    expect(store.listRevisions(doc.id)).toHaveLength(1);
  });
  it("coalesces at 15 seconds, computes deltas from the previous revision, and removes reverted edits", () => {
    const { store, doc, record } = setup();
    const original = record("a\nb\n").revision!;
    const edit = record("a\nc\n", "auto", 2).revision!;
    const coalesced = record("a\nd\ne\n", "auto", 15_002).revision!;
    expect(coalesced).toMatchObject({ id: edit.id, createdAt: 15_002, linesAdded: 2, linesRemoved: 1 });
    expect(store.listRevisions(doc.id)).toHaveLength(2);
    expect(record("a\nb\n", "auto", 15_003)).toEqual({ revision: original, changed: true });
    expect(store.listRevisions(doc.id)).toEqual([original]);
  });
  it("keeps auto edits outside the window, on clock rollback, and protected checkpoints separate", () => {
    const { store, doc, record } = setup();
    record("a", "auto", 10_000);
    record("b", "auto", 20_000);
    // Clock rollback (now < latest.createdAt) must not coalesce into the newer revision.
    record("b2", "auto", 19_000);
    record("c", "auto", 36_000);
    record("c", "manual", 36_001);
    record("d", "auto", 36_002);
    expect(store.listRevisions(doc.id)).toHaveLength(5);
    expect(store.listRevisions(doc.id).map((x) => x.reason)).toEqual(["auto", "manual", "auto", "auto", "open"]);
  });
  it("prunes to 50 in stable insertion order even when timestamps tie", () => {
    const { store, doc, record } = setup();
    const ids = Array.from({ length: 55 }, (_, i) => record(String(i), "manual", 1).revision!.id);
    const revisions = store.listRevisions(doc.id);
    expect(revisions).toHaveLength(50);
    expect(revisions.map((x) => x.id)).toEqual(ids.slice(5).reverse());
    expect(store.getRevisionContent(doc.id, ids[0]!)).toBeNull();
  });
  it("skips oversized UTF-8 content cleanly and enforces document isolation", () => {
    const { store, doc, record } = setup();
    expect(record("你".repeat(Math.ceil(REVISION_MAX_BYTES / 3)))).toEqual({ revision: null, changed: false });
    expect(record("x".repeat(REVISION_MAX_BYTES)).changed).toBe(true);
    const revision = record("ok").revision!;
    const other = store.upsertDoc(null, "/tmp/other.md", "md");
    expect(store.getRevisionContent(other.id, revision.id)).toBeNull();
    expect(store.getRevisionContent(doc.id, "missing")).toBeNull();
  });
});

describe("revision RPCs", () => {
  async function rpcSetup() {
    const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const { default: plugin } = await import("../server");
    const root = await mkdtemp(path.join(tmpdir(), "doc-revisions-rpc-"));
    const db = new Database(path.join(root, "review.db"));
    const store = new ReviewStore(db as unknown as Db);
    const dispose: (() => void)[] = [];
    const events: { channel: string; data: unknown }[] = [];
    const warnings: string[] = [];
    const sent: string[] = [];
    type Contract = typeof import("./contract").rpcContract;
    type Handlers = { [K in keyof Contract]: (input: import("zod").z.infer<Contract[K]["input"]>) => Promise<import("zod").z.infer<Contract[K]["output"]>> };
    let handlers!: Handlers;
    const bb = {
      pluginId: "doc-review-diff",
      storage: {
        database: () => db,
        migrate: (_db: unknown, migrations: string[]) => { for (const sql of migrations) db.exec(sql); },
        kv: { get: async () => null, set: async () => {} },
      },
      onDispose: (fn: () => void) => dispose.push(fn),
      settings: { define: () => ({ get: async () => ({ rememberRecents: false, chromePath: "", libreOfficePath: "" }) }) },
      log: { warn: (message: string) => warnings.push(message) },
      http: { route: () => {} },
      cli: { register: () => {} },
      rpc: { register: (_contract: unknown, registered: Handlers) => { handlers = registered; } },
      realtime: { publish: (channel: string, data: unknown) => events.push({ channel, data }) },
      sdk: {
        system: { config: async () => ({ primaryHostId: "local" }) },
        files: { createPreview: async () => ({ baseUrl: "https://preview.example/" }) },
        threads: {
          get: async () => ({ projectId: "project" }),
          send: async () => { sent.push(store.listRevisions(doc.id)[0]?.reason ?? "none"); },
        },
      },
    } as unknown as import("@get-bb/plugin-sdk").BbPluginApi;
    await plugin(bb);
    const doc = store.upsertDoc(null, path.join(root, "current.md"), "md");
    await writeFile(doc.absPath, "First version\n");
    return { store, doc, handlers, events, warnings, sent, root, writeFile,
      cleanup: async () => { dispose.forEach((fn) => fn()); db.close(); await rm(root, { recursive: true, force: true }); } };
  }

  it("records reads and checkpoints, compares isolated revisions and siblings, and emits only revision events", async () => {
    const ctx = await rpcSetup();
    try {
      const { handlers, doc, events, root, writeFile } = ctx;
      const read = await handlers["doc.markdown"]({ docId: doc.id });
      expect(read.contentHash).toMatch(/^[0-9a-f]{64}$/);
      await handlers["doc.markdown"]({ docId: doc.id });
      expect(events).toEqual([{ channel: "revisions-changed", data: { docIds: [doc.id] } }]);
      const snapshot = await handlers["doc.snapshot"]({ docId: doc.id, note: "Checkpoint" });
      expect(snapshot.revision).toMatchObject({ reason: "manual", contentHash: read.contentHash });
      await writeFile(`${root}/baseline.md`, "Sibling version\n");
      expect(await handlers["doc.revisions"]({ docId: doc.id })).toMatchObject({ revisions: [snapshot.revision], siblings: [{ name: "baseline.md" }] });
      expect(await handlers["doc.compareContent"]({ docId: doc.id, target: { kind: "revision", revisionId: snapshot.revision!.id } }))
        .toMatchObject({ content: read.content, createdAt: snapshot.revision!.createdAt });
      expect(await handlers["doc.compareContent"]({ docId: doc.id, target: { kind: "sibling", name: "baseline.md" } }))
        .toMatchObject({ content: "Sibling version\n", label: "baseline.md" });
      const other = ctx.store.upsertDoc(null, `${root}/other.md`, "md");
      await expect(handlers["doc.compareContent"]({ docId: other.id, target: { kind: "revision", revisionId: snapshot.revision!.id } }))
        .rejects.toThrow("no longer available");
    } finally { await ctx.cleanup(); }
  });

  it("records send snapshots before dispatch and still sends if snapshot reading fails", async () => {
    const ctx = await rpcSetup();
    try {
      const { handlers, doc, store } = ctx;
      store.createComment({ docId: doc.id, anchor: { kind: "doc" }, body: "First comment", docVersion: null });
      const args = { docId: doc.id, target: { kind: "thread" as const, threadId: "thread" } };
      expect(await handlers["comments.send"](args)).toEqual({ threadId: "thread", sent: 1 });
      expect(ctx.sent).toEqual(["send"]);
      expect(store.listRevisions(doc.id)[0]).toMatchObject({ reason: "send", note: "1 comment" });
      store.createComment({ docId: doc.id, anchor: { kind: "doc" }, body: "Another comment", docVersion: null });
      const { unlink } = await import("node:fs/promises");
      await unlink(doc.absPath);
      expect(await handlers["comments.send"](args)).toEqual({ threadId: "thread", sent: 1 });
      expect(ctx.warnings.some((warning) => warning.includes("snapshot before send"))).toBe(true);
    } finally { await ctx.cleanup(); }
  });
});
