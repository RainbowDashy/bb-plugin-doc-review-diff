import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { describe, expect, it } from "vitest";
import { DocFiles, joinPath, normalizeAbsolute } from "./files";

const bb = {
  sdk: { system: { config: async () => ({ primaryHostId: "host-linux" }) } },
} as unknown as BbPluginApi;

describe("Windows paths", () => {
  it("get one spelling: forward slashes and an upper-case drive", () => {
    expect(normalizeAbsolute("c:\\Users\\me\\Reports\\..\\audit.html")).toBe("C:/Users/me/audit.html");
    expect(normalizeAbsolute("D:/Docs/./plan.md")).toBe("D:/Docs/plan.md");
  });

  it("leave POSIX paths, backslashes in names included, as they were", () => {
    expect(normalizeAbsolute("/home/me/a/../notes.md")).toBe("/home/me/notes.md");
    expect(joinPath("/home/me/repo", "odd\\name.md")).toBe("/home/me/repo/odd\\name.md");
  });

  it("join under a Windows checkout without leaving it", () => {
    expect(joinPath("C:\\Users\\me\\repo", "docs\\plan.md")).toBe("C:/Users/me/repo/docs/plan.md");
    expect(() => joinPath("C:\\Users\\me\\repo", "..\\secrets.txt")).toThrow("leaves its workspace");
  });

  it("open from a Windows host on a Linux or macOS server", async () => {
    const files = new DocFiles(bb, "/tmp/unused");
    const resolved = await files.resolve("d:\\Documents\\reports\\..\\audit.html", {
      kind: "host",
      experimental_hostId: "host-windows",
      threadId: null,
      environmentId: null,
      projectId: null,
    });
    expect(resolved).toEqual({ absPath: "D:/Documents/audit.html", hostId: "host-windows" });
  });

  it("still refuses a relative path", async () => {
    const files = new DocFiles(bb, "/tmp/unused");
    await expect(
      files.resolve("Documents\\audit.html", {
        kind: "host",
        experimental_hostId: "host-windows",
        threadId: null,
        environmentId: null,
        projectId: null,
      }),
    ).rejects.toThrow("Expected an absolute path");
  });
});

describe("files on another machine", () => {
  function remote() {
    let reads = 0;
    const content = Buffer.from("<p>report</p>").toString("base64");
    const remoteBb = {
      sdk: {
        system: { config: async () => ({ primaryHostId: "host-linux" }) },
        files: {
          read: async () => {
            reads += 1;
            return { content, contentEncoding: "base64", sizeBytes: 13, sha256: "a".repeat(64) };
          },
        },
      },
    } as unknown as BbPluginApi;
    return { files: new DocFiles(remoteBb, "/tmp/unused"), reads: () => reads };
  }
  const doc = { id: "d_1", hostId: "host-mac", absPath: "/Users/me/report.html", kind: "html" as const };

  it("are read once for the version and the bytes of one open", async () => {
    const { files, reads } = remote();
    expect(await files.version(doc)).toBe(`h${"a".repeat(16)}`);
    expect((await files.readBytes(doc, 1024)).toString()).toBe("<p>report</p>");
    expect(await files.version(doc)).toBe(`h${"a".repeat(16)}`);
    expect(reads()).toBe(1);
  });

  it("are read again a moment later, so a change shows up", async () => {
    const { files, reads } = remote();
    const realNow = Date.now;
    try {
      let now = 1_000_000;
      Date.now = () => now;
      await files.version(doc);
      now += 2500;
      await files.version(doc);
      expect(reads()).toBe(2);
    } finally {
      Date.now = realNow;
    }
  });
});

