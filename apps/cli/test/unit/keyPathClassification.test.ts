import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { classifyKeyPath } from "../../src/keyPathClassification";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-key-path-class-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

function errnoOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

test("an absent path is unreadable with ENOENT", () => {
  const result = classifyKeyPath(path.join(dir, "absent"));
  expect(result.kind).toBe("unreadable");
  if (result.kind === "unreadable")
    expect(errnoOf(result.error)).toBe("ENOENT");
});

test.skipIf(process.platform === "win32")(
  "an over-long name is unreadable with ENAMETOOLONG",
  () => {
    const result = classifyKeyPath(path.join(dir, "x".repeat(300)));
    expect(result.kind).toBe("unreadable");
    if (result.kind === "unreadable")
      expect(errnoOf(result.error)).toBe("ENAMETOOLONG");
  },
);

test("a regular file is a regular file, its own target", () => {
  const file = path.join(dir, "key");
  fs.writeFileSync(file, "x");
  expect(classifyKeyPath(file)).toEqual({ kind: "regular-file", target: file });
});

test.skipIf(process.platform === "win32")(
  "a link to a regular file is a regular file with the resolved target",
  () => {
    const file = path.join(dir, "key");
    const link = path.join(dir, "link");
    fs.writeFileSync(file, "x");
    fs.symlinkSync(file, link);
    expect(classifyKeyPath(link)).toEqual({
      kind: "regular-file",
      target: fs.realpathSync(file),
    });
  },
);

test.skipIf(process.platform === "win32")(
  "a link through another link resolves every link",
  () => {
    const file = path.join(dir, "key");
    const first = path.join(dir, "first");
    const second = path.join(dir, "second");
    fs.writeFileSync(file, "x");
    fs.symlinkSync(file, first);
    fs.symlinkSync(first, second);
    expect(classifyKeyPath(second)).toEqual({
      kind: "regular-file",
      target: fs.realpathSync(file),
    });
  },
);

test("a folder is a not-regular directory", () => {
  const folder = path.join(dir, "folder");
  fs.mkdirSync(folder);
  expect(classifyKeyPath(folder)).toEqual({
    kind: "not-regular-file",
    target: folder,
    entry: "directory",
  });
});

test.skipIf(process.platform === "win32")(
  "a link to a folder is a not-regular directory at the resolved target",
  () => {
    const folder = path.join(dir, "folder");
    const link = path.join(dir, "link");
    fs.mkdirSync(folder);
    fs.symlinkSync(folder, link);
    expect(classifyKeyPath(link)).toEqual({
      kind: "not-regular-file",
      target: fs.realpathSync(folder),
      entry: "directory",
    });
  },
);

test.skipIf(process.platform === "win32")(
  "a socket is a not-regular non-regular filesystem entry",
  async () => {
    const socketPath = path.join(dir, "s.sock");
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    try {
      expect(classifyKeyPath(socketPath)).toEqual({
        kind: "not-regular-file",
        target: socketPath,
        entry: "non-regular filesystem entry",
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

test.skipIf(process.platform === "win32")(
  "a link naming no file is a dangling link",
  () => {
    const link = path.join(dir, "link");
    fs.symlinkSync(path.join(dir, "missing"), link);
    const result = classifyKeyPath(link);
    expect(result.kind).toBe("dangling-link");
    if (result.kind === "dangling-link")
      expect(errnoOf(result.error)).toBe("ENOENT");
  },
);

test.skipIf(process.platform === "win32")(
  "links that loop back on themselves are a looping link",
  () => {
    const a = path.join(dir, "a");
    const b = path.join(dir, "b");
    fs.symlinkSync(b, a);
    fs.symlinkSync(a, b);
    const result = classifyKeyPath(a);
    expect(result.kind).toBe("looping-link");
    if (result.kind === "looping-link")
      expect(errnoOf(result.error)).toBe("ELOOP");
  },
);

test.skipIf(process.platform === "win32")(
  "a link that cannot be resolved for another reason is unfollowable",
  () => {
    const link = path.join(dir, "link");
    fs.symlinkSync(path.join(dir, "missing"), link);
    vi.spyOn(fs.realpathSync, "native").mockImplementation(() => {
      throw Object.assign(new Error("EACCES: permission denied"), {
        code: "EACCES",
      });
    });
    const result = classifyKeyPath(link);
    expect(result.kind).toBe("unfollowable-link");
    if (result.kind === "unfollowable-link")
      expect(errnoOf(result.error)).toBe("EACCES");
  },
);

test.skipIf(process.platform === "win32")(
  "a link whose target cannot be looked up after resolving is reported with the target",
  () => {
    const file = path.join(dir, "key");
    const link = path.join(dir, "link");
    fs.writeFileSync(file, "x");
    fs.symlinkSync(file, link);
    const real = fs.lstatSync;
    vi.spyOn(fs, "lstatSync").mockImplementation(((p: fs.PathLike) => {
      if (p === fs.realpathSync.native(file))
        throw Object.assign(new Error("ENOENT: gone"), { code: "ENOENT" });
      return real(p);
    }) as typeof fs.lstatSync);
    const result = classifyKeyPath(link);
    expect(result.kind).toBe("link-target-unreadable");
    if (result.kind === "link-target-unreadable") {
      expect(result.target).toBe(fs.realpathSync(file));
      expect(errnoOf(result.error)).toBe("ENOENT");
    }
  },
);
