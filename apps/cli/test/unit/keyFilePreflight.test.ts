import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { UsageError } from "@alcove/errors/errors";
import { type getLogger } from "@alcove/untrusted-text/logger";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { operatorSuppliedSpans } from "@alcove/untrusted-text/operatorSuppliedText";
import { writeFileOwnerOnly } from "@alcove/party-files/fileUtils";

import { preflightKeyFilePath } from "../../src/keyFilePreflight";
import { saveKeyFile } from "../../src/keyFile";
import { exitCodeForError } from "../../src/util/exit";

// The macOS access-list strip's command, answered here so that the host's own
// `chmod` decides nothing: `strip.failure` is thrown where it is set, or what
// it returns for the command's arguments where it is a function.
const strip = vi.hoisted(() => ({
  operands: [] as string[],
  failure: undefined as unknown,
}));

// Windows' `whoami` and `icacls`, answered the same way.
const windows = vi.hoisted(() => ({
  whoami: undefined as unknown,
  icacls: undefined as unknown,
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    execFileSync: (
      file: string,
      args: readonly string[],
      options?: Parameters<typeof actual.execFileSync>[2],
    ) => {
      if (file.endsWith("whoami.exe")) {
        if (windows.whoami !== undefined) throw windows.whoami;
        return "host\\user\n";
      }
      if (file.endsWith("icacls.exe")) {
        if (typeof windows.icacls === "function") throw windows.icacls(args);
        if (windows.icacls !== undefined) throw windows.icacls;
        return "";
      }
      if (file !== "/bin/chmod")
        return actual.execFileSync(file, args, options);
      strip.operands.push(args[args.length - 1]);
      if (typeof strip.failure === "function") throw strip.failure(args);
      if (strip.failure !== undefined) throw strip.failure;
      return "";
    },
  };
});

// Minimal logger stub: the helper calls log.info (the parent-created notice)
// and log.warn (the hard-link warning). Cast through unknown because the
// helper's parameter is the full loglevel logger type.
function makeLogger(): {
  log: ReturnType<typeof getLogger>;
  infos: string[];
  warns: string[];
} {
  const infos: string[] = [];
  const warns: string[] = [];
  const log = {
    info: (...args: unknown[]) => {
      infos.push(args.map(String).join(" "));
    },
    warn: (...args: unknown[]) => {
      warns.push(args.map(String).join(" "));
    },
  } as unknown as ReturnType<typeof getLogger>;
  return { log, infos, warns };
}

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-preflight-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  strip.operands.length = 0;
  strip.failure = undefined;
  windows.whoami = undefined;
  windows.icacls = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Run `body` with `process.platform` set to `platform`. */
function onPlatform(platform: NodeJS.Platform, body: () => void): void {
  const real = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...real, value: platform });
  try {
    body();
  } finally {
    Object.defineProperty(process, "platform", real);
  }
}

/** Run `body` with `process.platform` set to macOS. */
function onDarwin(body: () => void): void {
  onPlatform("darwin", body);
}

/** A system error as Node throws it for `syscall`, on `target` where given. */
function systemError(
  code: string,
  syscall: string,
  target?: string,
): NodeJS.ErrnoException {
  const on = target === undefined ? "" : ` '${target}'`;
  return Object.assign(new Error(`${code}: refused, ${syscall}${on}`), {
    code,
    syscall,
    ...(target !== undefined && { path: target }),
  });
}

/** What `body` threw. */
function thrownBy(body: () => unknown): Error {
  try {
    body();
  } catch (err) {
    return err as Error;
  }
  throw new Error("expected the call to throw");
}

// --- missing / whitespace-only path ------------------------------------------

test("rejects a missing (non-string) keyFilePath", () => {
  const { log } = makeLogger();
  expect(() =>
    preflightKeyFilePath(undefined as unknown as string, log),
  ).toThrow("key file path is empty");
});

test("rejects an empty keyFilePath", () => {
  const { log } = makeLogger();
  expect(() => preflightKeyFilePath("", log)).toThrow("key file path is empty");
});

test("rejects a whitespace-only keyFilePath", () => {
  const { log } = makeLogger();
  expect(() => preflightKeyFilePath("   ", log)).toThrow(
    "key file path is empty",
  );
});

// --- exit classification -----------------------------------------------------

test.each([
  ["an empty path", () => ""],
  [
    "a key path that is a directory",
    () => {
      const keyAsDir = path.join(dir, "key-as-directory");
      fs.mkdirSync(keyAsDir);
      return keyAsDir;
    },
  ],
  [
    "a parent that is a file",
    () => {
      const fileParent = path.join(dir, "parent-file");
      fs.writeFileSync(fileParent, "");
      return path.join(fileParent, "key.json");
    },
  ],
])("refuses %s as a usage error (exit 64)", (_case, keyFilePath) => {
  // The remedy is a settings or directory change, so a retry of the same run
  // cannot succeed: a scheduled run reports it as a usage fault, not as a
  // transport failure.
  const { log } = makeLogger();
  expect(() => preflightKeyFilePath(keyFilePath(), log)).toThrow(UsageError);
});

// --- trimming ----------------------------------------------------------------

test("trims leading and trailing whitespace and returns the trimmed path", () => {
  const { log } = makeLogger();
  const realKey = path.join(dir, "key.json");
  const result = preflightKeyFilePath(`  ${realKey}  `, log);
  expect(result).toBe(realKey);
  // The whitespace-padded name must never have produced an on-disk artifact.
  expect(fs.readdirSync(dir)).toEqual([]);
});

// --- existing target is not a regular file -----------------------------------

