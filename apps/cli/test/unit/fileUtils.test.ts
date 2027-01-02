import * as childProcess from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getLogger } from "@alcove/untrusted-text/logger";
import {
  joinErrorCauseChain,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { operatorSuppliedSpans } from "@alcove/untrusted-text/operatorSuppliedText";
import {
  createOwnerOnlyWriteStream,
  removeOpenTempFiles,
  detectFileConflicts,
  expandTilde,
  FileExistsError,
  rewriteFileOwnerOnly,
  warnIfFileOverPermissive,
  warnIfHardLinked,
  writeFileAtomic,
  writeFileInPlace,
  writeFileOwnerOnly,
} from "@alcove/party-files/fileUtils";
import { windowsProgramPath } from "@alcove/party-files/windowsPrograms";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";

import {
  loadKeyFile,
  saveKeyFile,
  warnOfKeyFilesLeftReadable,
} from "../../src/keyFile";
import {
  currentWindowsUser,
  isOwnerOnly,
  otherPrincipals,
  ownerRights,
  readAcl,
} from "../windowsAcl";

// Captures every execFileSync argument vector the extended-ACL strip
// (`/bin/chmod`) makes. `stubbed` answers without running it, for a host
// whose `chmod` rejects the macOS flags. `failure` throws that value only for
// the strip's own command line, so other commands (`whoami`, `icacls`,
// `ls -le`) still get real answers. Mocked rather than spied: a builtin
// module's ESM namespace is not configurable.
// `respond` answers a command instead of running it, for the Windows
// access-list tiers: it returns the output that command is to print, throws to
// stand for one that cannot be spawned, or returns undefined to let the real
// command run (`whoami`, whose value the CLI memoizes for the process).
const execFile = vi.hoisted(() => ({
  commands: [] as string[][],
  stubbed: false,
  failure: undefined as unknown,
  respond: undefined as
    undefined | ((file: string, args: readonly string[]) => string | undefined),
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  // The strip's command line and no other: `/bin/chmod` with `-N` as the flag
  // immediately before the operand, which covers both postures (`-h -N path`
  // and `-N path`).
  const isAclStrip = (file: string, args: readonly string[]) =>
    file === "/bin/chmod" && args.length >= 2 && args[args.length - 2] === "-N";
  return {
    ...actual,
    execFileSync: (
      file: string,
      args: readonly string[],
      options?: Parameters<typeof actual.execFileSync>[2],
    ) => {
      execFile.commands.push([file, ...args]);
      if (execFile.failure !== undefined && isAclStrip(file, args))
        throw execFile.failure;
      if (execFile.respond !== undefined) {
        const answer = execFile.respond(file, args);
        if (answer !== undefined) return answer;
      }
      return execFile.stubbed ? "" : actual.execFileSync(file, args, options);
    },
  };
});

// Off Windows, the host's own `whoami` under the Windows path, for the cases
// that run it for real: a path with no `/` is a name on PATH there.
if (process.platform !== "win32") {
  const programs = fs.mkdtempSync(
    path.join(os.tmpdir(), "alcove-windows-programs-"),
  );
  fs.writeFileSync(
    path.join(programs, windowsProgramPath("whoami")),
    "#!/bin/sh\nexec whoami\n",
    { mode: 0o755 },
  );
  process.env["PATH"] = `${programs}${path.delimiter}${process.env["PATH"]}`;
  afterAll(() => fs.rmSync(programs, { recursive: true, force: true }));
}
const ICACLS = windowsProgramPath("icacls");
const POWERSHELL = windowsProgramPath("powershell");
const WHOAMI = windowsProgramPath("whoami");

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-fileutils-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  execFile.commands.length = 0;
  execFile.stubbed = false;
  execFile.failure = undefined;
  execFile.respond = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** What the owner-only writers create beside `dest`: their temp file, or on
 * macOS and Windows the folder it is created in. */
function tempEntry(dest: string): string {
  return `${dest}.tmp.${process.pid}`;
}

/** The temp file the owner-only writers create for `dest` on `platform`. */
function tempFile(dest: string, platform: string = process.platform): string {
  return platform === "darwin" || platform === "win32"
    ? `${tempEntry(dest)}${path.sep}alcove.tmp`
    : tempEntry(dest);
}

// Drive the writer's first `fs.unlinkSync` (its stale-temp cleanup) and then,
// in the window before the writer creates the temp file, plant `target` as a
// symlink at `tmp` -- simulating an attacker who wins the unlink->create race.
// A symlink planted *before* the writer runs would just be removed by that same
// stale-temp unlink, so exercising the actual TOCTOU window is the only way a
// test distinguishes the hardened create from the old write-through.
function plantSymlinkInCreateWindow(tmp: string, target: string): void {
  const realUnlink = fs.unlinkSync.bind(fs);
  vi.spyOn(fs, "unlinkSync")
    .mockImplementationOnce((p) => {
      try {
        realUnlink(p);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
      fs.symlinkSync(target, tmp);
    })
    .mockImplementation((p) => realUnlink(p));
}

/** Record, for each file `fs.openSync` creates from here on, what `read`
 * gives for it as that call returns, joined to one string. */
function recordAtCreate(read: (file: string) => string[]): string[] {
  const created: string[] = [];
  const realOpen = fs.openSync;
  vi.spyOn(fs, "openSync").mockImplementation(
    (...args: Parameters<typeof fs.openSync>) => {
      const fd = realOpen(...args);
      const flags = args[1];
      if (
        flags === "wx" ||
        (typeof flags === "number" && (flags & fs.constants.O_CREAT) !== 0)
      )
        created.push(read(String(args[0])).join("; "));
      return fd;
    },
  );
  return created;
}

// Spies on openSync/fsyncSync and the two commit steps (rename, link),
// recording the order of the durability fsyncs relative to the commit. Each
// fsync is mapped back to the path its fd was opened on, looked up at fsync
// time, so a fd number reused for the directory (the temp fd closes first)
// still resolves to its own target. Returns the event log; spies are
// restored in afterEach.
function recordDurabilitySyncs(): string[] {
  const fdPaths = new Map<number, string>();
  const events: string[] = [];
  const realOpen = fs.openSync;
  vi.spyOn(fs, "openSync").mockImplementation(
    (...args: Parameters<typeof fs.openSync>) => {
      const fd = realOpen(...args);
      fdPaths.set(fd, String(args[0]));
      return fd;
    },
  );
  const realFsync = fs.fsyncSync;
  vi.spyOn(fs, "fsyncSync").mockImplementation((fd: number) => {
    events.push(`fsync:${fdPaths.get(fd)}`);
    return realFsync(fd);
  });
  const realRename = fs.renameSync;
  vi.spyOn(fs, "renameSync").mockImplementation(
    (...args: Parameters<typeof fs.renameSync>) => {
      events.push("rename");
      return realRename(args[0], args[1]);
    },
  );
  const realLink = fs.linkSync;
  vi.spyOn(fs, "linkSync").mockImplementation(
    (...args: Parameters<typeof fs.linkSync>) => {
      events.push("link");
      return realLink(args[0], args[1]);
    },
  );
  return events;
}

// --- detectFileConflicts -----------------------------------------------------

describe("detectFileConflicts", () => {
  test("returns only the paths that already exist", () => {
    const existing = path.join(dir, "alcove.yaml");
    const missing = path.join(dir, ".alcove.key");
    fs.writeFileSync(existing, "channel: filedrop\n");
    expect(detectFileConflicts([existing, missing])).toEqual([existing]);
  });

  test("returns an empty array when nothing exists", () => {
    expect(
      detectFileConflicts([path.join(dir, "a"), path.join(dir, "b")]),
    ).toEqual([]);
  });

  test("reports a dangling symlink as a conflict", () => {
    // existsSync follows the link and would report this absent; lstatSync sees
    // the link itself, so the gate refuses rather than letting a write follow it.
    const link = path.join(dir, "dangling.yaml");
    fs.symlinkSync(path.join(dir, "no-such-target"), link);
    expect(detectFileConflicts([link])).toEqual([link]);
  });
});

// --- writeFileOwnerOnly ------------------------------------------------------

describe("writeFileOwnerOnly", () => {
  test("writes content and creates missing parent directories", () => {
    const p = path.join(dir, "nested", "deep", "secret");
    writeFileOwnerOnly(p, "x");
    expect(fs.readFileSync(p, "utf8")).toBe("x");
  });

  test("overwrites an existing file by default", () => {
    const p = path.join(dir, "secret");
    writeFileOwnerOnly(p, "first");
    writeFileOwnerOnly(p, "second");
    expect(fs.readFileSync(p, "utf8")).toBe("second");
  });

  test("with exclusive, creates a new file", () => {
    const p = path.join(dir, "secret");
    writeFileOwnerOnly(p, "only", { exclusive: true });
    expect(fs.readFileSync(p, "utf8")).toBe("only");
  });

  test("with exclusive, refuses to overwrite and preserves the original", () => {
    const p = path.join(dir, "secret");
    writeFileOwnerOnly(p, "original", { exclusive: true });
    expect(() => writeFileOwnerOnly(p, "clobber", { exclusive: true })).toThrow(
      FileExistsError,
    );
    expect(fs.readFileSync(p, "utf8")).toBe("original");
    // no stray temp file left behind
    expect(fs.readdirSync(dir).filter((n) => n.includes(".tmp."))).toEqual([]);
  });

  test.skipIf(process.platform === "win32")(
    "writes owner-only (0600) on POSIX",
    () => {
      const p = path.join(dir, "secret");
      writeFileOwnerOnly(p, "x");
      expect(fs.statSync(p).mode & 0o777).toBe(0o600);
    },
  );

  test.skipIf(process.platform === "win32")(
    "does not write through a symlink pre-planted at the temp path",
    () => {
      // POSIX symlink-follow hardening; the Windows branch already creates its
      // placeholder with O_CREAT | O_EXCL. A symlink sitting at the temp path
      // before the writer runs is removed by the writer's stale-temp unlink, so
      // the secret lands in the destination, never the link's target.
      const dest = path.join(dir, "secret");
      const target = path.join(dir, "attacker-target");
      fs.writeFileSync(target, "original-target");
      const tmp = `${dest}.tmp.${process.pid}`;
      fs.symlinkSync(target, tmp);
      writeFileOwnerOnly(dest, "secret-content");
      expect(fs.readFileSync(target, "utf8")).toBe("original-target");
      expect(fs.readFileSync(dest, "utf8")).toBe("secret-content");
    },
  );

  test.skipIf(process.platform === "win32")(
    "refuses a symlink planted in the temp-path create window",
    () => {
      const dest = path.join(dir, "secret");
      const target = path.join(dir, "attacker-target");
      fs.writeFileSync(target, "original-target");
      const tmp = `${dest}.tmp.${process.pid}`;
      plantSymlinkInCreateWindow(tmp, target);
      // The exclusive, non-following create must refuse the planted link rather
      // than write the secret through to its target.
      expect(() => writeFileOwnerOnly(dest, "secret-content")).toThrow();
      expect(fs.readFileSync(target, "utf8")).toBe("original-target");
      expect(fs.existsSync(dest)).toBe(false);
      // the catch-path cleanup removes the planted link (not its target)
      expect(fs.existsSync(tmp)).toBe(false);
      expect(fs.existsSync(target)).toBe(true);
    },
  );

  test.skipIf(process.platform === "win32")(
    "fsyncs the temp file before the rename and the parent dir after it (POSIX)",
    () => {
      // The directory fsync opens a directory handle, which Node's fs cannot do on
      // Windows; the directory-flush path is POSIX-only by design.
      const dest = path.join(dir, "secret");
      const tmp = tempFile(dest);
      const events = recordDurabilitySyncs();

      writeFileOwnerOnly(dest, "x");

      // data flushed before the rename, the directory entry flushed after it
      expect(events).toEqual([`fsync:${tmp}`, "rename", `fsync:${dir}`]);
      expect(fs.readFileSync(dest, "utf8")).toBe("x");
      // exercising the durability syncs leaves no orphaned temp file
      expect(fs.readdirSync(dir).filter((n) => n.includes(".tmp."))).toEqual(
        [],
      );
    },
  );

  test.skipIf(process.platform === "win32")(
    "with exclusive, fsyncs the temp file before the link and the parent dir after it (POSIX)",
    () => {
      const dest = path.join(dir, "secret");
      const tmp = tempFile(dest);
      const events = recordDurabilitySyncs();

      writeFileOwnerOnly(dest, "only", { exclusive: true });

      // the exclusive create-if-absent (linkSync) gets the same fsync bracketing
      expect(events).toEqual([`fsync:${tmp}`, "link", `fsync:${dir}`]);
      expect(fs.readFileSync(dest, "utf8")).toBe("only");
      expect(fs.readdirSync(dir).filter((n) => n.includes(".tmp."))).toEqual(
        [],
      );
    },
  );
});

// --- the create-if-absent step -----------------------------------------------

describe("writeFileOwnerOnly with exclusive", () => {
  const write = (dest: string, content: string): void =>
    writeFileOwnerOnly(dest, content, { exclusive: true });

  test.skipIf(process.platform === "win32")(
    "a failed directory flush leaves no file behind (POSIX)",
    () => {
      const dest = path.join(dir, "secret");
      const realFsync = fs.fsyncSync;
      vi.spyOn(fs, "fsyncSync").mockImplementation((fd: number) => {
        if (fs.fstatSync(fd).isDirectory())
          throw Object.assign(new Error("EIO: i/o error, fsync"), {
            code: "EIO",
          });
        return realFsync(fd);
      });

      expect(() => write(dest, "only")).toThrow("EIO");
      vi.mocked(fs.fsyncSync).mockRestore();

      expect(fs.readdirSync(dir)).toEqual([]);
      write(dest, "retry");
      expect(fs.readFileSync(dest, "utf8")).toBe("retry");
    },
  );

  test("an EPERM link onto an existing destination is the exists refusal", () => {
    const dest = path.join(dir, "secret");
    vi.spyOn(fs, "linkSync").mockImplementation(() => {
      fs.writeFileSync(dest, "appeared");
      throw Object.assign(new Error("EPERM: operation not permitted, link"), {
        code: "EPERM",
      });
    });

    expect(() => write(dest, "only")).toThrow(FileExistsError);
    expect(fs.readFileSync(dest, "utf8")).toBe("appeared");
    expect(fs.readdirSync(dir)).toEqual(["secret"]);
  });

  test("an EPERM link with no destination present propagates as EPERM", () => {
    const dest = path.join(dir, "secret");
    vi.spyOn(fs, "linkSync").mockImplementation(() => {
      throw Object.assign(new Error("EPERM: operation not permitted, link"), {
        code: "EPERM",
      });
    });

    expect(() => write(dest, "only")).toThrow("EPERM");
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});

// --- writeFileInPlace --------------------------------------------------------

/** The `.tmp.` names left in `folders`. */
function tempLeftovers(...folders: string[]): string[] {
  return folders.flatMap((folder) =>
    fs.readdirSync(folder).filter((name) => name.includes(".tmp.")),
  );
}

describe.skipIf(process.platform === "win32")("writeFileInPlace", () => {
  test("writes through a link to the file it names, beside that file, and the link stays", () => {
    const managed = path.join(dir, "managed");
    fs.mkdirSync(managed);
    const target = path.join(managed, "alcove.yaml");
    fs.writeFileSync(target, "before");
    // A relative link through a second link, as a dotfile manager lays out.
    const hop = path.join(dir, "hop.yaml");
    fs.symlinkSync(path.join("managed", "alcove.yaml"), hop);
    const link = path.join(dir, "alcove.yaml");
    fs.symlinkSync("hop.yaml", link);

    writeFileInPlace(link, "after");

    expect(fs.readlinkSync(link)).toBe("hop.yaml");
    expect(fs.readlinkSync(hop)).toBe(path.join("managed", "alcove.yaml"));
    expect(fs.lstatSync(target).isFile()).toBe(true);
    expect(fs.readFileSync(target, "utf8")).toBe("after");
    expect(tempLeftovers(dir, managed)).toEqual([]);
  });

  test.each([0o640, 0o600, 0o644, 0o400 | 0o200])(
    "keeps a file's mode %o and adds no bit",
    (mode) => {
      const p = path.join(dir, "alcove.yaml");
      fs.writeFileSync(p, "before");
      fs.chmodSync(p, mode);
      writeFileInPlace(p, "after");
      expect(fs.statSync(p).mode & 0o777).toBe(mode);
      expect(fs.readFileSync(p, "utf8")).toBe("after");
    },
  );

  test("keeps the mode of the file a link names", () => {
    const target = path.join(dir, "target.yaml");
    fs.writeFileSync(target, "before");
    fs.chmodSync(target, 0o640);
    const link = path.join(dir, "alcove.yaml");
    fs.symlinkSync(target, link);
    writeFileInPlace(link, "after");
    expect(fs.statSync(target).mode & 0o777).toBe(0o640);
  });

  test("creates a file that is not there owner-only", () => {
    const p = path.join(dir, "alcove.yaml");
    writeFileInPlace(p, "new");
    expect(fs.statSync(p).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(p, "utf8")).toBe("new");
  });

  test("refuses a link naming nothing, creating nothing", () => {
    const link = path.join(dir, "alcove.yaml");
    const missing = path.join(dir, "missing.yaml");
    fs.symlinkSync(missing, link);
    expect(() => writeFileInPlace(link, "after")).toThrow(
      expect.objectContaining({ code: "ENOENT" }),
    );
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(missing)).toBe(false);
  });

  test.skipIf(process.getuid?.() === 0)(
    "refuses a file this user may not write, leaving its bytes and mode (skipped as root, who may write any file)",
    () => {
      const p = path.join(dir, "alcove.yaml");
      fs.writeFileSync(p, "before");
      fs.chmodSync(p, 0o444);
      expect(() => writeFileInPlace(p, "after")).toThrow(
        expect.objectContaining({ code: "EACCES" }),
      );
      expect(fs.readFileSync(p, "utf8")).toBe("before");
      expect(fs.statSync(p).mode & 0o777).toBe(0o444);
      expect(tempLeftovers(dir)).toEqual([]);
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    "refuses a link whose file sits in a folder this user may not write (skipped as root)",
    () => {
      const locked = path.join(dir, "locked");
      fs.mkdirSync(locked);
      const target = path.join(locked, "alcove.yaml");
      fs.writeFileSync(target, "before");
      const link = path.join(dir, "alcove.yaml");
      fs.symlinkSync(target, link);
      fs.chmodSync(locked, 0o555);
      try {
        expect(() => writeFileInPlace(link, "after")).toThrow(
          expect.objectContaining({ code: "EACCES" }),
        );
        expect(fs.readFileSync(target, "utf8")).toBe("before");
        expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
        expect(tempLeftovers(dir, locked)).toEqual([]);
      } finally {
        fs.chmodSync(locked, 0o755);
      }
    },
  );

  test("clears the group bits, and warns, where the file's group cannot be kept", () => {
    const p = path.join(dir, "alcove.yaml");
    fs.writeFileSync(p, "before");
    fs.chmodSync(p, 0o660);
    // A file whose group this user is not in: the temp file's own group
    // differs from it, and neither change of owner is permitted.
    const realFstat = fs.fstatSync;
    vi.spyOn(fs, "fstatSync").mockImplementation(((fd: number) => {
      const stats = realFstat(fd);
      stats.gid += 1;
      return stats;
    }) as typeof fs.fstatSync);
    vi.spyOn(fs, "fchownSync").mockImplementation(() => {
      throw Object.assign(new Error("EPERM"), { code: "EPERM" });
    });
    const warnings = captureWarnings(getLogger("file-utils"));

    writeFileInPlace(p, "after");

    expect(fs.statSync(p).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(p, "utf8")).toBe("after");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(fs.realpathSync(p));
    expect(warnings[0]).toContain("without its group permissions");
  });

  test("keeps the group bits where only the owner cannot be kept", () => {
    const p = path.join(dir, "alcove.yaml");
    fs.writeFileSync(p, "before");
    fs.chmodSync(p, 0o640);
    // A file another user owns in this user's group: giving the file away is
    // refused, keeping the group is not.
    const realFstat = fs.fstatSync;
    vi.spyOn(fs, "fstatSync").mockImplementation(((fd: number) => {
      const stats = realFstat(fd);
      stats.uid += 1;
      return stats;
    }) as typeof fs.fstatSync);
    const chown = vi.spyOn(fs, "fchownSync").mockImplementation(() => {
      throw Object.assign(new Error("EPERM"), { code: "EPERM" });
    });
    const warnings = captureWarnings(getLogger("file-utils"));

    writeFileInPlace(p, "after");

    expect(chown).toHaveBeenCalledTimes(1);
    expect(fs.statSync(p).mode & 0o777).toBe(0o640);
    expect(warnings).toEqual([]);
  });
});

describe.skipIf(process.platform === "win32")(
  "the owner-only writers beside writeFileInPlace",
  () => {
    test("writeFileOwnerOnly still makes a 0644 file 0600 and replaces a link with a regular file", () => {
      const plain = path.join(dir, "secret");
      fs.writeFileSync(plain, "before");
      fs.chmodSync(plain, 0o644);
      writeFileOwnerOnly(plain, "after");
      expect(fs.statSync(plain).mode & 0o777).toBe(0o600);

      const target = path.join(dir, "target");
      fs.writeFileSync(target, "untouched");
      fs.chmodSync(target, 0o644);
      const link = path.join(dir, "linked-secret");
      fs.symlinkSync(target, link);
      writeFileOwnerOnly(link, "after");
      expect(fs.lstatSync(link).isFile()).toBe(true);
      expect(fs.lstatSync(link).mode & 0o777).toBe(0o600);
      expect(fs.readFileSync(target, "utf8")).toBe("untouched");
      expect(fs.statSync(target).mode & 0o777).toBe(0o644);
    });
  },
);

// --- rewriteFileOwnerOnly and warnIfHardLinked -------------------------------

describe.skipIf(process.platform === "win32")("rewriteFileOwnerOnly", () => {
  test("writes through a link into the file it names, beside that file, owner-only, and the link stays", () => {
    const keep = path.join(dir, "keep");
    fs.mkdirSync(keep);
    const target = path.join(keep, "secret");
    fs.writeFileSync(target, "before");
    fs.chmodSync(target, 0o644);
    const link = path.join(dir, "secret");
    fs.symlinkSync(path.join("keep", "secret"), link);

    rewriteFileOwnerOnly(link, "after");

    expect(fs.readlinkSync(link)).toBe(path.join("keep", "secret"));
    expect(fs.lstatSync(target).isFile()).toBe(true);
    expect(fs.readFileSync(target, "utf8")).toBe("after");
    expect(fs.statSync(target).mode & 0o777).toBe(0o600);
    expect(tempLeftovers(dir, keep)).toEqual([]);
  });

  test("rewrites a plain file owner-only as a plain file", () => {
    const p = path.join(dir, "secret");
    fs.writeFileSync(p, "before");
    fs.chmodSync(p, 0o644);
    rewriteFileOwnerOnly(p, "after");
    expect(fs.lstatSync(p).isFile()).toBe(true);
    expect(fs.statSync(p).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(p, "utf8")).toBe("after");
  });

  test("creates a file that is not there owner-only", () => {
    const p = path.join(dir, "nested", "secret");
    rewriteFileOwnerOnly(p, "new");
    expect(fs.statSync(p).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(p, "utf8")).toBe("new");
  });

  test("refuses a link naming nothing, creating nothing", () => {
    const link = path.join(dir, "secret");
    const missing = path.join(dir, "missing", "secret");
    fs.symlinkSync(missing, link);
    expect(() => rewriteFileOwnerOnly(link, "after")).toThrow(
      expect.objectContaining({ code: "ENOENT" }),
    );
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(dir, "missing"))).toBe(false);
  });

  test("replaces a hard-linked file, leaving the other name holding the previous content", () => {
    const p = path.join(dir, "secret");
    fs.writeFileSync(p, "before", { mode: 0o600 });
    const other = path.join(dir, "other-name");
    fs.linkSync(p, other);
    rewriteFileOwnerOnly(p, "after");
    expect(fs.readFileSync(p, "utf8")).toBe("after");
    expect(fs.readFileSync(other, "utf8")).toBe("before");
    expect(fs.statSync(p).nlink).toBe(1);
  });
});

describe("warnIfHardLinked", () => {
  test.skipIf(process.platform === "win32")(
    "warns naming the path given and the file a link names, where the file has another name",
    () => {
      const target = path.join(dir, "target");
      fs.writeFileSync(target, "x");
      fs.linkSync(target, path.join(dir, "other-name"));
      const link = path.join(dir, "secret");
      fs.symlinkSync(target, link);
      const warn = vi.fn();
      warnIfHardLinked(link, "key file", "shared secret", { warn });
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        `key file ${link} has another name (a hard link). This run writes a ` +
          `new file at ${fs.realpathSync(target)}, the file the link names, ` +
          `and the other name keeps the previous shared secret. Use ${link} ` +
          "wherever the file is needed, or remove the other name.",
      );
    },
  );

  test("warns naming the path itself where it is not a link", () => {
    const p = path.join(dir, "secret");
    fs.writeFileSync(p, "x");
    fs.linkSync(p, path.join(dir, "other-name"));
    const warn = vi.fn();
    warnIfHardLinked(p, "key file", "shared secret", { warn });
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      `key file ${p} has another name (a hard link). This run writes a new ` +
        `file at ${p}, and the other name keeps the previous shared secret. ` +
        `Use ${p} wherever the file is needed, or remove the other name.`,
    );
  });

  test("warns that the other name still holds the secret where the file is to be removed", () => {
    const p = path.join(dir, "secret");
    fs.writeFileSync(p, "x");
    fs.linkSync(p, path.join(dir, "other-name"));
    const warn = vi.fn();
    expect(
      warnIfHardLinked(p, "key file", "shared secret", { warn }, "remove"),
    ).toBe(true);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      `key file ${p} has another name (a hard link). Removing ${p} leaves ` +
        "the other name, which still holds the shared secret. Remove the " +
        "other name too.",
    );
  });

  test("is silent for a file with one name, and for no file", () => {
    const p = path.join(dir, "secret");
    fs.writeFileSync(p, "x");
    const warn = vi.fn();
    expect(warnIfHardLinked(p, "key file", "shared secret", { warn })).toBe(
      false,
    );
    expect(
      warnIfHardLinked(path.join(dir, "missing"), "key file", "x", { warn }),
    ).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  test.skipIf(process.platform === "win32")(
    "is silent for a folder, and for a link to one",
    () => {
      const folder = path.join(dir, "folder");
      fs.mkdirSync(path.join(folder, "inner"), { recursive: true });
      expect(fs.statSync(folder).nlink).toBeGreaterThan(1);
      const link = path.join(dir, "folder-link");
      fs.symlinkSync(folder, link);
      const warn = vi.fn();
      warnIfHardLinked(folder, "key file", "shared secret", { warn });
      warnIfHardLinked(link, "key file", "shared secret", { warn });
      expect(warn).not.toHaveBeenCalled();
    },
  );
});

// --- writeFileAtomic ---------------------------------------------------------

describe("writeFileAtomic", () => {
  test("writes content and creates missing parent directories", () => {
    const p = path.join(dir, "nested", "deep", "cert.json");
    writeFileAtomic(p, "x");
    expect(fs.readFileSync(p, "utf8")).toBe("x");
  });

  test("overwrites an existing file", () => {
    const p = path.join(dir, "cert.json");
    writeFileAtomic(p, "first");
    writeFileAtomic(p, "second");
    expect(fs.readFileSync(p, "utf8")).toBe("second");
  });

  test.skipIf(process.platform === "win32")(
    "writes world-readable (0644) by default on POSIX",
    () => {
      const p = path.join(dir, "cert.json");
      writeFileAtomic(p, "x");
      expect(fs.statSync(p).mode & 0o777).toBe(0o644);
    },
  );

  test.skipIf(process.platform === "win32")(
    "honors an explicit mode and leaves no temp file behind",
    () => {
      const p = path.join(dir, "cert.json");
      writeFileAtomic(p, "x", 0o600);
      expect(fs.statSync(p).mode & 0o777).toBe(0o600);
      expect(fs.readdirSync(dir).filter((n) => n.includes(".tmp."))).toEqual(
        [],
      );
    },
  );

  test.skipIf(process.platform === "win32")(
    "does not write through a symlink pre-planted at the temp path",
    () => {
      // POSIX symlink-follow hardening, mirroring writeFileOwnerOnly.
      const dest = path.join(dir, "cert.json");
      const target = path.join(dir, "attacker-target");
      fs.writeFileSync(target, "original-target");
      const tmp = `${dest}.tmp.${process.pid}`;
      fs.symlinkSync(target, tmp);
      writeFileAtomic(dest, "public-content");
      expect(fs.readFileSync(target, "utf8")).toBe("original-target");
      expect(fs.readFileSync(dest, "utf8")).toBe("public-content");
    },
  );

  test.skipIf(process.platform === "win32")(
    "refuses a symlink planted in the temp-path create window",
    () => {
      const dest = path.join(dir, "cert.json");
      const target = path.join(dir, "attacker-target");
      fs.writeFileSync(target, "original-target");
      const tmp = `${dest}.tmp.${process.pid}`;
      plantSymlinkInCreateWindow(tmp, target);
      expect(() => writeFileAtomic(dest, "public-content")).toThrow();
      expect(fs.readFileSync(target, "utf8")).toBe("original-target");
      expect(fs.existsSync(dest)).toBe(false);
      // the catch-path cleanup removes the planted link (not its target)
      expect(fs.existsSync(tmp)).toBe(false);
      expect(fs.existsSync(target)).toBe(true);
    },
  );

  test.skipIf(process.platform === "win32")(
    "fsyncs the temp file before the rename and the parent dir after it (POSIX)",
    () => {
      // Durability parity with writeFileOwnerOnly, via the shared fsyncParentDir.
      const dest = path.join(dir, "cert.json");
      const tmp = `${dest}.tmp.${process.pid}`;
      const events = recordDurabilitySyncs();

      writeFileAtomic(dest, "x");

      expect(events).toEqual([`fsync:${tmp}`, "rename", `fsync:${dir}`]);
      expect(fs.readFileSync(dest, "utf8")).toBe("x");
      expect(fs.readdirSync(dir).filter((n) => n.includes(".tmp."))).toEqual(
        [],
      );
    },
  );
});

// --- createOwnerOnlyWriteStream ----------------------------------------------

// Write `text` through the stream and resolve once it is fully flushed and
// closed. createOwnerOnlyWriteStream returns the raw stream to its caller, so the
// test drives the write/close lifecycle explicitly before stat'ing the file.
function writeAndClose(stream: fs.WriteStream, text: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    stream.on("error", reject);
    stream.on("close", () => resolve());
    stream.write(text);
    stream.close();
  });
}