// Sibling baselines must stay within the reviewed document's folder.
describe("sibling Markdown", () => {
  it("lists and reads local Markdown siblings in natural order", async () => {
    const { mkdtemp, writeFile, mkdir, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const root = await mkdtemp(path.join(tmpdir(), "doc-siblings-"));
    try {
      for (const name of ["current.md", "10.md", "2.MARKDOWN", "ignore.txt"]) await writeFile(path.join(root, name), "你好");
      await mkdir(path.join(root, "directory.md"));
      const doc = { id: "d", hostId: null, absPath: path.join(root, "current.md"), kind: "md" as const };
      const files = new DocFiles(bb, root);
      expect((await files.listSiblingMarkdown(doc)).map((x) => x.name)).toEqual(["2.MARKDOWN", "10.md"]);
      expect(await files.readSiblingMarkdown(doc, "10.md")).toMatchObject({ content: "你好", name: "10.md", mtimeMs: expect.any(Number) });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(["", ".", "..", "../secret.md", "sub/a.md", "a.txt", "a\0.md", "sub\\a.md", "a".repeat(256) + ".md"])("rejects unsafe name %j before reading", async (name) => {
    const files = new DocFiles(bb, "/unused");
    await expect(files.readSiblingMarkdown({ id: "d", hostId: "remote", absPath: "/docs/current.md", kind: "md" }, name))
      .rejects.toThrow("plain Markdown filename");
  });

  it("lists and reads Markdown on a Windows remote host", async () => {
    const requests: unknown[] = [];
    const remoteBb = { sdk: {
      hosts: { directory: async (args: unknown) => {
        requests.push(args);
        return { entries: [
          { name: "CURRENT.MD", kind: "file" }, { name: "10.md", kind: "file" },
          { name: "2.markdown", kind: "file" }, { name: "folder.md", kind: "directory" },
        ] };
      } },
      files: { read: async (args: unknown) => {
        requests.push(args);
        return { content: Buffer.from("remote baseline").toString("base64"), contentEncoding: "base64", sizeBytes: 15, sha256: "x" };
      } },
    } } as unknown as BbPluginApi;
    const doc = { id: "d", hostId: "win", absPath: "C:\\docs\\current.md", kind: "md" as const };
    const files = new DocFiles(remoteBb, "/unused");
    expect(await files.listSiblingMarkdown(doc)).toEqual([{ name: "2.markdown", mtimeMs: null }, { name: "10.md", mtimeMs: null }]);
    expect(await files.readSiblingMarkdown(doc, "10.md")).toEqual({ content: "remote baseline", name: "10.md", mtimeMs: null });
    expect(requests).toEqual([{ hostId: "win", path: "C:/docs" }, { hostId: "win", path: "C:/docs/10.md" }]);
  });

  it("skips and rejects local symlinks pointing outside the document folder", async () => {
    const { mkdtemp, writeFile, mkdir, symlink, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const base = await mkdtemp(path.join(tmpdir(), "doc-symlink-"));
    try {
      const folder = path.join(base, "docs");
      const sub = path.join(folder, "nested");
      await mkdir(sub, { recursive: true });
      await writeFile(path.join(base, "secret.md"), "top secret");
      await writeFile(path.join(sub, "child.md"), "nested content");
      await writeFile(path.join(folder, "current.md"), "current");
      await writeFile(path.join(folder, "real.md"), "same folder");
      await symlink(path.join(base, "secret.md"), path.join(folder, "escape.md"));
      await symlink(path.join(sub, "child.md"), path.join(folder, "into-sub.md"));
      await symlink(path.join(folder, "real.md"), path.join(folder, "alias.md"));

      const doc = { id: "d", hostId: null, absPath: path.join(folder, "current.md"), kind: "md" as const };
      const files = new DocFiles(bb, base);
      expect((await files.listSiblingMarkdown(doc)).map((x) => x.name)).toEqual(["alias.md", "real.md"]);
      await expect(files.readSiblingMarkdown(doc, "escape.md")).rejects.toThrow("leaves its document folder");
      await expect(files.readSiblingMarkdown(doc, "into-sub.md")).rejects.toThrow("leaves its document folder");
      expect(await files.readSiblingMarkdown(doc, "alias.md")).toMatchObject({ content: "same folder", name: "alias.md" });
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("checks actual remote bytes even when reported size is wrong", async () => {
    const remoteBb = { sdk: { files: { read: async () => ({ content: "x".repeat(4 * 1024 * 1024 + 1), contentEncoding: "utf8", sizeBytes: 1 }) } } } as unknown as BbPluginApi;
    await expect(new DocFiles(remoteBb, "/unused").readSiblingMarkdown({ id: "d", hostId: "remote", absPath: "/docs/a.md", kind: "md" }, "b.md"))
      .rejects.toThrow("too large");
  });
});