test("rejects when keyFilePath itself is an existing directory", () => {
  const { log } = makeLogger();
  const keyAsDir = path.join(dir, "key-as-directory");
  fs.mkdirSync(keyAsDir);
  expect(() => preflightKeyFilePath(keyAsDir, log)).toThrow(
    "not a regular file",
  );
});

test.skipIf(process.platform === "win32")(
  "rejects a symlink at the key path resolving to a directory, naming both",
  () => {
    const { log } = makeLogger();
    const realDir = path.join(dir, "some-dir");
    fs.mkdirSync(realDir);
    const linkAtKeyPath = path.join(dir, "key-symlink");
    fs.symlinkSync(realDir, linkAtKeyPath);
    expect(() => preflightKeyFilePath(linkAtKeyPath, log)).toThrow(
      `key file path ${linkAtKeyPath} exists but is not a regular file ` +
        `(directory, through a link to ${fs.realpathSync(realDir)}). ` +
        "Move it aside before running the exchange;",
    );
  },
);

// --- a symlinked or hard-linked key file -------------------------------------

test.skipIf(process.platform === "win32")(
  "accepts a symlink to a key file, returning the link path, with no warning",
  () => {
    const { log, warns } = makeLogger();
    fs.mkdirSync(path.join(dir, "keep"));
    const real = path.join(dir, "keep", "real.key");
    writeFileOwnerOnly(real, "{}");
    const link = path.join(dir, ".alcove.key");
    fs.symlinkSync(real, link);
    expect(preflightKeyFilePath(link, log)).toBe(link);
    expect(warns).toEqual([]);
  },
);

test.skipIf(process.platform === "win32")(
  "rejects a symlink naming nothing with a usage error naming the link, creating nothing",
  () => {
    const { log } = makeLogger();
    const missing = path.join(dir, "gone", "real.key");
    const link = path.join(dir, ".alcove.key");
    fs.symlinkSync(missing, link);
    let thrown: unknown;
    try {
      preflightKeyFilePath(link, log);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(UsageError);
    expect((thrown as Error).message).toBe(
      `key file ${link} is a symbolic link that names no file. Point the ` +
        "link at the key file, or name the key file itself, before running " +
        "the exchange; otherwise the run could not save the key file.",
    );
    expect(fs.existsSync(path.join(dir, "gone"))).toBe(false);
  },
);

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "rejects a symlinked key file whose own directory is not writable, though the link's is",
  () => {
    const { log } = makeLogger();
    const lockedDir = path.join(dir, "locked");
    fs.mkdirSync(lockedDir);
    const real = path.join(lockedDir, "real.key");
    writeFileOwnerOnly(real, "{}");
    fs.chmodSync(lockedDir, 0o500);
    const link = path.join(dir, ".alcove.key");
    fs.symlinkSync(real, link);
    try {
      expect(() => preflightKeyFilePath(link, log)).toThrow(
        `key file parent directory ${fs.realpathSync(lockedDir)} is not writable`,
      );
    } finally {
      fs.chmodSync(lockedDir, 0o700);
    }
  },
);

test.skipIf(process.platform === "win32")(
  "warns, naming the path, that another hard link keeps the previous secret",
  () => {
    const { log, warns } = makeLogger();
    const keyPath = path.join(dir, ".alcove.key");
    writeFileOwnerOnly(keyPath, "{}");
    fs.linkSync(keyPath, path.join(dir, "other-name.key"));
    expect(preflightKeyFilePath(keyPath, log)).toBe(keyPath);
    expect(warns).toEqual([
      `key file ${keyPath} has another name (a hard link). This run writes a ` +
        `new file at ${keyPath}, and the other name keeps the previous ` +
        `shared secret. Use ${keyPath} wherever the file is needed, or ` +
        "remove the other name.",
    ]);
  },
);

test("accepts a plain key file with no warning", () => {
  const { log, warns } = makeLogger();
  const keyPath = path.join(dir, ".alcove.key");
  writeFileOwnerOnly(keyPath, "{}");
  expect(preflightKeyFilePath(keyPath, log)).toBe(keyPath);
  expect(warns).toEqual([]);
});