describe("createOwnerOnlyWriteStream", () => {
  test.skipIf(process.platform === "win32")(
    "creates the file owner-only (0600) regardless of umask (POSIX)",
    async () => {
      // The fchmod forces exactly 0600 whatever the process umask, including the
      // 0o022 under which the prior unprotected createWriteStream left it 0644.
      for (const umask of [0o022, 0o077, 0o000]) {
        const prev = process.umask(umask);
        try {
          const p = path.join(dir, `out-${umask.toString(8)}.csv`);
          await writeAndClose(createOwnerOnlyWriteStream(p), "a,b\n1,2\n");
          expect(fs.statSync(p).mode & 0o777).toBe(0o600);
          expect(fs.readFileSync(p, "utf8")).toBe("a,b\n1,2\n");
        } finally {
          process.umask(prev);
        }
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "replaces a file at the destination with a fresh owner-only file (POSIX)",
    async () => {
      const p = path.join(dir, "stale.csv");
      fs.writeFileSync(p, "stale,data\n");
      // writeFileSync's mode is umask-masked; force 0644 so the test starts from
      // an over-permissive file.
      fs.chmodSync(p, 0o644);
      // A second link to the stale file shows whether it was written through.
      const otherLink = path.join(dir, "other-link.csv");
      fs.linkSync(p, otherLink);

      await writeAndClose(createOwnerOnlyWriteStream(p), "fresh,data\n");

      expect(fs.statSync(p).mode & 0o777).toBe(0o600);
      expect(fs.readFileSync(p, "utf8")).toBe("fresh,data\n");
      expect(fs.readFileSync(otherLink, "utf8")).toBe("stale,data\n");
      expect(fs.statSync(otherLink).mode & 0o777).toBe(0o644);
    },
  );

  test.skipIf(process.platform === "win32")(
    "replaces a symlink at the destination and leaves its target unchanged (POSIX)",
    async () => {
      const target = path.join(dir, "target.csv");
      fs.writeFileSync(target, "target,data\n");
      fs.chmodSync(target, 0o644);
      const link = path.join(dir, "result.csv");
      fs.symlinkSync(target, link);

      await writeAndClose(createOwnerOnlyWriteStream(link), "fresh,data\n");

      expect(fs.readFileSync(target, "utf8")).toBe("target,data\n");
      expect(fs.statSync(target).mode & 0o777).toBe(0o644);
      expect(fs.lstatSync(link).isFile()).toBe(true);
      expect(fs.statSync(link).mode & 0o777).toBe(0o600);
      expect(fs.readFileSync(link, "utf8")).toBe("fresh,data\n");
    },
  );

  test("holds the rows at a temp name until the stream closes", async () => {
    const p = path.join(dir, "result.csv");
    fs.writeFileSync(p, "previous,result\n");
    const stream = createOwnerOnlyWriteStream(p);
    await new Promise<void>((resolve, reject) => {
      stream.write("fresh,data\n", (err) => (err ? reject(err) : resolve()));
    });

    expect(fs.readFileSync(p, "utf8")).toBe("previous,result\n");
    expect(fs.readFileSync(tempFile(p), "utf8")).toBe("fresh,data\n");

    await new Promise<void>((resolve, reject) => {
      stream.on("error", reject);
      stream.on("close", () => resolve());
      stream.end();
    });
    expect(fs.readFileSync(p, "utf8")).toBe("fresh,data\n");
    expect(fs.readdirSync(dir)).toEqual(["result.csv"]);
  });

  test("a stream destroyed before it finished leaves the destination as it was", async () => {
    const p = path.join(dir, "result.csv");
    fs.writeFileSync(p, "previous,result\n");
    const stream = createOwnerOnlyWriteStream(p);
    stream.write("partial\n");
    await new Promise<void>((resolve) => {
      stream.on("close", () => resolve());
      stream.destroy();
    });

    expect(fs.readFileSync(p, "utf8")).toBe("previous,result\n");
    expect(fs.readdirSync(dir)).toEqual(["result.csv"]);
  });

  test("removeOpenTempFiles removes an open stream's temp file and nothing else, and names it as removed", async () => {
    const finished = path.join(dir, "finished.csv");
    const open = path.join(dir, "open.csv");
    fs.writeFileSync(open, "previous,result\n");
    await writeAndClose(createOwnerOnlyWriteStream(finished), "a,b\n");
    const bystander = `${finished}.tmp.${process.pid}`;
    fs.writeFileSync(bystander, "not this stream's\n");
    const stream = createOwnerOnlyWriteStream(open);
    stream.on("error", () => {});
    await new Promise<void>((resolve, reject) => {
      stream.write("fresh,data\n", (err) => (err ? reject(err) : resolve()));
    });
    expect(fs.existsSync(`${open}.tmp.${process.pid}`)).toBe(true);

    expect(removeOpenTempFiles()).toEqual([
      { path: `${open}.tmp.${process.pid}`, outcome: "removed" },
    ]);
    expect(removeOpenTempFiles()).toEqual([]);

    expect(fs.readdirSync(dir).sort()).toEqual(
      ["finished.csv", path.basename(bystander), "open.csv"].sort(),
    );
    expect(fs.readFileSync(open, "utf8")).toBe("previous,result\n");
    stream.destroy();
  });

  // Windows keeps the name of an open file until it closes, so nothing else
  // can take it there.
  test.skipIf(process.platform === "win32")(
    "removeOpenTempFiles tells a file it could not remove from one already gone",
    async () => {
      const names = ["gone.csv", "kept.csv"];
      const streams = names.map((name) => {
        const stream = createOwnerOnlyWriteStream(path.join(dir, name));
        stream.on("error", () => {});
        return stream;
      });
      const [gone, kept] = names.map((name) =>
        path.join(dir, `${name}.tmp.${process.pid}`),
      );
      fs.rmSync(gone, { recursive: true });
      fs.rmSync(kept, { recursive: true });
      // Not empty, or the folder is one this writer made on macOS.
      fs.mkdirSync(kept);
      fs.writeFileSync(path.join(kept, "another program's"), "");

      expect(removeOpenTempFiles()).toEqual([
        { path: gone, outcome: "removed" },
        { path: kept, outcome: "failed" },
      ]);
      for (const stream of streams) stream.destroy();
    },
  );

  test("a failed rename is the stream's error and leaves no temp file", async () => {
    const p = path.join(dir, "result.csv");
    vi.spyOn(fs, "renameSync").mockImplementation(() => {
      throw Object.assign(new Error("EXDEV: simulated"), { code: "EXDEV" });
    });

    await expect(
      writeAndClose(createOwnerOnlyWriteStream(p), "a,b\n"),
    ).rejects.toThrow("EXDEV");

    expect(fs.readdirSync(dir)).toEqual([]);
  });

  test.skipIf(process.platform === "win32")(
    "flushes the temp file before the rename and the directory after it (POSIX)",
    async () => {
      const events: string[] = [];
      const realFsync = fs.fsync;
      vi.spyOn(fs, "fsync").mockImplementation(((
        fd: number,
        callback: (err: NodeJS.ErrnoException | null) => void,
      ) => {
        events.push("fsync:data");
        realFsync(fd, callback);
      }) as typeof fs.fsync);
      const realFsyncSync = fs.fsyncSync;
      vi.spyOn(fs, "fsyncSync").mockImplementation((fd: number) => {
        events.push("fsync:directory");
        realFsyncSync(fd);
      });
      const realRename = fs.renameSync;
      vi.spyOn(fs, "renameSync").mockImplementation(
        (...args: Parameters<typeof fs.renameSync>) => {
          events.push("rename");
          realRename(args[0], args[1]);
        },
      );

      const p = path.join(dir, "result.csv");
      await writeAndClose(createOwnerOnlyWriteStream(p), "a,b\n");

      expect(events).toEqual(["fsync:data", "rename", "fsync:directory"]);
    },
  );

  test("a failed flush is the stream's error, keeps the previous result and leaves no temp file", async () => {
    const p = path.join(dir, "result.csv");
    fs.writeFileSync(p, "previous,result\n");
    vi.spyOn(fs, "fsync").mockImplementation(((
      _fd: number,
      callback: (err: NodeJS.ErrnoException | null) => void,
    ) => {
      callback(Object.assign(new Error("EIO: simulated"), { code: "EIO" }));
    }) as typeof fs.fsync);

    await expect(
      writeAndClose(createOwnerOnlyWriteStream(p), "fresh,data\n"),
    ).rejects.toThrow("EIO");

    expect(fs.readFileSync(p, "utf8")).toBe("previous,result\n");
    expect(fs.readdirSync(dir)).toEqual(["result.csv"]);
  });

  test.skipIf(process.platform === "win32")(
    "preserves an existing file's content when the mode cannot be secured (POSIX)",
    () => {
      // Simulates fchmod failing as it would on a file owned by another user
      // (EPERM): the writer must refuse rather than leave PII at relaxed
      // permissions, and the file at the destination keeps its content.
      const p = path.join(dir, "foreign.csv");
      fs.writeFileSync(p, "original,content\n");
      vi.spyOn(fs, "fchmodSync").mockImplementation(() => {
        throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      });

      expect(() => createOwnerOnlyWriteStream(p)).toThrow("EPERM");

      expect(fs.readFileSync(p, "utf8")).toBe("original,content\n");
      expect(fs.readdirSync(dir)).toEqual(["foreign.csv"]);
    },
  );

  test.skipIf(process.platform === "win32")(
    "closes the descriptor and removes the temp file if the mode cannot be set (POSIX)",
    () => {
      const p = path.join(dir, "mode-fail.csv");
      let openedFd: number | undefined;
      const realOpen = fs.openSync;
      const openSpy = vi
        .spyOn(fs, "openSync")
        .mockImplementation((...args: Parameters<typeof fs.openSync>) => {
          openedFd = realOpen(...args);
          return openedFd;
        });
      const closeSpy = vi.spyOn(fs, "closeSync");
      vi.spyOn(fs, "fchmodSync").mockImplementation(() => {
        throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      });

      expect(() => createOwnerOnlyWriteStream(p)).toThrow("EPERM");

      // The failing path opens exactly one descriptor, so `openedFd` is
      // unambiguous; that exact fd is the one closed, not leaked.
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(openedFd).toBeDefined();
      expect(closeSpy).toHaveBeenCalledWith(openedFd);
      expect(fs.readdirSync(dir)).toEqual([]);
    },
  );
});

// --- macOS extended ACL ------------------------------------------------------

// The extended-ACL entries `ls -le` prints under a file's mode line, each
// numbered ("0: group:everyone allow read"). An empty array means the file
// has no extended ACL at all, which is what the writers must produce.
function readExtendedAcl(filePath: string): string[] {
  const output = childProcess.execFileSync("/bin/ls", ["-le", filePath], {
    encoding: "utf8",
  });
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^\d+:\s/.test(line));
}

describe.skipIf(process.platform !== "darwin")("macOS extended ACL", () => {
  // A directory whose inheritable `everyone allow read` ACE every file created
  // inside it picks up -- the configuration that leaves a 0600 artifact
  // readable by another principal on macOS.
  function makeAclInheritingDir(
    name: string,
    inheritance = "file_inherit",
  ): string {
    const aclDir = path.join(dir, name);
    fs.mkdirSync(aclDir);
    childProcess.execFileSync(
      "/bin/chmod",
      ["+a", `everyone allow read,${inheritance}`, aclDir],
      { stdio: "ignore" },
    );
    return aclDir;
  }

  test("each writer's temp file has no entry as it is created", async () => {
    const aclDir = makeAclInheritingDir(
      "at-create",
      "file_inherit,directory_inherit",
    );
    const edited = path.join(aclDir, "alcove.yaml");
    fs.writeFileSync(edited, "before");
    const created = recordAtCreate(readExtendedAcl);
    fs.closeSync(fs.openSync(path.join(aclDir, "control"), "wx", 0o600));
    expect(created.splice(0)).toEqual([expect.stringContaining("everyone")]);

    writeFileOwnerOnly(path.join(aclDir, "secret"), "x");
    writeFileOwnerOnly(path.join(aclDir, "once"), "x", { exclusive: true });
    rewriteFileOwnerOnly(path.join(aclDir, "secret"), "y");
    writeFileInPlace(edited, "after");
    await writeAndClose(
      createOwnerOnlyWriteStream(path.join(aclDir, "result.csv")),
      "a,b\n",
    );

    expect(created).toEqual(["", "", "", "", ""]);
    expect(tempLeftovers(aclDir)).toEqual([]);
  });

  test("each writer clears an inherited non-owner ACE", async () => {
    const aclDir = makeAclInheritingDir("inheriting");

    // Pin the gap the writers close: a plain 0600 write into this directory
    // inherits the ACE, so the assertions below are about the strip and not
    // about a directory that failed to hand its ACE down.
    const control = path.join(aclDir, "control");
    fs.writeFileSync(control, "x", { mode: 0o600 });
    fs.chmodSync(control, 0o600);
    expect(readExtendedAcl(control)).not.toEqual([]);
    expect(fs.statSync(control).mode & 0o777).toBe(0o600);

    const secret = path.join(aclDir, "secret");
    writeFileOwnerOnly(secret, "x");
    expect(readExtendedAcl(secret)).toEqual([]);
    expect(fs.statSync(secret).mode & 0o777).toBe(0o600);

    const exclusive = path.join(aclDir, "exclusive");
    writeFileOwnerOnly(exclusive, "x", { exclusive: true });
    expect(readExtendedAcl(exclusive)).toEqual([]);
    expect(fs.statSync(exclusive).mode & 0o777).toBe(0o600);

    const atomic = path.join(aclDir, "atomic");
    writeFileAtomic(atomic, "x", 0o600);
    expect(readExtendedAcl(atomic)).toEqual([]);
    expect(fs.statSync(atomic).mode & 0o777).toBe(0o600);

    const linkedTarget = path.join(aclDir, "linked-target");
    fs.writeFileSync(linkedTarget, "before", { mode: 0o600 });
    const linked = path.join(dir, "linked-secret");
    fs.symlinkSync(linkedTarget, linked);
    rewriteFileOwnerOnly(linked, "x");
    expect(fs.lstatSync(linked).isSymbolicLink()).toBe(true);
    expect(readExtendedAcl(linkedTarget)).toEqual([]);
    expect(fs.statSync(linkedTarget).mode & 0o777).toBe(0o600);

    // writeFileAtomic strips at its public default mode too: an inherited ACE
    // can grant write, which 0644 withholds from everyone but the owner.
    const shared = path.join(aclDir, "cert.json");
    writeFileAtomic(shared, "x");
    expect(readExtendedAcl(shared)).toEqual([]);
    expect(fs.statSync(shared).mode & 0o777).toBe(0o644);

    const streamed = path.join(aclDir, "streamed.csv");
    await writeAndClose(createOwnerOnlyWriteStream(streamed), "a,b\n1,2\n");
    expect(readExtendedAcl(streamed)).toEqual([]);
    expect(fs.statSync(streamed).mode & 0o777).toBe(0o600);
  });

  test("the streaming writer replaces a destination holding an ACE with a file holding none", async () => {
    const p = path.join(dir, "stale.csv");
    fs.writeFileSync(p, "stale,data\n");
    childProcess.execFileSync("/bin/chmod", ["+a", "everyone allow read", p], {
      stdio: "ignore",
    });
    expect(readExtendedAcl(p)).not.toEqual([]);

    await writeAndClose(createOwnerOnlyWriteStream(p), "fresh,data\n");

    expect(readExtendedAcl(p)).toEqual([]);
    expect(fs.readFileSync(p, "utf8")).toBe("fresh,data\n");
  });

  test("the streaming writer replaces a symlinked destination and leaves its target unchanged", async () => {
    const targetDir = makeAclInheritingDir("stream-target");
    const target = path.join(targetDir, "real-result.csv");
    fs.writeFileSync(target, "stale,data\n", { mode: 0o600 });
    const targetAcl = readExtendedAcl(target);
    expect(targetAcl).not.toEqual([]);

    const link = path.join(dir, "result.csv");
    fs.symlinkSync(target, link);

    await writeAndClose(createOwnerOnlyWriteStream(link), "fresh,data\n");

    expect(fs.readFileSync(target, "utf8")).toBe("stale,data\n");
    expect(readExtendedAcl(target)).toEqual(targetAcl);
    expect(fs.lstatSync(link).isFile()).toBe(true);
    expect(readExtendedAcl(link)).toEqual([]);
    expect(fs.readFileSync(link, "utf8")).toBe("fresh,data\n");
  });
});

// --- extended-ACL strip: platform gate and fail-closed ------------------------

// Run `body` with `process.platform` reporting `platform`. The strip is the
// only platform-gated step these tests exercise, and the POSIX write path is
// otherwise identical on darwin and linux, so this makes the darwin branch
// reachable on any POSIX host. Restores the real descriptor afterwards.
function withPlatform<T>(platform: string, body: () => T): T {
  const real = Object.getOwnPropertyDescriptor(process, "platform");
  if (real === undefined) throw new Error("process.platform is not defined");
  Object.defineProperty(process, "platform", {
    ...real,
    value: platform,
  });
  try {
    return body();
  } finally {
    Object.defineProperty(process, "platform", real);
  }
}

// This flag is true only where the darwin strip branch can be exercised as a
// failure: GNU `chmod` rejects `-N`, or a host without `/bin/chmod` fails to
// spawn it -- either way a failed strip, the fail-closed contract under test.
// Skipped on a real darwin host (the strip would succeed) and on Windows
// (writers take the icacls branch; `fs.constants` has no `O_NOFOLLOW` for the
// POSIX branch the stub would otherwise force them into).
const stripFailsHere =
  process.platform !== "darwin" && process.platform !== "win32";

const stripFailureOnly = test.skipIf(!stripFailsHere);

// Either refusal the strip raises, since which one a host produces depends on
// how its `chmod` fails: GNU `chmod` runs and exits nonzero on `-N`, which is
// the ACL-remedy message, while a host with no `/bin/chmod` fails the spawn and
// gets the could-not-run one. The tests below are about what each writer leaves
// on disk, not about which refusal it throws -- that split is pinned, against
// failures captured from the runtime, in the reporting suite further down.
const STRIP_REFUSAL =
  /Could not (clear extended ACLs|run the extended-ACL strip) on /;

// Run `body` and hand back whatever it threw. `expect(...).toThrow` matches only
// the message, so a test that asserts on the `cause` a refusal holds needs the
// thrown value itself.
function catchThrown(body: () => unknown): unknown {
  try {
    body();
  } catch (thrown) {
    return thrown;
  }
  throw new Error("expected the call to throw");
}

// The three fields the refusal message reads across, widened past
// `ErrnoException` because Node declares neither the exit status nor the
// termination signal on the error it throws.
type CapturedExecFileFailure = NodeJS.ErrnoException & {
  status?: number | null;
  signal?: NodeJS.Signals | null;
};

// What `execFileSync` really throws for `run`, captured from the runtime rather
// than hand-built: the refusal message keys on the shape Node produces -- a
// numeric `status` for a child that ran to completion, a termination signal for
// one that died on a kill, a spawn errno and neither of those for one that never
// ran -- so the shapes under test have to be Node's own rather than this file's
// model of them.
function capturedExecFileFailure(run: () => void): CapturedExecFileFailure {
  try {
    run();
  } catch (thrown) {
    return thrown as CapturedExecFileFailure;
  }
  throw new Error("expected the command to fail");
}

// A real run of the strip's own command line that fails by exiting nonzero: the
// operand names a file that is not there, which no chmod build can act on. This
// is the shape a macOS `chmod -N` produces when it cannot clear the ACL -- the
// one case where the ACL itself is the obstacle -- and because the command line
// is the strip's, it is also the text an operator reads off the rendered cause.
function capturedChmodRefusal(
  operand: string = path.join(dir, "absent"),
): CapturedExecFileFailure {
  return capturedExecFileFailure(() =>
    childProcess.execFileSync("/bin/chmod", ["-h", "-N", operand], {
      stdio: "ignore",
    }),
  );
}

/** Remove `folder` in the window after the next `fs.mkdirSync`, the temp
 * file's folder, and before the strip of it. */
function removeAsTempFolderIsCreated(folder: string): void {
  const realMkdir = fs.mkdirSync.bind(fs);
  vi.spyOn(fs, "mkdirSync").mockImplementationOnce(((
    target: string,
    options: fs.MakeDirectoryOptions,
  ) => {
    realMkdir(target, options);
    fs.rmSync(folder, { recursive: true });
  }) as typeof fs.mkdirSync);
}

// Arm the recorder so the strip's `execFileSync` throws `failure` instead of
// running, putting a writer in front of that exact failure on any host. Every
// other command still runs for real.
function failAclStripWith(failure: unknown): void {
  execFile.commands.length = 0;
  execFile.failure = failure;
}

describe("extended-ACL strip failure", () => {
  stripFailureOnly(
    "writeFileOwnerOnly writes nothing and leaves no temp file",
    () => {
      const dest = path.join(dir, "secret");
      withPlatform("darwin", () => {
        expect(() => writeFileOwnerOnly(dest, "secret-content")).toThrow(
          STRIP_REFUSAL,
        );
      });
      expect(fs.existsSync(dest)).toBe(false);
      expect(fs.readdirSync(dir).filter((n) => n.includes(".tmp."))).toEqual(
        [],
      );
    },
  );

  stripFailureOnly(
    "writeFileOwnerOnly leaves an existing destination untouched",
    () => {
      const dest = path.join(dir, "secret");
      writeFileOwnerOnly(dest, "original");
      withPlatform("darwin", () => {
        expect(() => writeFileOwnerOnly(dest, "rotated")).toThrow(
          STRIP_REFUSAL,
        );
      });
      expect(fs.readFileSync(dest, "utf8")).toBe("original");
      expect(fs.readdirSync(dir).filter((n) => n.includes(".tmp."))).toEqual(
        [],
      );
    },
  );

  stripFailureOnly(
    "writeFileOwnerOnly with exclusive writes nothing and leaves no temp file",
    () => {
      // exclusive's final step is linkSync rather than renameSync (the
      // signing-identity path), but the strip runs on the temp file before
      // either commit step, so the failure has to close this out the same way.
      const dest = path.join(dir, "identity");
      withPlatform("darwin", () => {
        expect(() =>
          writeFileOwnerOnly(dest, "identity-content", { exclusive: true }),
        ).toThrow(STRIP_REFUSAL);
      });
      expect(fs.existsSync(dest)).toBe(false);
      expect(fs.readdirSync(dir).filter((n) => n.includes(".tmp."))).toEqual(
        [],
      );
    },
  );

  stripFailureOnly(
    "writeFileAtomic writes nothing and leaves no temp file",
    () => {
      const dest = path.join(dir, "cert.json");
      withPlatform("darwin", () => {
        expect(() => writeFileAtomic(dest, "x")).toThrow(STRIP_REFUSAL);
      });
      expect(fs.existsSync(dest)).toBe(false);
      expect(fs.readdirSync(dir).filter((n) => n.includes(".tmp."))).toEqual(
        [],
      );
    },
  );

  stripFailureOnly(
    "createOwnerOnlyWriteStream leaves an existing file untouched and no temp file",
    () => {
      const p = path.join(dir, "result.csv");
      fs.writeFileSync(p, "original,content\n");
      withPlatform("darwin", () => {
        expect(() => createOwnerOnlyWriteStream(p)).toThrow(STRIP_REFUSAL);
      });
      expect(fs.readFileSync(p, "utf8")).toBe("original,content\n");
      expect(fs.readdirSync(dir)).toEqual(["result.csv"]);
    },
  );

  test.skipIf(process.platform === "win32")(
    "createOwnerOnlyWriteStream creates nothing when the strip refuses",
    () => {
      // Driven from a captured failure so the shape is testable on macOS too,
      // where a real strip would succeed.
      const p = path.join(dir, "new-result.csv");
      failAclStripWith(capturedChmodRefusal());
      withPlatform("darwin", () => {
        expect(() => createOwnerOnlyWriteStream(p)).toThrow(STRIP_REFUSAL);
      });
      expect(fs.readdirSync(dir)).toEqual([]);
    },
  );

  stripFailureOnly(
    "the same writes succeed on the host's real platform",
    async () => {
      // The gate is what separates this from the refusals above: the same
      // writers on the same host, differing only in what process.platform
      // reports. On Linux -- the production/Docker target -- no strip is
      // attempted and every writer completes.
      const secret = path.join(dir, "secret");
      writeFileOwnerOnly(secret, "x");
      expect(fs.readFileSync(secret, "utf8")).toBe("x");

      const cert = path.join(dir, "cert.json");
      writeFileAtomic(cert, "x");
      expect(fs.readFileSync(cert, "utf8")).toBe("x");

      const csv = path.join(dir, "result.csv");
      await writeAndClose(createOwnerOnlyWriteStream(csv), "a,b\n1,2\n");
      expect(fs.readFileSync(csv, "utf8")).toBe("a,b\n1,2\n");
    },
  );
});

// --- extended-ACL strip: failure reporting -----------------------------------

// A refusal must say which of two things went wrong: a spawned `chmod` that
// may have started clearing the ACL (the case `ls -le` and `chmod -N`
// address), or a strip that never ran at all -- no `/bin/chmod`, a refused
// exec, a removed working directory -- where that remedy does not apply.
// Every failure below is captured from the runtime, not modeled.
describe("extended-ACL strip failure reporting", () => {
  test.skipIf(process.platform === "win32")(
    "a chmod that ran and refused keeps the ACL remedy and holds its cause",
    () => {
      const refused = capturedChmodRefusal();
      // The discriminant: a child that ran to completion reports its exit status.
      expect(typeof refused.status).toBe("number");
      failAclStripWith(refused);
      const dest = path.join(dir, "secret");

      const thrown = catchThrown(() =>
        withPlatform("darwin", () => writeFileOwnerOnly(dest, "x")),
      ) as Error;

      expect(thrown.message).toMatch(/^Could not clear extended ACLs on /);
      expect(thrown.message).toContain(dest);
      expect(thrown.message).toContain("ls -le");
      expect(thrown.message).toContain("chmod -N");
      expect(thrown.cause).toBe(refused);
    },
  );

  test.skipIf(process.platform === "win32")(
    "a strip that never ran is reported apart from an ACL that resisted clearing",
    () => {
      const unexecutable = path.join(dir, "not-executable");
      fs.writeFileSync(unexecutable, "", { mode: 0o600 });
      const failures = {
        "missing binary": capturedExecFileFailure(() =>
          childProcess.execFileSync(path.join(dir, "no-such-chmod"), [], {
            stdio: "ignore",
          }),
        ),
        "exec the OS refused": capturedExecFileFailure(() =>
          childProcess.execFileSync(unexecutable, [], { stdio: "ignore" }),
        ),
      };
      // Each arrives with its own errno and no exit status, which is what the
      // refusal reads: the two stay distinguishable to an operator through the
      // cause, without the message having to enumerate them.
      expect(
        new Set(Object.values(failures).map((failure) => failure.code)).size,
      ).toBe(2);

      for (const [label, failure] of Object.entries(failures)) {
        expect(failure.status ?? null).toBeNull();
        expect(failure.signal ?? null).toBeNull();
        failAclStripWith(failure);
        const dest = path.join(dir, `secret-${label.replace(/\s+/g, "-")}`);

        const thrown = catchThrown(() =>
          withPlatform("darwin", () => writeFileOwnerOnly(dest, "x")),
        ) as Error;

        expect(thrown.message).toMatch(
          /^Could not run the extended-ACL strip on /,
        );
        expect(thrown.message).toContain(dest);
        expect(thrown.message).not.toContain("chmod -N");
        expect(thrown.cause).toBe(failure);
        expect(fs.existsSync(dest)).toBe(false);
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "both timeout shapes keep the ACL remedy and leave the write refused",
    () => {
      // The 5 s timeout kills a spawned child; `chmod -N` may already have altered
      // an existing destination's ACL, so this is the case the operator most wants
      // `ls -le` and `chmod -N` for. Node reports the kill in two shapes, both read
      // as a `chmod` that ran: one dies on the signal (a termination signal, no
      // exit status); one ignores `SIGTERM` and exits normally (a status, even `0`,
      // and no signal). A strip that never ran has neither field.
      const shapes = {
        "died on the signal": {
          binary: "/bin/sleep",
          failure: capturedExecFileFailure(() =>
            childProcess.execFileSync("/bin/sleep", ["5"], {
              stdio: "ignore",
              timeout: 50,
            }),
          ),
        },
        "outlived the kill": {
          binary: "/bin/sh",
          failure: capturedExecFileFailure(() =>
            childProcess.execFileSync(
              "/bin/sh",
              ["-c", "trap '' TERM; sleep 1"],
              {
                stdio: "ignore",
                timeout: 100,
              },
            ),
          ),
        },
      };
      expect(shapes["died on the signal"].failure.status ?? null).toBeNull();
      expect(typeof shapes["died on the signal"].failure.signal).toBe("string");
      // The shape the classification turns on: a status of zero is still a status,
      // so a `chmod` that outlasted the kill must not read as one that never ran.
      expect(shapes["outlived the kill"].failure.status).toBe(0);
      expect(shapes["outlived the kill"].failure.signal ?? null).toBeNull();

      for (const [label, { binary, failure }] of Object.entries(shapes)) {
        expect(failure.code).toBe("ETIMEDOUT");
        failAclStripWith(failure);
        const dest = path.join(dir, `secret-${label.replace(/\s+/g, "-")}`);

        const thrown = catchThrown(() =>
          withPlatform("darwin", () => writeFileOwnerOnly(dest, "x")),
        ) as Error;

        expect(thrown.message).toMatch(/^Could not clear extended ACLs on /);
        expect(thrown.message).toContain(dest);
        expect(thrown.message).toContain("ls -le");
        expect(thrown.cause).toBe(failure);
        // A timeout's cause is Node's spawn-failure text, which names the binary
        // and no operand -- so unlike the completed-child refusal below, this
        // route discloses no path beyond the destination the message already
        // names. The binary is the captured failure's own, standing in for
        // `/bin/chmod` on a host whose `chmod` cannot be made to hang.
        expect(sanitizeErrorForDisplay(thrown)).toBe(
          joinErrorCauseChain([
            thrown.message,
            `spawnSync ${binary} ETIMEDOUT`,
          ]),
        );
        // The pointer is about an ACL that may be half-cleared, not about content:
        // the write is refused outright, leaving the destination absent and no
        // temp file behind, the same on-disk state every other refusal leaves.
        expect(fs.existsSync(dest)).toBe(false);
        expect(fs.readdirSync(dir).filter((n) => n.includes(".tmp."))).toEqual(
          [],
        );
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "a working directory removed underfoot refuses rather than raising a bare errno",
    () => {
      // `process.cwd()` throws once the working directory is gone, but only after
      // a `chdir` invalidates Node's cached value -- so the removal has to land
      // after the chdir and before the strip, where the stream writer creates the
      // temp file's folder. The `uv_cwd` assertion proves that window was hit; a
      // still-warm cache would have let the strip run and the cause would be a
      // `chmod` failure instead.
      const gone = path.join(dir, "gone");
      fs.mkdirSync(gone);
      removeAsTempFolderIsCreated(gone);
      const previousCwd = process.cwd();
      let thrown: unknown;
      process.chdir(gone);
      try {
        thrown = catchThrown(() =>
          withPlatform("darwin", () =>
            createOwnerOnlyWriteStream("result.csv"),
          ),
        );
      } finally {
        process.chdir(previousCwd);
      }

      expect((thrown as Error).message).toBe(
        "Could not run the extended-ACL strip on result.csv; no content was written",
      );
      expect((thrown as Error).cause).toBeDefined();
      expect(((thrown as Error).cause as NodeJS.ErrnoException).syscall).toBe(
        "uv_cwd",
      );
    },
  );

  test.skipIf(process.platform === "win32")(
    "the rendered refusal shows the failed command line, temp path included",
    () => {
      // What the operator actually reads: the refusal, then the failure it holds
      // as its `cause` rendered as the display sink's own chain link. That second
      // line is `execFileSync`'s command line, so it discloses the temp path the
      // writer strips -- the destination plus this process's pid -- which is the
      // one operator-visible detail the cause adds beyond the errno.
      const dest = path.join(dir, "secret");
      const temp = `${dest}.tmp.${process.pid}`;
      const refused = capturedChmodRefusal(temp);
      failAclStripWith(refused);

      const thrown = catchThrown(() =>
        withPlatform("darwin", () => writeFileOwnerOnly(dest, "x")),
      );

      expect(sanitizeErrorForDisplay(thrown)).toBe(
        joinErrorCauseChain([
          `Could not clear extended ACLs on ${dest}; inspect them with ` +
            "`ls -le` and clear them manually with `chmod -N`",
          `Command failed: /bin/chmod -h -N ${temp}`,
        ]),
      );
    },
  );
});

// --- Windows ACL narrowing refusal -------------------------------------------

// Put both Windows writers in front of an `icacls` that fails, on any host.
// The failure is what `execFileSync` really throws for a command it cannot
// spawn, captured from the runtime rather than hand-built; only `icacls` is
// answered, so `whoami` still runs for real. The writers reach their own
// narrowing step either way, which is where the refusal under test is raised.
function failIcacls(): void {
  const failure = capturedExecFileFailure(() =>
    childProcess.execFileSync(path.join(dir, "no-such-icacls"), [], {
      stdio: "ignore",
    }),
  );
  execFile.respond = (file) => {
    if (file !== ICACLS) return undefined;
    throw failure;
  };
}

const ACL_REMEDY =
  "; restrict manually to owner-read-only via icacls or File Properties";

// Both writers narrow a temp file and remove it on a refusal, so each states
// that the destination is unchanged.
describe("Windows ACL narrowing refusal", () => {
  test("the credential writer states the destination is unchanged", () => {
    const dest = path.join(dir, "secret");
    writeFileOwnerOnly(dest, "original");
    failIcacls();

    const thrown = catchThrown(() =>
      withPlatform("win32", () => writeFileOwnerOnly(dest, "rotated")),
    ) as Error;

    expect(thrown.message).toBe(
      `Could not restrict ACLs on ${dest}; no content was written and that ` +
        `path is unchanged${ACL_REMEDY}`,
    );
    // The statement against the disk it describes: the file the narrowing
    // failed on was the temp path, so the previous credential still stands.
    expect(fs.readFileSync(dest, "utf8")).toBe("original");
    expect(fs.readdirSync(dir).filter((n) => n.includes(".tmp."))).toEqual([]);
  });

  test("the result-CSV writer states the destination is unchanged", () => {
    const dest = path.join(dir, "result.csv");
    fs.writeFileSync(dest, "previous,result\n");
    failIcacls();

    const thrown = catchThrown(() =>
      withPlatform("win32", () => createOwnerOnlyWriteStream(dest)),
    ) as Error;

    expect(thrown.message).toBe(
      `Could not restrict ACLs on ${dest}; no content was written and that ` +
        `path is unchanged${ACL_REMEDY}`,
    );
    expect(fs.readFileSync(dest, "utf8")).toBe("previous,result\n");
    expect(fs.readdirSync(dir)).toEqual(["result.csv"]);
  });

  test("both refusals name the path and the same manual remedy", () => {
    const secret = path.join(dir, "secret");
    const csv = path.join(dir, "result.csv");
    failIcacls();

    const messages = withPlatform("win32", () => [
      (catchThrown(() => writeFileOwnerOnly(secret, "x")) as Error).message,
      (catchThrown(() => createOwnerOnlyWriteStream(csv)) as Error).message,
    ]);

    expect(messages[0]).toContain(secret);
    expect(messages[1]).toContain(csv);
    for (const message of messages) {
      expect(message.startsWith("Could not restrict ACLs on ")).toBe(true);
      expect(message.endsWith(ACL_REMEDY)).toBe(true);
    }
  });
});

// The Windows route of writeFileInPlace over a file that exists, put beside
// writeFileOwnerOnly's. `icacls` answers success and is recorded; `whoami`
// runs for real.
describe("writeFileInPlace on Windows", () => {
  function icaclsCalls(): string[][] {
    return execFile.commands.filter((c) => c[0] === ICACLS);
  }

  function answerIcacls(): void {
    execFile.commands.length = 0;
    execFile.respond = (file) => (file === ICACLS ? "" : undefined);
  }

  test("narrows its temp file with the arguments writeFileOwnerOnly uses for a new file", () => {
    const dest = path.join(fs.realpathSync(dir), "alcove.yaml");
    answerIcacls();
    withPlatform("win32", () => writeFileOwnerOnly(dest, "new"));
    const forNewFile = icaclsCalls();
    fs.rmSync(dest);

    fs.writeFileSync(dest, "before");
    answerIcacls();
    withPlatform("win32", () => writeFileInPlace(dest, "after"));

    expect(forNewFile.map((call) => call[1])).toEqual([
      tempEntry(dest),
      tempFile(dest, "win32"),
    ]);
    expect(icaclsCalls()).toEqual(forNewFile);
    expect(fs.readFileSync(dest, "utf8")).toBe("after");
    expect(tempLeftovers(dir)).toEqual([]);
  });

  test("refuses as the other writers do when icacls fails, leaving the file and no temp file", () => {
    const dest = path.join(dir, "alcove.yaml");
    fs.writeFileSync(dest, "before");
    failIcacls();

    const thrown = catchThrown(() =>
      withPlatform("win32", () => writeFileInPlace(dest, "after")),
    ) as Error;

    expect(thrown.message).toBe(
      `Could not restrict ACLs on ${fs.realpathSync(dest)}; no content was ` +
        `written and that path is unchanged${ACL_REMEDY}`,
    );
    expect(fs.readFileSync(dest, "utf8")).toBe("before");
    expect(tempLeftovers(dir)).toEqual([]);
  });
});

// --- extended-ACL strip: symlink posture -------------------------------------

// Arm the `execFileSync` recorder declared at the top of this file and hand back
// the (empty) log the writers append to. macOS symlink-and-ACL semantics cannot
// be observed on another host, but which entry each writer aims its strip at is
// a property of the command line, so this pins it anywhere: without it, only a
// macOS host with a planted symlink separates a strip on a link node from one on
// its target.
function recordAclStripCommands(): string[][] {
  execFile.commands.length = 0;
  execFile.stubbed = true;
  return execFile.commands;
}

describe("extended-ACL strip symlink posture", () => {
  test.skipIf(process.platform === "win32")(
    "the temp-file writers strip the temp path without following a symlink",
    async () => {
      // -h keeps the strip on the named entry: the temp path is Alcove's own and
      // a symlink at it is an attacker's, so following one would aim the strip at
      // another file's ACL while the content went to the temp file.
      const commands = recordAclStripCommands();
      const secret = path.join(dir, "secret");
      const cert = path.join(dir, "cert.json");
      const result = path.join(dir, "result.csv");

      const stream = withPlatform("darwin", () => {
        writeFileOwnerOnly(secret, "x");
        writeFileAtomic(cert, "x");
        return createOwnerOnlyWriteStream(result);
      });
      await writeAndClose(stream, "a,b\n1,2\n");

      expect(commands).toEqual([
        ["/bin/chmod", "-h", "-N", tempEntry(secret)],
        ["/bin/chmod", "-h", "-N", tempFile(secret, "darwin")],
        ["/bin/chmod", "-h", "-N", tempEntry(cert)],
        ["/bin/chmod", "-h", "-N", tempEntry(result)],
        ["/bin/chmod", "-h", "-N", tempFile(result, "darwin")],
      ]);
    },
  );

  test.skipIf(process.platform === "win32")(
    "absolutizes a relative dash-leading destination for the chmod operand",
    () => {
      // No `--` separator exists to keep a dash-leading operand out of the option
      // position (see the comment on stripExtendedAcls); absolutizing the operand
      // is what guarantees that instead, on a relative path too.
      const commands = recordAclStripCommands();
      const cwd = process.cwd();
      process.chdir(dir);
      let expected: string;
      try {
        // Built from the working directory the writer itself prefixes, which the
        // kernel reports canonicalized: under a symlinked TMPDIR (macOS's
        // /var -> /private/var) it is not the mkdtemp path this test holds.
        expected = tempEntry(`${process.cwd()}/-dashed-secret`);
        withPlatform("darwin", () => {
          writeFileOwnerOnly("-dashed-secret", "x");
        });
      } finally {
        process.chdir(cwd);
      }

      const operands = commands.map((command) => command.at(-1));
      expect(operands).toEqual([expected, `${expected}/alcove.tmp`]);
      expect(expected.startsWith("/")).toBe(true);
    },
  );

  test.skipIf(process.platform === "win32")(
    "a working directory of `/` leaves the operand one leading separator",
    () => {
      // The root is the one working directory that already ends in a separator, so
      // the plain prefix would emit `//name` -- a leading `//` POSIX leaves to the
      // implementation. The prefix drops the root's own separator instead, and
      // nothing else about the operand changes: the rest of the path is still the
      // writer's own bytes.
      const commands = recordAclStripCommands();
      // Relative to the root, so the kernel resolves it back into this test's
      // directory while the writer sees a path it has to absolutize.
      const relative = `${path.relative("/", dir)}/rooted-secret`;
      const cwd = process.cwd();
      process.chdir("/");
      try {
        withPlatform("darwin", () => writeFileOwnerOnly(relative, "x"));
      } finally {
        process.chdir(cwd);
      }

      expect(commands).toEqual([
        ["/bin/chmod", "-h", "-N", tempEntry(`/${relative}`)],
        ["/bin/chmod", "-h", "-N", tempFile(`/${relative}`, "darwin")],
      ]);
      expect(fs.readFileSync(path.join(dir, "rooted-secret"), "utf8")).toBe(
        "x",
      );
    },
  );

  test.skipIf(process.platform === "win32")(
    "an absolute destination strips with the working directory removed",
    async () => {
      // An absolute path is already the operand, so nothing about it needs the
      // working directory -- and a strip that reached for one anyway would refuse
      // every write on a host whose working directory has been removed, since
      // `process.cwd()` throws there once a `chdir` has invalidated Node's cached
      // value. The removal lands as the temp file's folder is created, before
      // either strip -- the same window the relative-path refusal above is driven
      // through, so the two differ only in whether the path needed a prefix.
      const commands = recordAclStripCommands();
      const gone = path.join(dir, "gone");
      fs.mkdirSync(gone);
      const dest = path.join(dir, "result.csv");
      removeAsTempFolderIsCreated(gone);
      const previousCwd = process.cwd();
      let stream: fs.WriteStream;
      process.chdir(gone);
      try {
        stream = withPlatform("darwin", () => createOwnerOnlyWriteStream(dest));
      } finally {
        process.chdir(previousCwd);
      }

      expect(commands).toEqual([
        ["/bin/chmod", "-h", "-N", tempEntry(dest)],
        ["/bin/chmod", "-h", "-N", tempFile(dest, "darwin")],
      ]);
      await writeAndClose(stream, "a,b\n1,2\n");
      expect(fs.readFileSync(dest, "utf8")).toBe("a,b\n1,2\n");
    },
  );

  test.skipIf(process.platform === "win32")(
    "an operand keeps a `..` segment that only the kernel can resolve",
    async () => {
      // `out/link` is a symlink to a sibling directory, so `out/link/../x` names
      // dir/x to the kernel and dir/out/x to any lexical collapse of the `..`.
      // Each writer's own open takes the kernel's answer, so its strip has to aim
      // at the same file: the operand holds the `link/..` segment verbatim rather
      // than being normalized or realpath'd on the way to chmod.
      const commands = recordAclStripCommands();
      fs.mkdirSync(path.join(dir, "out"));
      fs.mkdirSync(path.join(dir, "elsewhere"));
      fs.symlinkSync(
        path.join(dir, "elsewhere"),
        path.join(dir, "out", "link"),
      );
      const streamed = `${dir}/out/link/../result.csv`;
      const secret = `${dir}/out/link/../secret`;

      const stream = withPlatform("darwin", () =>
        createOwnerOnlyWriteStream(streamed),
      );
      await writeAndClose(stream, "a,b\n1,2\n");
      withPlatform("darwin", () => writeFileOwnerOnly(secret, "x"));

      expect(commands).toEqual([
        ["/bin/chmod", "-h", "-N", tempEntry(streamed)],
        ["/bin/chmod", "-h", "-N", tempFile(streamed, "darwin")],
        ["/bin/chmod", "-h", "-N", tempEntry(secret)],
        ["/bin/chmod", "-h", "-N", tempFile(secret, "darwin")],
      ]);
      // Both writes landed where the kernel resolves their paths, and nothing
      // landed at the lexically collapsed one.
      expect(fs.readFileSync(path.join(dir, "result.csv"), "utf8")).toBe(
        "a,b\n1,2\n",
      );
      expect(fs.readFileSync(path.join(dir, "secret"), "utf8")).toBe("x");
      expect(fs.readdirSync(path.join(dir, "out"))).toEqual(["link"]);
    },
  );
});

// --- the folder a temp file is created in ------------------------------------

// The narrowing commands are answered and recorded, so these show the order of
// the steps and what is left on disk. What the access lists then are is for the
// macOS and Windows describes of this file, on those hosts.
describe.skipIf(process.platform === "win32").each(["darwin", "win32"])(
  "the temp file's folder on %s",
  (platform) => {
    const isMac = platform === "darwin";

    /** The commands that narrow `dest`'s temp folder and then its file. */
    function narrowing(dest: string): string[][] {
      const command = (target: string, rights: string) =>
        isMac
          ? ["/bin/chmod", "-h", "-N", target]
          : [
              ICACLS,
              target,
              "/inheritance:r",
              "/grant:r",
              expect.stringMatching(new RegExp(`^\\S+:${rights}$`)) as string,
            ];
      return [
        command(tempEntry(dest), "\\(OI\\)\\(M\\)"),
        command(tempFile(dest, platform), "\\(M\\)"),
      ];
    }

    /** Answer and record the narrowing commands, throwing for one on a path
     * that ends in `failsOn`. */
    function answerNarrowing(failsOn?: string): () => string[][] {
      execFile.commands.length = 0;
      execFile.respond = (file, args) => {
        if (file !== ICACLS && file !== "/bin/chmod") return undefined;
        const target = file === ICACLS ? args[0] : args.at(-1);
        if (failsOn !== undefined && target?.endsWith(failsOn))
          throw Object.assign(new Error("refused"), { status: 1 });
        return "";
      };
      return () => execFile.commands.filter(([file]) => file !== WHOAMI);
    }

    const finish = (stream: fs.WriteStream) => writeAndClose(stream, "new");

    /** Each writer, as a write of "new" to `dest` under `platform`. */
    const writers: Array<[string, (dest: string) => Promise<void> | void]> = [
      [
        "writeFileOwnerOnly",
        (dest) => withPlatform(platform, () => writeFileOwnerOnly(dest, "new")),
      ],
      [
        "an exclusive writeFileOwnerOnly",
        (dest) => {
          fs.rmSync(dest, { force: true });
          withPlatform(platform, () =>
            writeFileOwnerOnly(dest, "new", { exclusive: true }),
          );
        },
      ],
      [
        "rewriteFileOwnerOnly",
        (dest) =>
          withPlatform(platform, () => rewriteFileOwnerOnly(dest, "new")),
      ],
      [
        "writeFileInPlace",
        (dest) => withPlatform(platform, () => writeFileInPlace(dest, "new")),
      ],
      [
        "createOwnerOnlyWriteStream",
        (dest) =>
          finish(
            withPlatform(platform, () => createOwnerOnlyWriteStream(dest)),
          ),
      ],
    ];

    /** A file that exists, by its real path, which the rewriters name. */
    function existing(): string {
      const dest = path.join(fs.realpathSync(dir), "dest");
      fs.writeFileSync(dest, "old", { mode: 0o600 });
      return dest;
    }

    test.each(writers)(
      "%s narrows the folder, then creates the file in it, and leaves neither",
      async (_name, write) => {
        const dest = existing();
        const commands = answerNarrowing();
        const atCreate: unknown[] = [];
        const realOpen = fs.openSync;
        vi.spyOn(fs, "openSync").mockImplementation(
          (...args: Parameters<typeof fs.openSync>) => {
            if (typeof args[1] === "number")
              atCreate.push({
                file: args[0],
                folderMode: fs.statSync(tempEntry(dest)).mode & 0o777,
                inFolder: fs.readdirSync(tempEntry(dest)),
                commands: commands().length,
              });
            return realOpen(...args);
          },
        );

        await write(dest);

        expect(atCreate).toEqual([
          {
            file: tempFile(dest, platform),
            folderMode: 0o700,
            inFolder: [],
            commands: 1,
          },
        ]);
        expect(commands()).toEqual(narrowing(dest));
        expect(fs.readFileSync(dest, "utf8")).toBe("new");
        expect(fs.readdirSync(dir)).toEqual(["dest"]);
      },
    );

    test.each(writers)(
      "%s replaces what an interrupted run with the same process id left",
      async (_name, write) => {
        const dest = existing();
        answerNarrowing();
        const leftovers: Array<() => void> = [
          () => {
            fs.mkdirSync(tempEntry(dest));
            fs.writeFileSync(tempFile(dest, platform), "part of it");
          },
          () => fs.mkdirSync(tempEntry(dest)),
          () => fs.writeFileSync(tempEntry(dest), "part of it"),
        ];
        for (const leave of leftovers) {
          leave();
          await write(dest);
          expect(fs.readFileSync(dest, "utf8")).toBe("new");
          expect(fs.readdirSync(dir)).toEqual(["dest"]);
        }
      },
    );

    test.each(writers)(
      "%s follows no link where its folder or file would be",
      async (_name, write) => {
        const dest = existing();
        answerNarrowing();
        const elsewhere = path.join(dir, "elsewhere");
        fs.mkdirSync(elsewhere);
        const other = path.join(elsewhere, "alcove.tmp");
        fs.writeFileSync(other, "another program's");

        fs.symlinkSync(elsewhere, tempEntry(dest));
        await write(dest);
        fs.mkdirSync(tempEntry(dest));
        fs.symlinkSync(other, tempFile(dest, platform));
        await write(dest);

        expect(fs.readFileSync(other, "utf8")).toBe("another program's");
        expect(fs.readFileSync(dest, "utf8")).toBe("new");
        expect(fs.readdirSync(dir).sort()).toEqual(["dest", "elsewhere"]);
      },
    );

    test("a link put at the folder's name after the leftover's removal refuses the write", () => {
      const dest = existing();
      const commands = answerNarrowing();
      const elsewhere = path.join(dir, "elsewhere");
      fs.mkdirSync(elsewhere);
      plantSymlinkInCreateWindow(tempEntry(dest), elsewhere);

      withPlatform(platform, () =>
        expect(() => writeFileOwnerOnly(dest, "new")).toThrow("EEXIST"),
      );

      expect(commands()).toEqual([]);
      expect(fs.readFileSync(dest, "utf8")).toBe("old");
      expect(fs.readdirSync(elsewhere)).toEqual([]);
      expect(fs.readdirSync(dir).sort()).toEqual(["dest", "elsewhere"]);
    });

    test("a folder at the name that holds another file refuses the write and keeps that file", () => {
      const dest = existing();
      answerNarrowing();
      fs.mkdirSync(tempEntry(dest));
      const other = path.join(tempEntry(dest), "another program's");
      fs.writeFileSync(other, "kept");

      withPlatform(platform, () => {
        expect(() => writeFileOwnerOnly(dest, "new")).toThrow("ENOTEMPTY");
        expect(() => createOwnerOnlyWriteStream(dest)).toThrow("ENOTEMPTY");
      });

      expect(fs.readFileSync(other, "utf8")).toBe("kept");
      expect(fs.readFileSync(dest, "utf8")).toBe("old");
    });

    test.each([
      ["folder", `.tmp.${process.pid}`, 1],
      ["file", "alcove.tmp", 2],
    ])(
      "a %s that cannot be narrowed refuses the write and leaves nothing",
      (_what, failsOn, commandCount) => {
        const dest = existing();
        const refusal = isMac
          ? `Could not clear extended ACLs on ${dest}`
          : `Could not restrict ACLs on ${dest}; no content was written`;
        for (const write of [
          () => writeFileOwnerOnly(dest, "new"),
          () => writeFileOwnerOnly(dest, "new", { exclusive: true }),
          () => writeFileInPlace(dest, "new"),
          () => createOwnerOnlyWriteStream(dest),
        ]) {
          const commands = answerNarrowing(failsOn);
          withPlatform(platform, () => expect(write).toThrow(refusal));
          expect(commands()).toHaveLength(commandCount);
          expect(fs.readFileSync(dest, "utf8")).toBe("old");
          expect(fs.readdirSync(dir)).toEqual(["dest"]);
        }
      },
    );

    test("a folder or file that cannot be created refuses the write and leaves nothing", () => {
      const dest = existing();
      answerNarrowing();
      const refuse = (call: string) => () => {
        throw Object.assign(new Error(`ENOSPC: ${call}`), { code: "ENOSPC" });
      };
      for (const call of ["mkdirSync", "openSync"] as const) {
        const realMkdir = fs.mkdirSync;
        const spy =
          call === "openSync"
            ? vi.spyOn(fs, "openSync").mockImplementation(refuse(call))
            : vi
                .spyOn(fs, "mkdirSync")
                .mockImplementation(((
                  target: string,
                  options: fs.MakeDirectoryOptions,
                ) =>
                  target === tempEntry(dest)
                    ? refuse(call)()
                    : realMkdir(target, options)) as typeof fs.mkdirSync);
        withPlatform(platform, () => {
          expect(() => writeFileOwnerOnly(dest, "new")).toThrow("ENOSPC");
          expect(() => createOwnerOnlyWriteStream(dest)).toThrow("ENOSPC");
        });
        spy.mockRestore();
        expect(fs.readdirSync(dir)).toEqual(["dest"]);
      }
    });

    test("an exclusive write refuses a file that exists, and a volume without hard links, leaving no folder", () => {
      const dest = existing();
      answerNarrowing();
      const write = () =>
        withPlatform(platform, () =>
          writeFileOwnerOnly(dest, "new", { exclusive: true }),
        );
      expect(write).toThrow(FileExistsError);
      expect(fs.readFileSync(dest, "utf8")).toBe("old");
      expect(fs.readdirSync(dir)).toEqual(["dest"]);

      fs.rmSync(dest);
      vi.spyOn(fs, "linkSync").mockImplementation(() => {
        throw Object.assign(new Error("ENOTSUP: link"), { code: "ENOTSUP" });
      });
      expect(write).toThrow("ENOTSUP");
      expect(fs.readdirSync(dir)).toEqual([]);
    });

    test.each([false, true])(
      "the file is flushed before it is moved, and the emptied folder goes before the directory's flush (exclusive %s)",
      (exclusive) => {
        const dest = path.join(dir, "dest");
        answerNarrowing();
        const events = recordDurabilitySyncs();
        const realRmdir = fs.rmdirSync;
        vi.spyOn(fs, "rmdirSync").mockImplementation((target) => {
          events.push(`rmdir:${String(target)}`);
          realRmdir(target);
        });

        withPlatform(platform, () =>
          writeFileOwnerOnly(dest, "new", { exclusive }),
        );

        expect(events).toEqual([
          `fsync:${tempFile(dest, platform)}`,
          exclusive ? "link" : "rename",
          `rmdir:${tempEntry(dest)}`,
          // Windows has no flush of a directory.
          ...(isMac ? [`fsync:${dir}`] : []),
        ]);
      },
    );

    test("removeOpenTempFiles removes an open stream's folder, and names one it could not remove", async () => {
      const open = path.join(dir, "open.csv");
      const shared = path.join(dir, "shared.csv");
      const notOpen = path.join(dir, "not-open.csv");
      answerNarrowing();
      const streams = withPlatform(platform, () =>
        [open, shared].map((dest) => createOwnerOnlyWriteStream(dest)),
      );
      for (const stream of streams) stream.on("error", () => {});
      const other = path.join(tempEntry(shared), "another program's");
      fs.writeFileSync(other, "kept");
      fs.mkdirSync(tempEntry(notOpen));
      fs.writeFileSync(tempFile(notOpen, platform), "another run's");

      expect(removeOpenTempFiles()).toEqual([
        { path: tempEntry(open), outcome: "removed" },
        { path: tempEntry(shared), outcome: "failed" },
      ]);

      expect(fs.readdirSync(dir).sort()).toEqual(
        [tempEntry(notOpen), tempEntry(shared)]
          .map((entry) => path.basename(entry))
          .sort(),
      );
      expect(fs.readdirSync(tempEntry(shared))).toEqual(["another program's"]);
      expect(fs.readFileSync(tempFile(notOpen, platform), "utf8")).toBe(
        "another run's",
      );
      for (const stream of streams)
        await new Promise<void>((resolve) => {
          stream.on("close", () => resolve());
          stream.destroy();
        });
    });
  },
);

test.skipIf(process.platform !== "linux")(
  "on Linux the temp file is created beside its destination, with no folder and no command",
  async () => {
    const dest = path.join(dir, "dest");
    execFile.commands.length = 0;
    const calls: string[] = [];
    for (const name of [
      "mkdirSync",
      "rmdirSync",
      "lstatSync",
      "unlinkSync",
      "openSync",
      "renameSync",
      "linkSync",
    ] as const) {
      const real = fs[name] as (...args: unknown[]) => unknown;
      vi.spyOn(fs, name).mockImplementation(((...args: unknown[]) => {
        calls.push(`${name} ${path.basename(String(args[0]))}`);
        return real(...args);
      }) as never);
    }
    const temp = path.basename(tempEntry(dest));
    const parent = path.basename(dir);

    writeFileOwnerOnly(dest, "x");
    expect(calls.splice(0)).toEqual([
      `mkdirSync ${parent}`,
      `unlinkSync ${temp}`,
      `openSync ${temp}`,
      `renameSync ${temp}`,
      `openSync ${parent}`,
    ]);

    await writeAndClose(createOwnerOnlyWriteStream(dest), "a,b\n");
    expect(calls.splice(0)).toEqual([
      `unlinkSync ${temp}`,
      `openSync ${temp}`,
      `renameSync ${temp}`,
      `openSync ${parent}`,
    ]);

    fs.rmSync(dest);
    calls.length = 0;
    writeFileOwnerOnly(dest, "x", { exclusive: true });
    expect(calls).toEqual([
      `mkdirSync ${parent}`,
      `unlinkSync ${temp}`,
      `openSync ${temp}`,
      `linkSync ${temp}`,
      `unlinkSync ${temp}`,
      `openSync ${parent}`,
    ]);
    expect(execFile.commands).toEqual([]);
  },
);

// --- Windows access-list check: tier selection -------------------------------

// The SIDs and rights the PowerShell tier reads. SYSTEM and Administrators are
// the two the check exempts; Guests stands for any other principal.
const OWNER_SID = "S-1-5-21-1111111111-2222222222-3333333333-1001";
const GUESTS_SID = "S-1-5-32-546";
const SYSTEM_SID = "S-1-5-18";
const ADMINISTRATORS_SID = "S-1-5-32-544";
const READ_RIGHTS = 1179785; // FileSystemRights.Read
const FULL_CONTROL_RIGHTS = 2032127;
const ALLOW = 0;
const DENY = 1;

// The line the PowerShell tier prints: the current user's SID, then one
// `sid;rights;type` field per access rule.
function aclListing(rules: [string, number, number][]): string {
  return [OWNER_SID, ...rules.map((rule) => rule.join(";"))].join("|");
}

// What each command the win32 route runs answers with: output it prints, or an
// error to stand for one that cannot be spawned. `whoami` is left to the real
// command unless a failure is asked for.
interface AclReplies {
  powershell: string | Error;
  icacls?: string | Error;
  whoami?: string | Error;
}

// Arm the recorder so the win32 route's commands answer per `replies` instead
// of running.
function answerAclCommands(replies: AclReplies): void {
  const answer = (reply: string | Error): string => {
    if (reply instanceof Error) throw reply;
    return reply;
  };
  execFile.commands.length = 0;
  execFile.respond = (file) => {
    if (file === POWERSHELL) return answer(replies.powershell);
    if (file === ICACLS) return answer(replies.icacls ?? "");
    if (file === WHOAMI && replies.whoami !== undefined)
      return answer(replies.whoami);
    return undefined;
  };
}

// Collect what `logger` warns, as one string per call.
function captureWarnings(logger: ReturnType<typeof getLogger>): string[] {
  const warnings: string[] = [];
  vi.spyOn(logger, "warn").mockImplementation((...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  });
  return warnings;
}

// Drive the win32 route of `warnIfFileOverPermissive` on any host. Returns the
// command lines the check ran and the warnings it emitted.
function runWindowsAclCheck(replies: AclReplies): {
  commands: string[];
  warnings: string[];
} {
  answerAclCommands(replies);
  const warnings = captureWarnings(getLogger("file-utils"));
  withPlatform("win32", () =>
    warnIfFileOverPermissive(path.join(dir, "secret"), "shared secret"),
  );
  return { commands: execFile.commands.map((c) => c[0]), warnings };
}

// The same, against a freshly imported copy of the module. The CLI memoizes
// `whoami` for the process once it succeeds, so on a host that has already run
// it -- a real Windows run of the writers above -- a stub that throws would
// never be consulted. The fresh copy has yet to run it. The library is imported
// first so the spy lands on the same copy of the logger the fresh module will
// load.
async function runWindowsAclCheckFresh(
  replies: AclReplies,
  keyFilePath: string = path.join(dir, "secret"),
): Promise<{ commands: string[]; warnings: string[] }> {
  vi.resetModules();
  const { getLogger: freshGetLogger } =
    await import("@alcove/untrusted-text/logger");
  const warnings = captureWarnings(freshGetLogger("file-utils"));
  const fresh = await import("@alcove/party-files/fileUtils");
  answerAclCommands(replies);
  withPlatform("win32", () =>
    fresh.warnIfFileOverPermissive(keyFilePath, "shared secret"),
  );
  return { commands: execFile.commands.map((c) => c[0]), warnings };
}

const UNSPAWNABLE = new Error("spawn ENOENT");

// The layout `icacls <path>` prints, taken from a windows-latest run: the first
// entry sits beside the echoed path, the rest are aligned under it, and a blank
// line then a summary line whose wording is locale-dependent close the listing.
// icacls prints backslash separators whatever the caller passed, which is what
// the parser normalizes the path it compares against.
function icaclsListing(
  entries: string[],
  forPath: string = path.join(dir, "secret"),
): string {
  const echoed = forPath.replace(/\//g, "\\");
  const [first, ...rest] = entries;
  const indent = " ".repeat(echoed.length + 1);
  return (
    [`${echoed} ${first}`, ...rest.map((entry) => indent + entry)].join(
      "\r\n",
    ) + "\r\n\r\nSuccessfully processed 1 files; Failed processing 0 files\r\n"
  );
}

// Entries from that same run, verbatim. A file created inside a directory
// holding an inheritable grant listed these four and nothing else: every
// principal on it, the foreign one included, reaches it by inheritance.
const INHERITED_ENTRIES = [
  "BUILTIN\\Guests:(I)(R)",
  "BUILTIN\\Administrators:(I)(F)",
  "NT AUTHORITY\\SYSTEM:(I)(F)",
  "BUILTIN\\Users:(I)(RX)",
];
// The entry `icacls <path> /grant 'Users:(R)'` added, and the one
// `/deny 'Guests:(R)'` added, as that run printed them.
const EXPLICIT_FOREIGN_ENTRY = "BUILTIN\\Users:(R)";
const EXPLICIT_DENY_ENTRY = "BUILTIN\\Guests:(DENY)(R)";
// The rights that run printed for the current user after the owner-only
// narrowing (`/inheritance:r /grant:r`), beside a stand-in for the
// domain-qualified name it printed them against.
const OWNER_RIGHTS = "(M)";
const STUB_OWNER = "RUNNERVM\\runneradmin";

describe("Windows access-list check tiers", () => {
  test.each(["'", "\u2018", "\u2019", "\u201A", "\u201B"])(
    "the PowerShell listing doubles %s in the path",
    (quote) => {
      answerAclCommands({
        powershell: aclListing([[OWNER_SID, FULL_CONTROL_RIGHTS, ALLOW]]),
      });
      withPlatform("win32", () =>
        warnIfFileOverPermissive(
          `C:\\Sam${quote}s files\\secret`,
          "shared secret",
        ),
      );

      expect(execFile.commands).toHaveLength(1);
      expect(execFile.commands[0]?.at(-1)).toContain(
        `[System.IO.FileInfo]::new('C:\\Sam${quote}${quote}s files\\secret')`,
      );
    },
  );

  test("a listing that exits non-zero falls through to icacls", () => {
    const { commands, warnings } = runWindowsAclCheck({
      powershell: new Error("Command failed: powershell"),
    });

    expect(commands).toContain(ICACLS);
    // The icacls reply defaults to no output, which is itself a failed read.
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("Could not read the access list");
  });

  test("a listing that prints nothing falls through to icacls", () => {
    const { commands } = runWindowsAclCheck({ powershell: "" });

    expect(commands).toContain(ICACLS);
  });

  test("a malformed listing falls through to icacls", () => {
    const { commands } = runWindowsAclCheck({ powershell: "garbage|morejunk" });

    expect(commands).toContain(ICACLS);
  });

  test("a listing holding no rule falls through to icacls", () => {
    const { commands, warnings } = runWindowsAclCheck({
      powershell: `${OWNER_SID}|`,
    });

    expect(commands).toContain(ICACLS);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("Could not read the access list");
  });

  test("a listing whose own identity is not a SID falls through to icacls", () => {
    // Every rule is well formed, so entry-by-entry the file is owner-only
    // -- against an identity the listing did not in fact state.
    const { commands } = runWindowsAclCheck({
      powershell: `PS C:\\>|${OWNER_SID};${FULL_CONTROL_RIGHTS};${ALLOW}`,
    });

    expect(commands).toContain(ICACLS);
  });

  test("a listing whose principal is not a SID falls through to icacls", () => {
    const { commands } = runWindowsAclCheck({
      powershell: `${OWNER_SID}|BUILTIN\\Guests;${READ_RIGHTS};${ALLOW}`,
    });

    expect(commands).toContain(ICACLS);
  });

  test("a malformed field after a well-formed one fails the whole listing", () => {
    // Read entry by entry, the Guests grant here would warn and the check would
    // never reach icacls; taken whole, the trailing junk makes it a failed read.
    const { commands, warnings } = runWindowsAclCheck({
      powershell:
        aclListing([
          [OWNER_SID, FULL_CONTROL_RIGHTS, ALLOW],
          [GUESTS_SID, READ_RIGHTS, ALLOW],
        ]) + "|garbage",
    });

    expect(commands).toContain(ICACLS);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("Could not read the access list");
  });

  test("icacls output holding no entry line is a failed read", () => {
    const { warnings } = runWindowsAclCheck({
      powershell: UNSPAWNABLE,
      icacls: "Successfully processed 1 files; Failed processing 0 files\n",
    });

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("Could not read the access list");
    expect(warnings[0]).toContain("no recognizable entry");
  });

  test("an explicit entry for another principal warns", () => {
    const { warnings } = runWindowsAclCheck({
      powershell: UNSPAWNABLE,
      icacls: icaclsListing([EXPLICIT_FOREIGN_ENTRY, ...INHERITED_ENTRIES]),
    });

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("granting access to other users");
  });

  test("the owner's own explicit entry alone draws no warning", async () => {
    const { warnings } = await runWindowsAclCheckFresh({
      powershell: UNSPAWNABLE,
      icacls: icaclsListing([`${STUB_OWNER}:${OWNER_RIGHTS}`]),
      whoami: STUB_OWNER,
    });

    expect(warnings).toEqual([]);
  });

  test("a listing of inherited entries alone is reported unchecked", () => {
    // The tier inspects explicit entries, so this listing -- which is what a
    // file inheriting every one of its entries prints, a foreign grant among
    // them -- examines nothing and must not pass as owner-only.
    const { warnings } = runWindowsAclCheck({
      powershell: UNSPAWNABLE,
      icacls: icaclsListing(INHERITED_ENTRIES),
    });

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("could not be checked");
    expect(warnings[0]).toContain("inherited or a deny entry");
    expect(warnings[0]).toContain("icacls");
  });

  test("a listing whose only explicit entry denies is reported unchecked", () => {
    const { warnings } = runWindowsAclCheck({
      powershell: UNSPAWNABLE,
      icacls: icaclsListing([EXPLICIT_DENY_ENTRY, ...INHERITED_ENTRIES]),
    });

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("could not be checked");
  });

  test("a whoami failure says the current user could not be determined", async () => {
    const { commands, warnings } = await runWindowsAclCheckFresh({
      powershell: UNSPAWNABLE,
      icacls: icaclsListing([EXPLICIT_FOREIGN_ENTRY, ...INHERITED_ENTRIES]),
      whoami: new Error("spawn ENOENT"),
    });

    // The stub is only reached while the memoized value is unset; a run that
    // never spawned whoami would be asserting nothing.
    expect(commands).toContain(WHOAMI);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("Could not determine the current user");
    expect(warnings[0]).toContain("spawn ENOENT");
    expect(warnings[0]).not.toContain("Could not read the access list");
  });

  test("neither tier able to run warns that the access list was not read", () => {
    const { warnings } = runWindowsAclCheck({
      powershell: UNSPAWNABLE,
      icacls: UNSPAWNABLE,
    });

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("Could not read the access list");
    expect(warnings[0]).toContain("icacls");
  });

  test("a grant to another principal warns without consulting icacls", () => {
    const { commands, warnings } = runWindowsAclCheck({
      powershell: aclListing([
        [OWNER_SID, FULL_CONTROL_RIGHTS, ALLOW],
        [GUESTS_SID, READ_RIGHTS, ALLOW],
      ]),
    });

    expect(commands).toEqual([POWERSHELL]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("granting read access to other users");
  });

  test("the owner plus the exempt system SIDs draws no warning", () => {
    const { commands, warnings } = runWindowsAclCheck({
      powershell: aclListing([
        [OWNER_SID, FULL_CONTROL_RIGHTS, ALLOW],
        [SYSTEM_SID, FULL_CONTROL_RIGHTS, ALLOW],
        [ADMINISTRATORS_SID, FULL_CONTROL_RIGHTS, ALLOW],
      ]),
    });

    expect(commands).toEqual([POWERSHELL]);
    expect(warnings).toEqual([]);
  });

  test("a listing of deny entries alone is reported unchecked", () => {
    const { commands, warnings } = runWindowsAclCheck({
      powershell: aclListing([
        [OWNER_SID, FULL_CONTROL_RIGHTS, DENY],
        [GUESTS_SID, READ_RIGHTS, DENY],
      ]),
    });

    expect(commands).toEqual([POWERSHELL]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("could not be checked");
    expect(warnings[0]).toContain("deny entry");
  });

  test("a deny entry for another principal draws no warning", () => {
    const { commands, warnings } = runWindowsAclCheck({
      powershell: aclListing([
        [OWNER_SID, FULL_CONTROL_RIGHTS, ALLOW],
        [GUESTS_SID, READ_RIGHTS, DENY],
      ]),
    });

    expect(commands).toEqual([POWERSHELL]);
    expect(warnings).toEqual([]);
  });
});

// --- Windows owner-only ACL --------------------------------------------------

describe.skipIf(process.platform !== "win32")("Windows owner-only ACL", () => {
  // O_TRUNC without O_CREAT asks for the TRUNCATE_EXISTING disposition, which
  // this platform rejects, so an ACL-narrowed file cannot be reopened with a
  // truncating open. Should a Node release start accepting it, this goes red
  // and the branch's comment is the thing to revisit.
  test("reopening an existing file with O_TRUNC and no O_CREAT fails", () => {
    const p = path.join(dir, "reopened");
    fs.writeFileSync(p, "");
    let code: string | undefined;
    try {
      fs.closeSync(
        fs.openSync(p, fs.constants.O_WRONLY | fs.constants.O_TRUNC),
      );
    } catch (e) {
      code = (e as NodeJS.ErrnoException).code;
    }
    expect(code).toBe("EINVAL");
  });

  test("each owner-only writer grants Modify to the current user only", async () => {
    const owner = currentWindowsUser();

    const secret = path.join(dir, "secret");
    writeFileOwnerOnly(secret, "x");
    expect(fs.readFileSync(secret, "utf8")).toBe("x");
    expect(isOwnerOnly(secret, owner)).toBe(true);
    // Modify, the level the writers grant, and not Full control.
    expect(ownerRights(secret, owner)).toEqual(["(M)"]);

    const streamed = path.join(dir, "streamed.csv");
    await writeAndClose(createOwnerOnlyWriteStream(streamed), "a,b\n1,2\n");
    expect(isOwnerOnly(streamed, owner)).toBe(true);
    expect(ownerRights(streamed, owner)).toEqual(["(M)"]);
  });

  test("each writer's temp file has no other account's entry as it is created", async () => {
    const owner = currentWindowsUser();
    const parent = path.join(dir, "inheriting");
    fs.mkdirSync(parent);
    // BUILTIN\Users, by SID.
    childProcess.execFileSync(
      "icacls",
      [parent, "/grant", "*S-1-5-32-545:(OI)(CI)R"],
      { stdio: "ignore" },
    );
    const created = recordAtCreate((file) => otherPrincipals(file, owner));
    fs.closeSync(fs.openSync(path.join(parent, "control"), "wx"));
    expect(created.splice(0)).toEqual([
      expect.stringMatching(/Users/i) as string,
    ]);

    const secret = path.join(parent, "secret");
    const once = path.join(parent, "once");
    const streamed = path.join(parent, "result.csv");
    writeFileOwnerOnly(secret, "x");
    writeFileOwnerOnly(once, "x", { exclusive: true });
    rewriteFileOwnerOnly(secret, "y");
    writeFileInPlace(secret, "z");
    await writeAndClose(createOwnerOnlyWriteStream(streamed), "a,b\n");

    expect(created).toEqual(["", "", "", "", ""]);
    for (const file of [secret, once, streamed]) {
      expect(isOwnerOnly(file, owner), JSON.stringify(readAcl(file))).toBe(
        true,
      );
      expect(ownerRights(file, owner)).toEqual(["(M)"]);
    }
    expect(tempLeftovers(parent)).toEqual([]);
  });

  test("rewriteFileOwnerOnly leaves a file holding a foreign grant owner-only", () => {
    const owner = currentWindowsUser();
    const p = path.join(dir, "secret");
    fs.writeFileSync(p, "before");
    childProcess.execFileSync("icacls", [p, "/grant", "Guests:(R)"], {
      stdio: "ignore",
    });
    rewriteFileOwnerOnly(p, "after");
    expect(fs.readFileSync(p, "utf8")).toBe("after");
    expect(isOwnerOnly(p, owner)).toBe(true);
  });

  test("createOwnerOnlyWriteStream overwrite drops a foreign explicit ACE", async () => {
    const owner = currentWindowsUser();
    const p = path.join(dir, "result.csv");

    // Seed a pre-existing file holding a foreign principal's explicit
    // (non-inherited) grant, the ACE an in-place narrow would miss.
    fs.writeFileSync(p, "stale\n");
    childProcess.execFileSync("icacls", [p, "/grant", "Guests:(R)"], {
      stdio: "ignore",
    });
    expect(
      readAcl(p).some((a) => a.principal.toLowerCase().includes("guests")),
    ).toBe(true);

    await writeAndClose(createOwnerOnlyWriteStream(p), "fresh\n");

    // The fresh-inode recreation must have dropped the Guests ACE.
    expect(
      readAcl(p).some((a) => a.principal.toLowerCase().includes("guests")),
    ).toBe(false);
    expect(isOwnerOnly(p, owner)).toBe(true);
  });

  test("the load-time check warns on a loosened ACL and stays quiet on an owner-only file", () => {
    const p = path.join(dir, "secret");
    writeFileOwnerOnly(p, "x");

    const log = getLogger("file-utils");
    const warn = vi.spyOn(log, "warn").mockImplementation(() => {});

    // A correctly-narrowed file must not warn.
    warnIfFileOverPermissive(p, "shared secret");
    expect(warn).not.toHaveBeenCalled();

    // Grant a foreign principal read, defeating owner-only; the next load warns.
    childProcess.execFileSync("icacls", [p, "/grant", "Guests:(R)"], {
      stdio: "ignore",
    });
    // The grant is the test's own setup, asserted so a platform that refuses
    // it on an already-narrowed file reports that rather than an absent
    // warning about a file still correctly narrowed.
    const loosened = readAcl(p);
    expect(
      loosened.some((ace) => ace.principal.toLowerCase().includes("guests")),
      `access list after the grant: ${JSON.stringify(loosened)}`,
    ).toBe(true);
    warnIfFileOverPermissive(p, "shared secret");
    expect(
      warn,
      `access list the check read: ${JSON.stringify(loosened)}`,
    ).toHaveBeenCalled();
  });

  test("a file inheriting a foreign grant is reported unchecked by icacls", () => {
    const parent = path.join(dir, "inheriting");
    fs.mkdirSync(parent);
    // The Guests group by SID (S-1-5-32-546), since icacls resolves the display
    // name of a built-in principal per locale. (OI)(CI) makes the grant
    // inheritable, so the file created below receives it as an inherited entry.
    childProcess.execFileSync(
      "icacls",
      [parent, "/grant", "*S-1-5-32-546:(OI)(CI)R"],
      { stdio: "ignore" },
    );
    const p = path.join(parent, "secret");
    fs.writeFileSync(p, "x");

    // The setup is asserted so a host that propagates the grant differently
    // reports that, rather than the warning it expects going missing.
    const inherited = readAcl(p);
    const listing = `access list on the inheriting file: ${JSON.stringify(inherited)}`;
    expect(
      inherited.every((ace) => ace.rights.includes("(I)")),
      listing,
    ).toBe(true);
    expect(
      inherited.some(
        (ace) => ace.rights.includes("(I)") && ace.rights.includes("(R)"),
      ),
      listing,
    ).toBe(true);

    const warnings = captureWarnings(getLogger("file-utils"));
    warnIfFileOverPermissive(p, "shared secret");
    expect(warnings, listing).toHaveLength(1);

    // On the icacls tier every entry here is one it does not inspect, so it has
    // examined nothing and must say so instead of passing the file silently.
    warnings.length = 0;
    execFile.respond = (file) => {
      if (file === POWERSHELL) throw UNSPAWNABLE;
      return undefined;
    };
    warnIfFileOverPermissive(p, "shared secret");
    expect(warnings, listing).toHaveLength(1);
    expect(warnings[0]).toContain("could not be checked");
    expect(warnings[0]).toContain("inherited or a deny entry");
    expect(warnings[0]).toContain("icacls");
  });
});

// --- expandTilde -------------------------------------------------------------

describe("expandTilde", () => {
  const home = os.homedir();

  test("expands a bare ~ to the home directory", () => {
    expect(expandTilde("~")).toBe(home);
  });

  test("expands a leading ~/ to a path under home", () => {
    expect(expandTilde("~/.alcove/signing-identity.json")).toBe(
      path.join(home, ".alcove/signing-identity.json"),
    );
  });

  test("keeps a .. after ~/ for the system to resolve", () => {
    expect(expandTilde("~/lnk/../id.json")).toBe(
      `${home}${path.sep}lnk/../id.json`,
    );
  });

  test("leaves an absolute path unchanged", () => {
    expect(expandTilde("/etc/alcove/id.json")).toBe("/etc/alcove/id.json");
  });

  test("leaves a relative path unchanged", () => {
    expect(expandTilde("./id.json")).toBe("./id.json");
  });

  test("does not expand another user's home (~user)", () => {
    expect(expandTilde("~other/id.json")).toBe("~other/id.json");
  });

  test("does not expand an embedded ~", () => {
    expect(expandTilde("/a/~/b")).toBe("/a/~/b");
  });

  test("passes undefined through (for optional path options)", () => {
    expect(expandTilde(undefined)).toBeUndefined();
  });
});

// --- a key file a run found readable and did not save over -------------------

describe("a key file readable by others on a run that saves the next secret", () => {
  const KEY = { sharedSecret: "A".repeat(43) };
  const platforms: ReadonlyArray<
    [string, NodeJS.Platform, (keyFile: string) => AclReplies]
  > = [
    ["by its mode", "linux", () => ({ powershell: UNSPAWNABLE })],
    [
      "by its access list, read by PowerShell",
      "win32",
      () => ({ powershell: aclListing([[GUESTS_SID, READ_RIGHTS, ALLOW]]) }),
    ],
    [
      "by its access list, read by icacls",
      "win32",
      (keyFile) => ({
        powershell: UNSPAWNABLE,
        icacls: icaclsListing([EXPLICIT_FOREIGN_ENTRY], keyFile),
      }),
    ],
  ];

  function loadReadable(replies: (keyFile: string) => AclReplies): {
    keyFile: string;
    warnings: string[];
    infos: string[];
  } {
    const keyFile = path.join(dir, "run.key");
    fs.writeFileSync(keyFile, JSON.stringify(KEY));
    fs.chmodSync(keyFile, 0o644);
    const log = getLogger("file-utils");
    const warnings = captureWarnings(log);
    const infos: string[] = [];
    vi.spyOn(log, "info").mockImplementation((line: unknown) => {
      infos.push(String(line));
    });
    answerAclCommands(replies(keyFile));
    loadKeyFile(keyFile, { savesNextSecret: true });
    return { keyFile, warnings, infos };
  }

  test.each(platforms)(
    "%s, is warned about once where the run ends without saving it",
    (_label, platform, replies) => {
      withPlatform(platform, () => {
        const { keyFile, warnings, infos } = loadReadable(replies);
        expect(warnings).toEqual([]);
        expect(infos).toHaveLength(1);

        warnOfKeyFilesLeftReadable();
        warnOfKeyFilesLeftReadable();

        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain(keyFile);
        expect(warnings[0]).toMatch(/restrict to .* to prevent other users/);
      });
    },
  );

  // The POSIX save flushes the folder, which Windows refuses.
  test.each(
    platforms.filter(
      ([, platform]) => platform === "win32" || process.platform !== "win32",
    ),
  )(
    "%s, is not warned about where the run saved it",
    (_label, platform, replies) => {
      withPlatform(platform, () => {
        const { keyFile, warnings, infos } = loadReadable(replies);
        saveKeyFile(keyFile, KEY);

        warnOfKeyFilesLeftReadable();

        expect(warnings).toEqual([]);
        expect(infos).toHaveLength(1);
      });
    },
  );

  // A mode cannot be narrowed to its owner on Windows, where chmod sets only
  // the read-only bit.
  test.skipIf(process.platform === "win32")(
    "by its mode, is checked again, so one restricted since is not warned about",
    () => {
      withPlatform("linux", () => {
        const { keyFile, warnings } = loadReadable(platforms[0][2]);
        fs.chmodSync(keyFile, 0o600);
        warnOfKeyFilesLeftReadable();
        expect(warnings).toEqual([]);
      });
    },
  );

  test("by its access list, is checked again, so one restricted since is not warned about", () => {
    withPlatform("win32", () => {
      const { warnings } = loadReadable(platforms[1][2]);
      answerAclCommands({
        powershell: aclListing([[OWNER_SID, FULL_CONTROL_RIGHTS, ALLOW]]),
      });
      warnOfKeyFilesLeftReadable();
      expect(execFile.commands.map(([file]) => file)).toEqual([POWERSHELL]);
      expect(warnings).toEqual([]);
    });
  });

  test.each(platforms)(
    "%s, is not warned about where it was removed since",
    (_label, platform, replies) => {
      withPlatform(platform, () => {
        const { keyFile, warnings } = loadReadable(replies);
        fs.rmSync(keyFile);
        answerAclCommands({ powershell: UNSPAWNABLE, icacls: UNSPAWNABLE });
        warnOfKeyFilesLeftReadable();
        expect(execFile.commands).toEqual([]);
        expect(warnings).toEqual([]);
      });
    },
  );

  test("by its access list, is warned about where it is there and its list cannot be read", () => {
    withPlatform("win32", () => {
      const { keyFile, warnings } = loadReadable(platforms[1][2]);
      answerAclCommands({ powershell: UNSPAWNABLE, icacls: UNSPAWNABLE });
      warnOfKeyFilesLeftReadable();
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(keyFile);
    });
  });

  test("by its access list, is warned about where the file cannot be looked at", () => {
    withPlatform("win32", () => {
      const { warnings } = loadReadable(platforms[1][2]);
      answerAclCommands({ powershell: UNSPAWNABLE, icacls: UNSPAWNABLE });
      vi.spyOn(fs, "statSync").mockImplementation(() => {
        throw Object.assign(new Error("refused"), { code: "EACCES" });
      });
      warnOfKeyFilesLeftReadable();
      expect(warnings).toHaveLength(1);
    });
  });

  test("never makes the run fail where the warning cannot be written", () => {
    withPlatform("win32", () => {
      loadReadable(platforms[1][2]);
      vi.spyOn(getLogger("file-utils"), "warn").mockImplementation(() => {
        throw new Error("the log is gone");
      });
      expect(() => warnOfKeyFilesLeftReadable()).not.toThrow();
    });
  });
});

// --- the operator's own path in a warning or refusal -------------------------

// The permission and access-list warnings, the refusal to overwrite, and the
// two access-list refusals of the writers name the path the operator handed
// in. The display escape doubles a literal backslash to keep its own \xHH
// tokens unambiguous, which would hand a Windows operator a path they cannot
// copy back into a command, so these sites mark the path as theirs and it
// renders as given.
//
// The fixture path holds backslashes on every platform -- native separators on
// Windows, and one file name spelling them off it, where a backslash is a
// legal filename character -- so every site is exercised wherever the suite
// runs.

describe("an operator's own path in a warning or refusal", () => {
  const backslashedPath = (name = "secret"): string => {
    const full =
      process.platform === "win32"
        ? path.join(dir, "alcove", name)
        : path.join(dir, `C:\\alcove\\${name}`);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    return full;
  };

  /** The same path as a fragment nobody marked reaches the operator. */
  const escaped = (value: string): string => value.replaceAll("\\", "\\\\");

  /** The fragments a refusal marks as the operator's own. */
  const markedFragments = (thrown: unknown): string[] => {
    const error = thrown as Error;
    return (operatorSuppliedSpans(error, error.message) ?? [])
      .filter((span) => span.operatorSupplied)
      .map((span) => span.text);
  };

  test("the POSIX mode warning names the path as the operator typed it", () => {
    const p = backslashedPath();
    fs.writeFileSync(p, "x");
    fs.chmodSync(p, 0o644);

    const warnings = captureWarnings(getLogger("file-utils"));
    withPlatform("linux", () => warnIfFileOverPermissive(p, "shared secret"));

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(p);
    expect(warnings[0]).not.toContain(escaped(p));
  });

  test("a mode the run itself corrects is information, naming what corrects it", () => {
    const p = backslashedPath();
    fs.writeFileSync(p, "x");
    fs.chmodSync(p, 0o644);
    // The mode Windows reports for any file that is not read-only.
    const mode = process.platform === "win32" ? "0666" : "0644";
    const log = getLogger("file-utils");
    const warnings = captureWarnings(log);
    const info = vi.spyOn(log, "info").mockImplementation(() => {});

    withPlatform("linux", () =>
      warnIfFileOverPermissive(p, "shared secret", { correctedByRun: true }),
    );

    expect(warnings).toEqual([]);
    expect(info.mock.calls).toEqual([
      [
        `${p} has permissions ${mode}; the exchange sets them to 0600 ` +
          "(owner-read-only) when it saves the next shared secret",
      ],
    ]);
  });

  // Each tier of the Windows access-list check has a warning of its own, and
  // every one of them names the same path. A log sink escapes nothing on the
  // way out (the prefixer redacts private-key material and no more), so what
  // these hold is the property the mark decides: the path arrives single.
  const ACCESS_LIST_WARNINGS: ReadonlyArray<
    [string, (keyFilePath: string) => AclReplies]
  > = [
    [
      "a grant the PowerShell tier read",
      () => ({ powershell: aclListing([[GUESTS_SID, READ_RIGHTS, ALLOW]]) }),
    ],
    [
      "neither tier able to run",
      () => ({ powershell: UNSPAWNABLE, icacls: UNSPAWNABLE }),
    ],
    [
      "an icacls listing holding no entry",
      () => ({
        powershell: UNSPAWNABLE,
        icacls: "Successfully processed 1 files; Failed processing 0 files\n",
      }),
    ],
    [
      "an icacls listing of inherited entries alone",
      (keyFilePath) => ({
        powershell: UNSPAWNABLE,
        icacls: icaclsListing(INHERITED_ENTRIES, keyFilePath),
      }),
    ],
    [
      "an explicit grant the icacls tier read",
      (keyFilePath) => ({
        powershell: UNSPAWNABLE,
        icacls: icaclsListing(
          [EXPLICIT_FOREIGN_ENTRY, ...INHERITED_ENTRIES],
          keyFilePath,
        ),
      }),
    ],
  ];

  for (const [label, replies] of ACCESS_LIST_WARNINGS) {
    test(`the warning about ${label} names the path as typed`, () => {
      const p = backslashedPath();
      const warnings = captureWarnings(getLogger("file-utils"));
      answerAclCommands(replies(p));

      withPlatform("win32", () => warnIfFileOverPermissive(p, "shared secret"));

      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(p);
      expect(warnings[0]).not.toContain(escaped(p));
    });
  }

  test("the unknown-user warning names the path as typed", async () => {
    // The identity every entry is compared against is what is missing here, so
    // this tier is reached only against a module that has yet to memoize it.
    const p = backslashedPath();

    const { commands, warnings } = await runWindowsAclCheckFresh(
      {
        powershell: UNSPAWNABLE,
        icacls: icaclsListing(
          [EXPLICIT_FOREIGN_ENTRY, ...INHERITED_ENTRIES],
          p,
        ),
        whoami: UNSPAWNABLE,
      },
      p,
    );

    expect(commands).toContain(WHOAMI);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(p);
    expect(warnings[0]).not.toContain(escaped(p));
  });

  test("a refusal to overwrite names the destination as typed", () => {
    const p = backslashedPath();
    const refusal = new FileExistsError(p);

    expect(markedFragments(refusal)).toEqual([p]);
    const rendered = sanitizeErrorForDisplay(refusal);
    expect(rendered).toContain(p);
    expect(rendered).not.toContain(escaped(p));
  });

  // Both Windows writers refuse the same way when icacls could not narrow the
  // destination's access list, so both are held to the same rendering.
  const ACL_RESTRICT_WRITERS: ReadonlyArray<
    [string, (destPath: string) => void]
  > = [
    ["the atomic writer", (destPath) => writeFileOwnerOnly(destPath, "x")],
    [
      "the owner-only stream",
      (destPath) => {
        createOwnerOnlyWriteStream(destPath).close();
      },
    ],
  ];

  for (const [label, write] of ACL_RESTRICT_WRITERS) {
    test(`${label}'s access-list refusal names the destination as typed`, () => {
      const p = backslashedPath();
      answerAclCommands({ powershell: "", icacls: UNSPAWNABLE });

      const thrown = catchThrown(() => withPlatform("win32", () => write(p)));

      expect(markedFragments(thrown)).toEqual([p]);
      const rendered = sanitizeErrorForDisplay(thrown);
      expect(rendered).toContain(p);
      expect(rendered).not.toContain(escaped(p));
    });
  }

  test.skipIf(process.platform === "win32")(
    "the extended-ACL strip refusal names the destination as typed",
    () => {
      const p = backslashedPath();
      // The refusal's own cause is the failed command line, which names the
      // same path in a fragment nobody marked: it keeps the escape, while the
      // path the refusal itself states arrives as the operator typed it.
      const refused = capturedChmodRefusal(p);
      failAclStripWith(refused);

      const thrown = catchThrown(() =>
        withPlatform("darwin", () => writeFileOwnerOnly(p, "x")),
      );

      expect(markedFragments(thrown)).toEqual([p]);
      const rendered = sanitizeErrorForDisplay(thrown);
      expect(rendered).toContain(p);
      expect(rendered).toContain(escaped(p));
    },
  );

  test.skipIf(process.platform === "win32")(
    "a strip that never ran names the destination as typed",
    () => {
      const p = backslashedPath();
      const missing = capturedExecFileFailure(() =>
        childProcess.execFileSync(path.join(dir, "no-such-chmod"), [], {
          stdio: "ignore",
        }),
      );
      failAclStripWith(missing);

      const thrown = catchThrown(() =>
        withPlatform("darwin", () => writeFileOwnerOnly(p, "x")),
      );

      expect(markedFragments(thrown)).toEqual([p]);
      expect(sanitizeErrorForDisplay(thrown)).toContain(p);
    },
  );
});