test.skipIf(process.platform === "win32")(
  "rejects when keyFilePath is an existing non-regular node (socket)",
  async () => {
    // A unix-domain socket is a non-regular, non-directory, non-symlink node,
    // so it exercises the guard's "non-regular filesystem entry" arm (distinct
    // from the directory sub-case). Created with net rather than mkfifo so the
    // test needs no external command.
    const { log } = makeLogger();
    const sockPath = path.join(dir, "key.sock");
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(sockPath, resolve));
    try {
      expect(() => preflightKeyFilePath(sockPath, log)).toThrow(
        "non-regular filesystem entry",
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

// --- parent directory checks -------------------------------------------------

test("rejects when the parent exists but is a regular file", () => {
  const { log } = makeLogger();
  const fileParent = path.join(dir, "not-a-dir");
  fs.writeFileSync(fileParent, "");
  expect(() =>
    preflightKeyFilePath(path.join(fileParent, "key.json"), log),
  ).toThrow("exists but is not a directory");
});

test.skipIf(process.platform === "win32")(
  "renders a parent folder's name as typed, with a control character escaped",
  () => {
    const { log } = makeLogger();
    const fileParent = path.join(dir, "C:\\not-a-dir\u001b[31m");
    fs.writeFileSync(fileParent, "");
    let thrown: unknown;
    try {
      preflightKeyFilePath(path.join(fileParent, "key.json"), log);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(UsageError);
    const error = thrown as Error;
    expect(
      (operatorSuppliedSpans(error, error.message) ?? [])
        .filter((span) => span.operatorSupplied)
        .map((span) => span.text),
    ).toEqual([fileParent]);
    const rendered = sanitizeErrorForDisplay(error);
    expect(rendered).toContain(
      `key file parent ${path.join(dir, "C:\\not-a-dir")}<1b>[31m exists but is not a directory.`,
    );
    expect(rendered).not.toContain("\u001b");
    expect(rendered).not.toContain("C:\\\\not-a-dir");
  },
);

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "names a parent folder with a non-ASCII name once, as typed, with the error code",
  () => {
    const { log } = makeLogger();
    const lockedDir = path.join(dir, "dossier-\u00e9");
    fs.mkdirSync(lockedDir);
    fs.chmodSync(lockedDir, 0o500);
    let thrown: unknown;
    try {
      preflightKeyFilePath(path.join(lockedDir, "key.json"), log);
    } catch (err) {
      thrown = err;
    } finally {
      fs.chmodSync(lockedDir, 0o700);
    }
    expect(thrown).toBeInstanceOf(UsageError);
    const error = thrown as Error;
    expect(error.message).toContain("EACCES");
    const rendered = sanitizeErrorForDisplay(error);
    expect(rendered).toContain(
      `key file parent directory ${lockedDir} is not writable (permission denied, EACCES)`,
    );
    expect(rendered.split(lockedDir)).toHaveLength(2);
    expect(rendered).not.toContain("<c3>");
  },
);

test("creates the parent directory when it does not yet exist", () => {
  const { log, infos } = makeLogger();
  const createdParent = path.join(dir, "newly-created", "nested");
  expect(fs.existsSync(createdParent)).toBe(false);
  const keyFilePath = path.join(createdParent, "key.json");
  const result = preflightKeyFilePath(keyFilePath, log);
  expect(result).toBe(keyFilePath);
  expect(fs.existsSync(createdParent)).toBe(true);
  // The mkdir side effect is shown to the user.
  expect(
    infos.some((m) => m.includes("created key file parent directory")),
  ).toBe(true);
});

test.skipIf(process.platform === "win32")(
  "rejects when the parent is a dangling symlink",
  () => {
    const { log } = makeLogger();
    const target = path.join(dir, "missing-target");
    const link = path.join(dir, "dangling-link");
    fs.symlinkSync(target, link);
    expect(() =>
      preflightKeyFilePath(path.join(link, "key.json"), log),
    ).toThrow("dangling");
  },
);

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "rejects when the parent directory is not writable",
  () => {
    // root bypasses mode bits, so the probe would succeed there instead.
    const { log } = makeLogger();
    const readOnlyDir = path.join(dir, "readonly");
    fs.mkdirSync(readOnlyDir);
    fs.chmodSync(readOnlyDir, 0o555);
    try {
      expect(() =>
        preflightKeyFilePath(path.join(readOnlyDir, "key.json"), log),
      ).toThrow("not writable");
    } finally {
      // Restore mode so afterEach can remove the tmp dir.
      fs.chmodSync(readOnlyDir, 0o755);
    }
  },
);

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "falls through to friendly guidance when the key-path lstat fails with EACCES",
  () => {
    // root bypasses mode bits, so lstat would succeed there instead.
    // A parent without search/execute permission makes lstat on the child key
    // path throw EACCES. The guard must NOT rethrow that raw errno; it should
    // fall through to the write probe, which classifies the same locked-down-
    // directory condition with the actionable "not writable" guidance. Locks
    // the (B) fix: the raw `lstat` errno must never preempt that message.
    const { log } = makeLogger();
    const noSearchDir = path.join(dir, "no-search");
    fs.mkdirSync(noSearchDir);
    fs.chmodSync(noSearchDir, 0o600); // read+write, no execute/search
    let caught: unknown;
    try {
      preflightKeyFilePath(path.join(noSearchDir, "key.json"), log);
    } catch (err) {
      caught = err;
    } finally {
      // Restore mode so afterEach can remove the tmp dir.
      fs.chmodSync(noSearchDir, 0o755);
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain("not writable");
    expect((caught as Error).message).toContain("Restore write access");
    // Ownership is named beside permissions: the container account does not
    // own a mounted directory, and chmod alone does not fix that case.
    expect((caught as Error).message).toContain("owner");
    // The raw lstat errno must not be shown.
    expect((caught as Error).message).not.toContain("lstat");
  },
);

test("an I/O error on the key file's directory is a usage error, not a transport failure", () => {
  // A network-mounted key directory can fail a check with EIO. The run's
  // documented answer is exit 64 (check the mount before the settings), so
  // each directory check reports it as a UsageError rather than letting the
  // raw errno fall to the command boundary's 69.
  const { log } = makeLogger();
  const eio = (): never => {
    throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
  };
  const keyFile = path.join(dir, "key.json");

  const statSpy = vi.spyOn(fs, "statSync").mockImplementation(eio);
  try {
    expect(() => preflightKeyFilePath(keyFile, log)).toThrow(UsageError);
  } finally {
    statSpy.mockRestore();
  }

  const openSpy = vi.spyOn(fs, "openSync").mockImplementation(eio);
  try {
    expect(() => preflightKeyFilePath(keyFile, log)).toThrow(UsageError);
  } finally {
    openSpy.mockRestore();
  }
});

test("an I/O error on the key file itself exits 64, as the directory checks do", () => {
  // The first lstat is on the key path. EIO is not one of the codes the
  // directory checks meet again, so pre-flight stops there, and the refusal
  // is the same usage class as theirs rather than a raw errno the command
  // boundary would report as 69.
  const { log } = makeLogger();
  const keyFile = path.join(dir, "key.json");
  const lstatSpy = vi.spyOn(fs, "lstatSync").mockImplementationOnce(() => {
    throw Object.assign(new Error("EIO: i/o error, lstat"), { code: "EIO" });
  });
  let caught: unknown;
  try {
    preflightKeyFilePath(keyFile, log);
  } catch (err) {
    caught = err;
  } finally {
    lstatSpy.mockRestore();
  }
  expect(caught).toBeInstanceOf(UsageError);
  expect(exitCodeForError(caught)).toBe(64);
  expect((caught as Error).message).toContain(keyFile);
  expect((caught as Error).message).toContain("EIO");
});

test.skipIf(process.platform === "win32")(
  "falls through to friendly guidance when the key-path lstat fails with ELOOP",
  () => {
    // A symlink loop in a non-final path component makes lstat on the child
    // key path throw ELOOP, distinct from the EACCES case above. The guard
    // does not rethrow the raw errno; it falls through to statSync(parent),
    // which re-hits the loop and wraps it as the friendly "is not accessible"
    // message while preserving the ELOOP hint. ELOOP is a path-resolution
    // limit, not a permission check, so it fires for root too.
    const { log } = makeLogger();
    const loopA = path.join(dir, "loop-a");
    const loopB = path.join(dir, "loop-b");
    fs.symlinkSync(loopB, loopA); // loop-a -> loop-b
    fs.symlinkSync(loopA, loopB); // loop-b -> loop-a (mutual: resolving either loops)
    let caught: unknown;
    try {
      preflightKeyFilePath(path.join(loopA, "key.json"), log);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain("not accessible");
    // The friendly wrapper preserves the underlying errno hint rather than
    // dropping it (the old code rethrew the raw errno with no such wrapper).
    expect((caught as Error).message).toMatch(/ELOOP|too many symbolic links/);
  },
);

test.skipIf(process.platform === "win32")(
  "rejects a key path whose final component exceeds NAME_MAX up front",
  () => {
    // A >255-byte final component makes lstat throw ENAMETOOLONG. Unlike
    // EACCES/ELOOP, downstream checks do not reproduce it -- the parent is
    // fine, and the write probe and parent read-open both pass -- so the guard
    // must rethrow it and halt pre-flight, not let saveKeyFile's write of the
    // long name fail post-handshake after the secret has rotated.
    const { log } = makeLogger();
    const longLeaf = "k".repeat(300);
    let caught: unknown;
    try {
      preflightKeyFilePath(path.join(dir, longLeaf), log);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toMatch(/ENAMETOOLONG|too long/);
  },
);

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "rejects a parent that is write+execute but not readable",
  () => {
    // root bypasses mode bits, so the read-open would succeed there instead.
    // A 0o300 (write+execute, no read) parent passes the write probe but would
    // fail saveKeyFile's post-rename fsyncParentDir, which opens the parent for
    // READ -- at the terms exchange's store of the next secret. The pre-flight must
    // reject it up front. Locks the (C) fix.
    const { log } = makeLogger();
    const noReadDir = path.join(dir, "write-exec-no-read");
    fs.mkdirSync(noReadDir);
    fs.chmodSync(noReadDir, 0o300);
    try {
      expect(() =>
        preflightKeyFilePath(path.join(noReadDir, "key.json"), log),
      ).toThrow("not readable");
    } finally {
      // Restore mode so afterEach can remove the tmp dir.
      fs.chmodSync(noReadDir, 0o755);
    }
  },
);

test.skipIf(process.platform === "win32")(
  "reports an inaccessible parent when an ancestor of the parent is a file",
  () => {
    // kfp's grandparent is a regular file, so statSync(parent) throws ENOTDIR
    // and hits the "is not accessible" arm -- distinct from the direct
    // parent-is-a-file case, which yields "exists but is not a directory".
    const { log } = makeLogger();
    const fileAncestor = path.join(dir, "file-ancestor");
    fs.writeFileSync(fileAncestor, "");
    expect(() =>
      preflightKeyFilePath(path.join(fileAncestor, "sub", "key.json"), log),
    ).toThrow("is not accessible");
  },
);

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "reports a parent that cannot be created under a read-only ancestor",
  () => {
    // root bypasses mode bits, so the mkdir would succeed there instead.
    // A missing parent under a non-writable ancestor: statSync(parent) is
    // ENOENT, then mkdirSync fails with EACCES for a non-symlink reason, so
    // this exercises the "cannot be created" arm with an empty dangling hint
    // (distinct from the dangling-symlink case, which holds the hint).
    const { log } = makeLogger();
    const readOnlyDir = path.join(dir, "readonly");
    fs.mkdirSync(readOnlyDir);
    fs.chmodSync(readOnlyDir, 0o555);
    try {
      expect(() =>
        preflightKeyFilePath(path.join(readOnlyDir, "newsub", "key.json"), log),
      ).toThrow("cannot be created");
    } finally {
      // Restore mode so afterEach can remove the tmp dir.
      fs.chmodSync(readOnlyDir, 0o755);
    }
  },
);

// --- a .. after a parent the pre-flight creates ------------------------------

// Concatenated, not path.join, which would apply the .. to the text.
test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "tests the file a link names where the .. follows a missing folder",
  () => {
    const { log } = makeLogger();
    const work = path.join(dir, "work");
    const keys = path.join(dir, "keys");
    fs.mkdirSync(work);
    fs.mkdirSync(keys);
    fs.writeFileSync(path.join(keys, "real.key"), "{}");
    fs.symlinkSync(path.join(keys, "real.key"), path.join(work, "k"));
    fs.chmodSync(keys, 0o500);
    try {
      expect(() => preflightKeyFilePath(`${work}/new/../k`, log)).toThrow(
        "is not writable",
      );
    } finally {
      fs.chmodSync(keys, 0o700);
    }
  },
);

test("refuses as a folder a key path naming one through a missing part", () => {
  const { log } = makeLogger();
  expect(() =>
    preflightKeyFilePath(`${dir}${path.sep}new${path.sep}..`, log),
  ).toThrow("exists but is not a regular file (directory");
});

// --- stale write-probe sweep -------------------------------------------------

test("sweeps stale probe files but spares look-alike names", () => {
  // The pre-flight unlinks leftover probe files from prior crashed runs,
  // matching the exact `.alcove-write-probe-<pid>-<8 hex>` grammar. The
  // anchored regex must not delete a user's file that merely shares the
  // prefix -- a broadened pattern would silently remove unrelated files.
  const { log } = makeLogger();
  const stale = ".alcove-write-probe-99999-deadbeef"; // matches: swept
  const lookAlikeBadSuffix = ".alcove-write-probe-12-zzzzzzzz"; // non-hex
  const lookAlikeNoSuffix = ".alcove-write-probe-keep"; // no -<digits>-<hex>
  const unrelated = "important.txt";
  for (const name of [stale, lookAlikeBadSuffix, lookAlikeNoSuffix, unrelated])
    fs.writeFileSync(path.join(dir, name), "");

  preflightKeyFilePath(path.join(dir, "key.json"), log);

  expect(fs.existsSync(path.join(dir, stale))).toBe(false);
  expect(fs.existsSync(path.join(dir, lookAlikeBadSuffix))).toBe(true);
  expect(fs.existsSync(path.join(dir, lookAlikeNoSuffix))).toBe(true);
  expect(fs.existsSync(path.join(dir, unrelated))).toBe(true);
});

test("sweeps the writer's temp name only once it is too old to be in use", () => {
  const { log } = makeLogger();
  const inUse = ".alcove-write-probe-7-deadbeef.tmp.7";
  const stale = ".alcove-write-probe-8-deadbeef.tmp.8";
  const lookAlikes = [
    ".alcove-write-probe-8-deadbeef.tmp.",
    ".alcove-write-probe-8-deadbeef.tmp.8.bak",
    "key.json.tmp.8",
  ];
  const twoMinutesAgo = new Date(Date.now() - 120_000);
  for (const name of [inUse, stale, ...lookAlikes])
    fs.writeFileSync(path.join(dir, name), "");
  for (const name of [stale, ...lookAlikes])
    fs.utimesSync(path.join(dir, name), twoMinutesAgo, twoMinutesAgo);

  preflightKeyFilePath(path.join(dir, "key.json"), log);

  expect(fs.readdirSync(dir).sort()).toEqual([inUse, ...lookAlikes].sort());
});

test("sweeps the folder macOS and Windows put the temp file in once it is too old to be in use", () => {
  const { log } = makeLogger();
  const inUse = ".alcove-write-probe-7-deadbeef.tmp.7";
  const stale = ".alcove-write-probe-8-deadbeef.tmp.8";
  const emptied = ".alcove-write-probe-9-deadbeef.tmp.9";
  const notOurs = ".alcove-write-probe-10-deadbeef.tmp.10";
  const twoMinutesAgo = new Date(Date.now() - 120_000);
  const hold = (folder: string, file: string) =>
    fs.writeFileSync(path.join(dir, folder, file), "");
  for (const name of [inUse, stale, emptied, notOurs])
    fs.mkdirSync(path.join(dir, name));
  hold(inUse, "alcove.tmp");
  hold(stale, "alcove.tmp");
  hold(notOurs, "important.txt");
  for (const name of [stale, emptied, notOurs])
    fs.utimesSync(path.join(dir, name), twoMinutesAgo, twoMinutesAgo);

  preflightKeyFilePath(path.join(dir, "key.json"), log);

  expect(fs.readdirSync(dir).sort()).toEqual([inUse, notOurs].sort());
  expect(fs.readdirSync(path.join(dir, inUse))).toEqual(["alcove.tmp"]);
  expect(fs.readdirSync(path.join(dir, notOurs))).toEqual(["important.txt"]);
});

// --- a volume the save's steps do not work on ---------------------------------

/** Assert `error` is the volume refusal, and that `dir` holds no file. */
function expectVolumeRefusal(error: Error, reason: string): void {
  expect(error).toBeInstanceOf(UsageError);
  expect(exitCodeForError(error)).toBe(64);
  expect(error.message).toContain(
    `key file parent directory ${dir} is on a volume that cannot hold the ` +
      `key file safely: ${reason}. Choose a key file path on another volume ` +
      "before running the exchange; otherwise the run could not save the key " +
      "file.",
  );
  const shown = sanitizeErrorForDisplay(error);
  expect(shown).not.toContain("key exchange");
  expect(shown).not.toContain("invit");
  expect(shown).not.toContain("not writable");
  expect(shown).not.toContain("chmod");
  expect(shown.split(dir)).toHaveLength(2);
  expect(fs.readdirSync(dir)).toEqual([]);
}

describe.skipIf(process.platform === "win32")("the access-list step", () => {
  test.each([true, false])(
    "a failure refuses the volume, as the save fails (exclusive %s)",
    (exclusive) => {
      const { log } = makeLogger();
      const keyFilePath = path.join(dir, "key.json");
      strip.failure = Object.assign(
        new Error(`Command failed: /bin/chmod -h -N ${keyFilePath}`),
        { status: 1, signal: null },
      );
      onDarwin(() => {
        expect(() =>
          saveKeyFile(
            keyFilePath,
            { sharedSecret: "A".repeat(43) },
            { exclusive },
          ),
        ).toThrow("Could not clear extended ACLs");
        expectVolumeRefusal(
          thrownBy(() => preflightKeyFilePath(keyFilePath, log, { exclusive })),
          "access to a file there could not be limited to its owner",
        );
      });
    },
  );

  test.each([true, false])(
    "is taken on the probe's temp folder and the file in it (exclusive %s)",
    (exclusive) => {
      const { log } = makeLogger();
      onDarwin(() =>
        preflightKeyFilePath(path.join(dir, "key.json"), log, { exclusive }),
      );
      const [folder, ...files] = strip.operands;
      expect(path.basename(folder)).toMatch(
        /^\.alcove-write-probe-\d+-[0-9a-f]{8}\.tmp\.\d+$/,
      );
      expect(files).toEqual([path.join(folder, "alcove.tmp")]);
      expect(fs.readdirSync(dir)).toEqual([]);
    },
  );
});

test.each([
  ["ENOTSUP", "operation not supported"],
  ["EPERM", "operation not permitted"],
])(
  "a volume with no hard links (%s) is refused only where the run saves exclusively",
  (code, words) => {
    const { log } = makeLogger();
    const keyFilePath = path.join(dir, "key.json");
    const key = { sharedSecret: "A".repeat(43) };
    vi.spyOn(fs, "linkSync").mockImplementation((from) => {
      throw systemError(code, "link", String(from));
    });

    expect(() => saveKeyFile(keyFilePath, key, { exclusive: true })).toThrow(
      code,
    );
    expectVolumeRefusal(
      thrownBy(() =>
        preflightKeyFilePath(keyFilePath, log, { exclusive: true }),
      ),
      `a hard link could not be made there (${words}, ${code})`,
    );

    expect(preflightKeyFilePath(keyFilePath, log, { exclusive: false })).toBe(
      keyFilePath,
    );
    expect(fs.readdirSync(dir)).toEqual([]);
    saveKeyFile(keyFilePath, key);
    expect(preflightKeyFilePath(keyFilePath, log)).toBe(keyFilePath);
    expect(fs.readdirSync(dir)).toEqual(["key.json"]);
  },
);

test.skipIf(process.platform === "win32").each([
  ["the file's flush", 1, true],
  ["the file's flush", 1, false],
  ["the folder's flush", 2, true],
  ["the folder's flush", 2, false],
])(
  "%s failing refuses the volume and leaves no probe (call %i, exclusive %s)",
  (_step, failingCall, exclusive) => {
    const { log } = makeLogger();
    const realFsync = fs.fsyncSync;
    let calls = 0;
    vi.spyOn(fs, "fsyncSync").mockImplementation((fd) => {
      calls += 1;
      if (calls === failingCall) throw systemError("EINVAL", "fsync");
      realFsync(fd);
    });
    expectVolumeRefusal(
      thrownBy(() =>
        preflightKeyFilePath(path.join(dir, "key.json"), log, { exclusive }),
      ),
      "a file could not be saved there (invalid argument, EINVAL)",
    );
  },
);

// --- a check that could not be made ------------------------------------------

/** What `execFileSync` really throws for this Node run with `args`. */
function commandFailure(
  file: string,
  args: string[],
  timeout?: number,
): NodeJS.ErrnoException {
  return thrownBy(() => execFileSync(file, args, { stdio: "ignore", timeout }));
}

const missingProgram = () => commandFailure(path.join(dir, "no-program"), []);
const timedOut = () =>
  commandFailure(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], 100);
const exitedOne = () =>
  commandFailure(process.execPath, ["-e", "process.exit(1)"]);

/** What a command that a signal ended throws: its text has every argument. */
const endedBySignal = (args: readonly string[]) =>
  commandFailure(process.execPath, [
    "-e",
    "process.kill(process.pid, 'SIGKILL')",
    "--",
    ...args,
  ]);

/** {@link endedBySignal}, checked to name the probe. */
function failureNamingTheProbe(args: readonly string[]): Error {
  const failure = endedBySignal(args);
  expect(failure.message).toContain(".alcove-write-probe-");
  return failure;
}

const STOPPED_PROGRAM =
  "the program that limits a file there to its owner was stopped (SIGKILL)";

/** Assert `error` says the check could not be made, for `reason`, and not that
 * the volume failed. */
function expectUncheckedRefusal(error: Error, reason: string): void {
  expect(error).toBeInstanceOf(UsageError);
  expect(exitCodeForError(error)).toBe(64);
  expect(sanitizeErrorForDisplay(error)).toBe(
    `key file parent directory ${dir} could not be checked: ` +
      `${reason}. Run the command again. If it fails ` +
      "again, correct the cause given here, or choose a key file path in " +
      "another folder; otherwise the run could not save the key file.",
  );
  expect(fs.readdirSync(dir)).toEqual([]);
}

describe.skipIf(process.platform === "win32")(
  "an access-list command that did not run to its end",
  () => {
    test.each([
      ["a missing program", missingProgram, "ENOENT"],
      ["a time limit", timedOut, "ETIMEDOUT"],
    ])("%s is not blamed on the volume (macOS)", (_case, fail, code) => {
      const { log } = makeLogger();
      const failure = fail();
      expect(failure.code).toBe(code);
      strip.failure = failure;
      onDarwin(() =>
        expectUncheckedRefusal(
          thrownBy(() => preflightKeyFilePath(path.join(dir, "key.json"), log)),
          failure.message,
        ),
      );
    });

    test("a signal is named in place of the command, which has the path (macOS)", () => {
      const { log } = makeLogger();
      strip.failure = failureNamingTheProbe;
      onDarwin(() =>
        expectUncheckedRefusal(
          thrownBy(() => preflightKeyFilePath(path.join(dir, "key.json"), log)),
          STOPPED_PROGRAM,
        ),
      );
    });
  },
);

describe.skipIf(process.platform === "win32")("on Windows", () => {
  const preflight = () => {
    const { log } = makeLogger();
    return thrownBy(() =>
      preflightKeyFilePath(path.join(dir, "key.json"), log),
    );
  };

  // The writer keeps the first `whoami` answer, so these run before any
  // case in which it succeeds.
  test.each([
    ["a missing program", missingProgram],
    ["a non-zero exit", exitedOne],
  ])("a whoami failure (%s) is not blamed on the volume", (_case, fail) => {
    const failure = fail();
    windows.whoami = failure;
    onPlatform("win32", () =>
      expectUncheckedRefusal(preflight(), failure.message),
    );
  });

  test.each([
    ["a missing program", missingProgram],
    ["a time limit", timedOut],
  ])("icacls with %s is not blamed on the volume", (_case, fail) => {
    const failure = fail();
    windows.icacls = failure;
    onPlatform("win32", () =>
      expectUncheckedRefusal(preflight(), failure.message),
    );
  });

  test("icacls ended by a signal is named without its command", () => {
    windows.icacls = failureNamingTheProbe;
    onPlatform("win32", () =>
      expectUncheckedRefusal(preflight(), STOPPED_PROGRAM),
    );
  });

  test("a non-zero exit of icacls refuses the volume", () => {
    windows.icacls = exitedOne();
    onPlatform("win32", () =>
      expectVolumeRefusal(
        preflight(),
        "access to a file there could not be limited to its owner",
      ),
    );
  });

  test("a failed save shows the access-list refusal alone", () => {
    const keyFilePath = path.join(dir, "key.json");
    windows.icacls = exitedOne();
    onPlatform("win32", () => {
      const error = thrownBy(() =>
        saveKeyFile(keyFilePath, { sharedSecret: "A".repeat(43) }),
      );
      expect(sanitizeErrorForDisplay(error)).toBe(
        `Could not restrict ACLs on ${keyFilePath}; no content was written ` +
          "and that path is unchanged; restrict manually to owner-read-only " +
          "via icacls or File Properties",
      );
    });
  });
});

test("a refused rename is reported as a folder that is not writable", () => {
  const { log } = makeLogger();
  vi.spyOn(fs, "renameSync").mockImplementation(() => {
    throw systemError("EACCES", "rename");
  });
  expect(() => preflightKeyFilePath(path.join(dir, "key.json"), log)).toThrow(
    `key file parent directory ${dir} is not writable (permission denied, EACCES). Restore write access`,
  );
  expect(fs.readdirSync(dir)).toEqual([]);
});

// --- valid cases -------------------------------------------------------------

test("accepts a non-existent path under an existing writable directory", () => {
  const { log } = makeLogger();
  const keyFilePath = path.join(dir, "key.json");
  const result = preflightKeyFilePath(keyFilePath, log);
  expect(result).toBe(keyFilePath);
  // The write probe must clean up after itself, leaving no litter.
  expect(fs.readdirSync(dir)).toEqual([]);
});

test("accepts an existing regular file at the key path", () => {
  const { log } = makeLogger();
  const keyFilePath = path.join(dir, "existing.key");
  fs.writeFileSync(keyFilePath, "{}");
  const result = preflightKeyFilePath(keyFilePath, log);
  expect(result).toBe(keyFilePath);
  // Only the pre-existing file remains; the probe left nothing behind.
  expect(fs.readdirSync(dir)).toEqual(["existing.key"]);
});

// --- temp-name length and message content -----------------------------------

const REMEDY_AND_CONSEQUENCE =
  /before running the exchange; otherwise the run could not save the key file/;

test.skipIf(process.platform === "win32")(
  "rejects a key name whose temp sibling exceeds NAME_MAX though the name itself fits",
  () => {
    const { log } = makeLogger();
    const leaf = "k".repeat(256 - ".tmp.".length - String(process.pid).length);
    expect(leaf.length).toBeLessThanOrEqual(255);
    const keyFilePath = path.join(dir, leaf);
    expect(() => writeFileOwnerOnly(keyFilePath, "{}")).toThrow(/ENAMETOOLONG/);
    expect(() => preflightKeyFilePath(keyFilePath, log)).toThrow(
      /temporary file written beside it .*Choose a shorter key file name/,
    );
    expect(() => preflightKeyFilePath(keyFilePath, log)).toThrow(
      REMEDY_AND_CONSEQUENCE,
    );
  },
);

// Linux's limit on a whole path, its closing zero byte included, is 4096.
test.skipIf(process.platform !== "linux")(
  "rejects a key path that is too long only for the file in its temp folder",
  () => {
    const { log } = makeLogger();
    const temp = `.tmp.${process.pid}`;
    const leaf = "k".repeat(200);
    let folder = dir;
    for (;;) {
      const left = 4095 - `${folder}/${leaf}${temp}`.length;
      if (left < 2) break;
      folder += `/${"d".repeat(Math.min(left - 1, 200))}`;
    }
    fs.mkdirSync(folder, { recursive: true });
    const keyFilePath = `${folder}/${leaf}`;

    expect(preflightKeyFilePath(keyFilePath, log)).toBe(keyFilePath);
    writeFileOwnerOnly(keyFilePath, "{}");

    onDarwin(() => {
      expect(() => writeFileOwnerOnly(keyFilePath, "{}")).toThrow(
        /ENAMETOOLONG/,
      );
      expect(() => preflightKeyFilePath(keyFilePath, log)).toThrow(
        /temporary file written beside it .*Choose a shorter key file name/,
      );
    });
  },
);

test.skipIf(process.platform === "win32")(
  "rejects an over-long temp sibling under a parent the pre-flight creates",
  () => {
    const { log } = makeLogger();
    const leaf = "k".repeat(256 - ".tmp.".length - String(process.pid).length);
    const keyFilePath = path.join(dir, "missing", "sub", leaf);
    expect(() => preflightKeyFilePath(keyFilePath, log)).toThrow(
      /temporary file written beside it .*Choose a shorter key file name/,
    );
    expect(() => writeFileOwnerOnly(keyFilePath, "{}")).toThrow(/ENAMETOOLONG/);
  },
);

test.skipIf(process.platform === "win32")(
  "rejects an over-long key name under a parent the pre-flight creates",
  () => {
    const { log } = makeLogger();
    const keyFilePath = path.join(dir, "missing", "sub", "k".repeat(300));
    expect(() => preflightKeyFilePath(keyFilePath, log)).toThrow(
      /its file name exceeds the filesystem's name limit/,
    );
  },
);

test.skipIf(process.platform === "win32")(
  "rejects an existing directory as not a regular file before its temp sibling's length",
  () => {
    const { log } = makeLogger();
    const leaf = "d".repeat(256 - ".tmp.".length - String(process.pid).length);
    const keyAsDir = path.join(dir, leaf);
    fs.mkdirSync(keyAsDir);
    expect(() => preflightKeyFilePath(keyAsDir, log)).toThrow(
      "not a regular file",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "every portable rejection states the remedy and the post-exchange failure",
  () => {
    const { log } = makeLogger();
    const keyAsDir = path.join(dir, "key-dir");
    fs.mkdirSync(keyAsDir);
    const fileParent = path.join(dir, "file-parent");
    fs.writeFileSync(fileParent, "");
    for (const keyFilePath of [
      "",
      keyAsDir,
      path.join(fileParent, "key.json"),
      path.join(fileParent, "sub", "key.json"),
      path.join(dir, "k".repeat(300)),
    ])
      expect(() => preflightKeyFilePath(keyFilePath, log)).toThrow(
        REMEDY_AND_CONSEQUENCE,
      );
  },
);

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "every permission rejection states the remedy and the post-exchange failure",
  () => {
    const { log } = makeLogger();
    const readOnlyDir = path.join(dir, "readonly");
    const noReadDir = path.join(dir, "no-read");
    fs.mkdirSync(readOnlyDir);
    fs.mkdirSync(noReadDir);
    fs.chmodSync(readOnlyDir, 0o555);
    fs.chmodSync(noReadDir, 0o300);
    try {
      for (const keyFilePath of [
        path.join(readOnlyDir, "key.json"),
        path.join(readOnlyDir, "sub", "key.json"),
        path.join(noReadDir, "key.json"),
      ])
        expect(() => preflightKeyFilePath(keyFilePath, log)).toThrow(
          REMEDY_AND_CONSEQUENCE,
        );
    } finally {
      fs.chmodSync(readOnlyDir, 0o755);
      fs.chmodSync(noReadDir, 0o755);
    }
  },
);

// --- key file mounted on its own ---------------------------------------------

/** Serve `mountinfo` as /proc/self/mountinfo while `fn` runs. */
function withMountInfo(mountinfo: string, fn: () => void): void {
  const realRead = fs.readFileSync;
  const spy = vi
    .spyOn(fs, "readFileSync")
    .mockImplementation(((file: fs.PathOrFileDescriptor, options?: unknown) =>
      file === "/proc/self/mountinfo"
        ? mountinfo
        : realRead(file, options as BufferEncoding)) as typeof fs.readFileSync);
  try {
    fn();
  } finally {
    spy.mockRestore();
  }
}

test("rejects a key file that is a mount point of its own", () => {
  const { log } = makeLogger();
  const keyFilePath = path.join(dir, "the key");
  fs.writeFileSync(keyFilePath, "{}");
  const entry = path
    .join(fs.realpathSync(dir), "the key")
    .replace(/ /g, "\\040");
  const mountinfo =
    "165 148 0:47 /secrets /run/secrets rw,relatime - virtiofs virtiofs2 rw\n" +
    `166 148 0:47 /secrets/key ${entry} rw,relatime - virtiofs virtiofs2 rw\n`;
  withMountInfo(mountinfo, () => {
    expect(() => preflightKeyFilePath(keyFilePath, log)).toThrow(
      /is a mount point of its own.*Mount the folder .* instead of the key file alone, and name the key file inside it with --key-file, before running/,
    );
    expect(() => preflightKeyFilePath(keyFilePath, log)).toThrow(
      REMEDY_AND_CONSEQUENCE,
    );
  });
});

test.skipIf(process.platform === "win32")(
  "warns of a second hard link only once every refusal has passed",
  () => {
    const keyFilePath = path.join(dir, "the key");
    writeFileOwnerOnly(keyFilePath, "{}");
    fs.linkSync(keyFilePath, path.join(dir, "other-name.key"));
    const entry = path
      .join(fs.realpathSync(dir), "the key")
      .replace(/ /g, "\\040");
    const mountinfo = `166 148 0:47 /secrets/key ${entry} rw,relatime - virtiofs virtiofs2 rw\n`;

    const refused = makeLogger();
    withMountInfo(mountinfo, () =>
      expect(() => preflightKeyFilePath(keyFilePath, refused.log)).toThrow(
        /is a mount point of its own/,
      ),
    );
    expect(refused.warns).toEqual([]);

    const passed = makeLogger();
    expect(preflightKeyFilePath(keyFilePath, passed.log)).toBe(keyFilePath);
    expect(passed.warns).toHaveLength(1);
    expect(passed.warns[0]).toContain("has another name (a hard link)");
  },
);

test("accepts a key file inside a mounted directory", () => {
  const { log } = makeLogger();
  const keyFilePath = path.join(dir, "key.json");
  fs.writeFileSync(keyFilePath, "{}");
  const mountinfo = `165 148 0:47 /secrets ${fs.realpathSync(dir)} rw,relatime - virtiofs virtiofs2 rw\n`;
  withMountInfo(mountinfo, () =>
    expect(preflightKeyFilePath(keyFilePath, log)).toBe(keyFilePath),
  );
});
