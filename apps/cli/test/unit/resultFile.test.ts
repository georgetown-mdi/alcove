import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { UsageError } from "@alcove/errors/errors";
import {
  redactAndRenderWarning,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  DEFAULT_MAX_DISPLAY_LENGTH,
  DISPLAY_TRUNCATION_MARKER,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";

import { recordFilePathIn } from "../../src/recordFile";
import {
  DEFAULT_RESULT_BASENAME,
  preflightOutputFolder,
  resultFilePath,
  runArtifactFolder,
  runFilesInSharedFolderWarnings,
} from "../../src/resultFile";
import { exitCodeForError } from "../../src/util/exit";
import { startsWithUrlScheme } from "../../src/util/positionals";
import { sharedFolderAsOpened } from "../platformPaths";
import { setPlatform } from "../stubPlatform";

const HOST = vi.hoisted(() => process.platform);

// Answers `chmod`, `whoami` and `icacls` where a test stubs the platform.
const system = vi.hoisted(() => ({
  stubbed: false,
  commands: [] as string[][],
  // What a stubbed command throws; it succeeds where this gives nothing.
  failure: undefined as
    ((file: string, args: readonly string[]) => Error | undefined) | undefined,
  execFileSync:
    undefined as unknown as typeof import("node:child_process").execFileSync,
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  system.execFileSync = actual.execFileSync;
  return {
    ...actual,
    execFileSync: (
      file: string,
      args: readonly string[],
      options?: Parameters<typeof actual.execFileSync>[2],
    ) => {
      if (!system.stubbed) return actual.execFileSync(file, args, options);
      system.commands.push([file, ...args]);
      const failure = system.failure?.(file, args);
      if (failure !== undefined) throw failure;
      return "owner";
    },
  };
});

vi.mock("@alcove/cli-contract/config-paths", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@alcove/cli-contract/config-paths")>();
  return {
    ...actual,
    // A stubbed win32 would join with backslashes, which this host does not read.
    pathInFolder: (folder: string, name: string) =>
      actual.pathInFolder(folder, name, HOST),
  };
});

const CREATED_AT = "2026-10-03T02:00:01.234Z";
const STAMPED_NAME = `${DEFAULT_RESULT_BASENAME}-2026-10-03T02-00-01-234Z.csv`;

const quietLog = { info: () => {} } as unknown as Parameters<
  typeof preflightOutputFolder
>[1];

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-result-file-"));
});

afterEach(() => {
  fs.chmodSync(dir, 0o700);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("resultFilePath", () => {
  test("the result gets a stamped name inside the folder", () => {
    expect(resultFilePath(dir, CREATED_AT)).toBe(path.join(dir, STAMPED_NAME));
    expect(resultFilePath("./", CREATED_AT)).toBe(STAMPED_NAME);
    expect(resultFilePath("results", CREATED_AT)).toBe(
      path.join("results", STAMPED_NAME),
    );
  });

  test("the result's stamp is the record name's stamp", () => {
    const recordName = path.basename(recordFilePathIn(".", CREATED_AT));
    const recordStamp = recordName.slice(
      "alcove-record-".length,
      -".json".length,
    );
    expect(resultFilePath(".", CREATED_AT)).toBe(
      `${DEFAULT_RESULT_BASENAME}-${recordStamp}.csv`,
    );
  });
});

describe("runArtifactFolder", () => {
  test("the output folder when one is given, the working directory otherwise", () => {
    expect(runArtifactFolder(dir)).toBe(dir);
    expect(runArtifactFolder(undefined)).toBe(".");
  });
});

describe("preflightOutputFolder", () => {
  test("creates a folder whose path may hold a password without naming it", () => {
    const info = vi.fn();
    const output = path.join(dir, "sftp:/user:SECRETZ@host/x");
    preflightOutputFolder(output, {
      ...quietLog,
      info,
    } as unknown as typeof quietLog);
    expect(fs.statSync(output).isDirectory()).toBe(true);
    expect(info.mock.calls).toEqual([
      ["created the output folder (left in place if the exchange fails)"],
    ]);
  });

  test.each(["sftp://user:SECRETZ@host/x", "sftp:/user:SECRETZ@host/x"])(
    "a missing folder written as the URL %s is refused, and nothing is made",
    (output) => {
      const cwd = process.cwd();
      let thrown: unknown;
      process.chdir(dir);
      try {
        preflightOutputFolder(output, quietLog);
      } catch (err) {
        thrown = err;
      } finally {
        process.chdir(cwd);
      }
      expect(thrown).toBeInstanceOf(UsageError);
      expect(exitCodeForError(thrown)).toBe(64);
      expect(sanitizeErrorForDisplay(thrown)).toBe(
        "The output folder given is an address, not a folder on this " +
          "computer. Name a folder for the results. Nothing was sent to your " +
          "partner.",
      );
      expect(fs.readdirSync(dir)).toEqual([]);
    },
  );

  test.each(["C:\\results", "C:/results"])(
    "the drive path %s is not taken for a URL",
    (output) => {
      expect(output).not.toContain("://");
      expect(startsWithUrlScheme(output)).toBe(false);
    },
  );

  test("a missing folder is created, parents included, and left empty", () => {
    const missing = path.join(dir, "a", "b");
    preflightOutputFolder(missing, quietLog);
    expect(fs.statSync(missing).isDirectory()).toBe(true);
    expect(fs.readdirSync(missing)).toEqual([]);
  });

  test("an existing writable folder passes and keeps no probe file", () => {
    fs.writeFileSync(path.join(dir, "earlier.csv"), "a\n");
    preflightOutputFolder(dir, quietLog);
    expect(fs.readdirSync(dir)).toEqual(["earlier.csv"]);
  });

  test("a file path is refused as a usage error (exit 64), and left as it is", () => {
    const file = path.join(dir, "results.csv");
    fs.writeFileSync(file, "a\n");
    let thrown: unknown;
    try {
      preflightOutputFolder(file, quietLog);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(UsageError);
    expect(exitCodeForError(thrown)).toBe(64);
    expect((thrown as Error).message).toContain("is a file, not a folder");
    expect(fs.readFileSync(file, "utf8")).toBe("a\n");
  });

  test("a folder that cannot be created is refused with exit 64", () => {
    const blocker = path.join(dir, "blocker");
    fs.writeFileSync(blocker, "");
    let thrown: unknown;
    try {
      preflightOutputFolder(path.join(blocker, "out"), quietLog);
    } catch (err) {
      thrown = err;
    }
    expect(exitCodeForError(thrown)).toBe(64);
    expect((thrown as Error).message).toMatch(/cannot be (created|checked)/);
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a folder that cannot be written is refused with exit 64",
    () => {
      fs.chmodSync(dir, 0o500);
      let thrown: unknown;
      try {
        preflightOutputFolder(dir, quietLog);
      } catch (err) {
        thrown = err;
      }
      expect(exitCodeForError(thrown)).toBe(64);
      expect((thrown as Error).message).toContain("is not writable");
    },
  );

  test("a probe that cannot be closed is refused with exit 64 and removed", () => {
    onTestFinished(setPlatform("linux"));
    const spy = vi.spyOn(fs, "closeSync").mockImplementation(() => {
      throw new Error("close failed");
    });
    let thrown: unknown;
    try {
      preflightOutputFolder(dir, quietLog);
    } catch (err) {
      thrown = err;
    } finally {
      spy.mockRestore();
    }
    expect(exitCodeForError(thrown)).toBe(64);
    expect((thrown as Error).message).toContain("is not writable");
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  test("a probe that cannot be removed is refused with exit 64 naming the leftover file", () => {
    const spy = vi.spyOn(fs, "rmSync").mockImplementation(() => {
      throw Object.assign(new Error("EBUSY: resource busy"), {
        code: "EBUSY",
      });
    });
    let thrown: unknown;
    try {
      preflightOutputFolder(dir, quietLog);
    } catch (err) {
      thrown = err;
    } finally {
      spy.mockRestore();
    }
    const [leftover] = fs.readdirSync(dir);
    expect(leftover).toMatch(/^\.alcove-write-probe-/);
    expect(exitCodeForError(thrown)).toBe(64);
    const message = (thrown as Error).message;
    expect(message).not.toContain("is not writable");
    expect(message).toContain(
      `could not remove its probe file ${leftover} (resource busy or locked, EBUSY)`,
    );
    expect(message).toContain("left behind and can be deleted");
  });

  test("a probe that can be neither closed nor removed is refused with exit 64 naming both failures and the leftover file", () => {
    onTestFinished(setPlatform("linux"));
    const closeSpy = vi.spyOn(fs, "closeSync").mockImplementation(() => {
      throw new Error("close failed");
    });
    const rmSpy = vi.spyOn(fs, "rmSync").mockImplementation(() => {
      throw Object.assign(new Error("EBUSY: resource busy"), {
        code: "EBUSY",
      });
    });
    let thrown: unknown;
    try {
      preflightOutputFolder(dir, quietLog);
    } catch (err) {
      thrown = err;
    } finally {
      closeSpy.mockRestore();
      rmSpy.mockRestore();
    }
    const [leftover] = fs.readdirSync(dir);
    expect(leftover).toMatch(/^\.alcove-write-probe-/);
    expect(exitCodeForError(thrown)).toBe(64);
    const message = (thrown as Error).message;
    expect(message).toContain("is not writable, and the check");
    expect(message).toContain(
      `could not remove its probe file ${leftover} (resource busy or locked, EBUSY)`,
    );
    expect(message).toContain("left behind and can be deleted");
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a missing folder under a read-only parent is refused with exit 64",
    () => {
      fs.chmodSync(dir, 0o500);
      let thrown: unknown;
      try {
        preflightOutputFolder(path.join(dir, "out"), quietLog);
      } catch (err) {
        thrown = err;
      }
      expect(exitCodeForError(thrown)).toBe(64);
      expect((thrown as Error).message).toContain("cannot be created");
    },
  );

  test.skipIf(process.platform === "win32")(
    "a symbolic link to a folder is accepted",
    () => {
      const target = path.join(dir, "target");
      fs.mkdirSync(target);
      const link = path.join(dir, "link");
      fs.symlinkSync(target, link);
      preflightOutputFolder(link, quietLog);
      expect(resultFilePath(link, CREATED_AT)).toBe(
        path.join(link, STAMPED_NAME),
      );
    },
  );
});

/** What `execFileSync` really throws for `file` run with `args`. */
function commandFailure(
  file: string,
  args: readonly string[],
  timeout?: number,
): Error {
  try {
    system.execFileSync(file, args, { stdio: "ignore", timeout });
  } catch (err) {
    return err as Error;
  }
  throw new Error("expected the command to fail");
}

const exitedOne = () =>
  commandFailure(process.execPath, ["-e", "process.exit(1)"]);
const timedOut = () =>
  commandFailure(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], 100);
const missingProgram = () => commandFailure(path.join(dir, "no-program"), []);

// A Windows host reports no signal. These are before the other win32 cases
// because the writer keeps the first `whoami` answer that succeeds.
describe.skipIf(HOST === "win32").each(["win32", "darwin"] as const)(
  "a probe write that fails in preflightOutputFolder on %s",
  (platform) => {
    const program = platform === "darwin" ? "/bin/chmod" : "icacls.exe";
    let restorePlatform: () => void;

    beforeEach(() => {
      restorePlatform = setPlatform(platform);
      system.stubbed = true;
    });

    afterEach(() => {
      restorePlatform();
      system.stubbed = false;
      system.failure = undefined;
      system.commands.length = 0;
      vi.restoreAllMocks();
    });

    const fail = (
      failing: string,
      failure: (args: readonly string[]) => Error,
    ) => {
      system.failure = (file, args) =>
        file.endsWith(failing) ? failure(args) : undefined;
    };

    /** Assert the check refuses `dir` with `account` and leaves it empty. */
    const expectRefusal = (account: string) => {
      let thrown: unknown;
      try {
        preflightOutputFolder(dir, quietLog);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(UsageError);
      expect(exitCodeForError(thrown)).toBe(64);
      expect(sanitizeErrorForDisplay(thrown)).toBe(
        `the output folder ${dir} ${account} Nothing was sent to your partner.`,
      );
      expect(fs.readdirSync(dir)).toEqual([]);
    };

    const expectUnchecked = (cause: string) =>
      expectRefusal(
        `could not be checked: ${cause}. Run the command again. If it fails ` +
          "again, correct the cause given here, or name another folder as " +
          "the output.",
      );

    const expectNotWritable = (errno: string) =>
      expectRefusal(
        `is not writable (${errno}). Restore write access to it - in a ` +
          "container, the folder's owner as well as its permissions - or " +
          "name another folder as the output.",
      );

    // Only Windows runs `whoami`.
    const whoamiCases = [
      ["a missing program", missingProgram],
      ["a non-zero exit", exitedOne],
    ] as const;
    test.each(platform === "win32" ? whoamiCases : [])(
      "a whoami failure (%s) is a check that was not made",
      (_case, make) => {
        const failure = make();
        fail("whoami.exe", () => failure);
        expectUnchecked(failure.message);
      },
    );

    test.skipIf(platform !== "win32")(
      "what whoami printed as it failed is on the refusal's one line",
      () => {
        const script =
          "process.stderr.write('ERROR: Unable to get user name.' + " +
          "String.fromCharCode(13, 10)); process.exit(1)";
        let failure: Error | undefined;
        try {
          system.execFileSync(process.execPath, ["-e", script], {
            encoding: "utf8",
            stdio: "pipe",
          });
        } catch (err) {
          failure = err as Error;
        }
        fail("whoami.exe", () => failure as Error);
        expectUnchecked(
          `Command failed: ${process.execPath} -e ${script}: ` +
            "ERROR: Unable to get user name",
        );
      },
    );

    test("a command that exits with a non-zero status refuses the volume", () => {
      const failure = exitedOne();
      fail(program, () => failure);
      expectRefusal(
        "is on a volume that cannot hold the run's files safely: access to " +
          "a file there could not be limited to its owner. Name a folder on " +
          "another volume as the output.",
      );
    });

    test.each([
      ["a time limit", timedOut],
      ["a missing program", missingProgram],
    ])("a command with %s is a check that was not made", (_case, make) => {
      const failure = make();
      fail(program, () => failure);
      expectUnchecked(failure.message);
    });

    test("a command ended by a signal is named without its arguments", () => {
      fail(program, (args) => {
        const failure = commandFailure(process.execPath, [
          "-e",
          "process.kill(process.pid, 'SIGKILL')",
          "--",
          ...args,
        ]);
        expect(failure.message).toContain(".alcove-write-probe-");
        return failure;
      });
      expectUnchecked(
        "the program that limits a file there to its owner was stopped " +
          "(SIGKILL)",
      );
    });

    const refused = (syscall: string, made: unknown) =>
      Object.assign(new Error(`EACCES: ${syscall} '${String(made)}'`), {
        code: "EACCES",
        syscall,
      });

    test("a refused file create is a folder that is not writable", () => {
      vi.spyOn(fs, "openSync").mockImplementation((made) => {
        throw refused("open", made);
      });
      expectNotWritable("permission denied, EACCES");
    });

    test("a refused rename is a folder that is not writable", () => {
      vi.spyOn(fs, "renameSync").mockImplementation((made) => {
        throw refused("rename", made);
      });
      expectNotWritable("permission denied, EACCES");
    });
  },
);

describe.each(["darwin", "win32"] as const)(
  "preflightOutputFolder on %s",
  (platform) => {
    // A directory cannot be flushed on a Windows host, as macOS flushes one.
    const cannotRun = platform === "darwin" && HOST === "win32";
    let restorePlatform: () => void;

    beforeEach(() => {
      restorePlatform = setPlatform(platform);
      system.stubbed = true;
    });

    afterEach(() => {
      restorePlatform();
      system.stubbed = false;
      system.commands.length = 0;
      vi.restoreAllMocks();
    });

    test.skipIf(cannotRun)(
      "the check creates a folder, narrows it, makes a file in it, and leaves nothing",
      () => {
        const mkdir = vi.spyOn(fs, "mkdirSync");
        const open = vi.spyOn(fs, "openSync");

        preflightOutputFolder(dir, quietLog);

        const folder = mkdir.mock.calls
          .map(([made]) => String(made))
          .find((made) => made.includes(".alcove-write-probe-"));
        expect(folder).toMatch(/\.alcove-write-probe-[^/\\]+\.tmp\.\d+$/);
        expect(system.commands.some((run) => run.includes(folder!))).toBe(true);
        expect(open.mock.calls.map(([file]) => String(file))).toContain(
          `${folder}${path.sep}alcove.tmp`,
        );
        expect(fs.readdirSync(dir)).toEqual([]);
      },
    );

    test("a folder that refuses a new folder is refused with exit 64, and nothing is left", () => {
      vi.spyOn(fs, "mkdirSync").mockImplementation((made) => {
        if (String(made).includes(".alcove-write-probe-"))
          throw Object.assign(new Error(`EACCES: mkdir '${String(made)}'`), {
            code: "EACCES",
            syscall: "mkdir",
          });
        return undefined;
      });
      let thrown: unknown;
      try {
        preflightOutputFolder(dir, quietLog);
      } catch (err) {
        thrown = err;
      }
      expect(exitCodeForError(thrown)).toBe(64);
      const message = (thrown as Error).message;
      expect(message).toContain("is not writable (permission denied, EACCES)");
      expect(message.split(dir)).toHaveLength(2);
      expect(message).not.toContain(".alcove-write-probe-");
      expect(fs.readdirSync(dir)).toEqual([]);
    });
  },
);

// A directory cannot be flushed on a Windows host.
test.skipIf(process.platform === "win32")(
  "on macOS a probe already in place when the write fails is removed",
  () => {
    onTestFinished(setPlatform("darwin"));
    system.stubbed = true;
    const realFsync = fs.fsyncSync;
    let flushes = 0;
    vi.spyOn(fs, "fsyncSync").mockImplementation((fd) => {
      // The second flush is the folder's, after the rename.
      if (++flushes === 2)
        throw Object.assign(new Error("EIO"), { code: "EIO" });
      realFsync(fd);
    });
    try {
      expect(() => preflightOutputFolder(dir, quietLog)).toThrow(
        "is not writable (i/o error, EIO)",
      );
      expect(fs.readdirSync(dir)).toEqual([]);
    } finally {
      system.stubbed = false;
      system.commands.length = 0;
      vi.restoreAllMocks();
    }
  },
);

test("the output folder check on Linux creates one file and no folder", () => {
  onTestFinished(setPlatform("linux"));
  const mkdir = vi.spyOn(fs, "mkdirSync");
  const open = vi.spyOn(fs, "openSync");
  const remove = vi.spyOn(fs, "rmSync");
  try {
    preflightOutputFolder(dir, quietLog);

    expect(mkdir).not.toHaveBeenCalled();
    expect(open.mock.calls).toEqual([
      [
        expect.stringContaining(".alcove-write-probe-"),
        fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
      ],
    ]);
    expect(remove.mock.calls).toEqual([
      [open.mock.calls[0][0], { force: true }],
    ]);
  } finally {
    vi.restoreAllMocks();
  }
});

describe("runFilesInSharedFolderWarnings", () => {
  /** The warnings as the terminal shows them. */
  const shownWarnings = (
    ...run: Parameters<typeof runFilesInSharedFolderWarnings>
  ): Array<string> =>
    runFilesInSharedFolderWarnings(...run).map((warning) =>
      redactAndRenderWarning(warning),
    );

  const SHARED_KEY_ACCOUNT =
    "Your partner can read its private key and sign as you, and may already " +
    "have a copy. To replace it, move its file out of the shared folder, make " +
    "a new key outside the shared folder with alcove signing fingerprint, and " +
    "set signing.identity_file to the new file if your configuration names " +
    "the old one. Each partner must then trust the new key's fingerprint.";

  function sharedFolder(): string {
    const shared = path.join(dir, "shared");
    fs.mkdirSync(shared);
    return shared;
  }

  test("an output folder inside the shared folder is named, with its remedy", () => {
    const shared = sharedFolder();
    const output = path.join(shared, "results");
    const warnings = shownWarnings({
      connection: { channel: "filedrop", path: shared },
      output,
      writeRecord: true,
      keyFilePath: path.join(dir, ".alcove.key"),
    });
    expect(warnings).toEqual([
      `the output folder ${output} is inside the shared folder ${sharedFolderAsOpened(shared)}, ` +
        "so anyone who can read that folder, your partner included, can " +
        "read the result, the exchange record, and its keys. Name an output " +
        "folder outside it.",
    ]);
  });

  test("a key file inside a split-directory inbound folder is named", () => {
    const inbound = sharedFolder();
    const outbound = path.join(dir, "outbound");
    const keyFilePath = path.join(inbound, ".alcove.key");
    const warnings = shownWarnings({
      connection: {
        channel: "filedrop",
        inboundPath: inbound,
        outboundPath: outbound,
      },
      output: path.join(dir, "results"),
      writeRecord: true,
      keyFilePath,
    });
    expect(warnings).toEqual([
      `the key file ${keyFilePath} is inside the shared folder ${sharedFolderAsOpened(inbound)}, ` +
        "so anyone who can read that folder, your partner included, can " +
        "read the shared secret it holds. Move it outside the folder and " +
        "pass its new path with --key-file.",
    ]);
  });

  test("a signing identity file inside the shared folder is named", () => {
    const shared = sharedFolder();
    const signingIdentityFilePath = path.join(shared, "identity.json");
    const warnings = shownWarnings({
      connection: { channel: "filedrop", path: shared },
      output: path.join(dir, "results"),
      writeRecord: true,
      keyFilePath: path.join(dir, ".alcove.key"),
      signingIdentityFilePath,
      logFilePath: path.join(dir, "alcove.log"),
    });
    expect(warnings).toEqual([
      `the signing key file ${signingIdentityFilePath} is inside the ` +
        `shared folder ${sharedFolderAsOpened(shared)}. ` +
        SHARED_KEY_ACCOUNT,
    ]);
  });

  test.each([
    { shares: "holds", folder: () => dir, warned: true },
    { shares: "is", folder: () => path.join(dir, "keys"), warned: true },
    { shares: "is beside", folder: () => sharedFolder(), warned: false },
  ])(
    "a run that signs with no key is warned of one where the shared folder $shares its folder: $warned",
    ({ folder, warned }) => {
      const shared = folder();
      const key = path.join(dir, "keys", "identity.json");
      fs.mkdirSync(path.dirname(key), { recursive: true });
      fs.writeFileSync(key, "PRIVATE");
      expect(
        shownWarnings({
          connection: { channel: "filedrop", path: shared },
          output: undefined,
          writeRecord: false,
          keyFilePath: undefined,
          ownSigningIdentityFiles: { inUse: key, present: [key] },
        }),
      ).toEqual(
        warned
          ? [
              `the signing key file ${key} is inside the shared folder ` +
                `${sharedFolderAsOpened(shared)}. This run does not ` +
                `sign with it. ${SHARED_KEY_ACCOUNT}`,
            ]
          : [],
      );
    },
  );

  test.each([
    { run: "signs with", signs: true },
    { run: "would sign with", signs: false },
  ])(
    "a key left beside the one a run $run is to be moved or removed, not replaced",
    ({ signs }) => {
      const shared = sharedFolder();
      const inUse = path.join(dir, "identity.json");
      const leftover = path.join(shared, "old.json");
      fs.writeFileSync(inUse, "PRIVATE");
      fs.writeFileSync(leftover, "OLD");
      const warnings = () =>
        shownWarnings({
          connection: { channel: "filedrop", path: shared },
          output: undefined,
          writeRecord: false,
          keyFilePath: undefined,
          ...(signs && { signingIdentityFilePath: inUse }),
          ownSigningIdentityFiles: { inUse, present: [inUse, leftover] },
        });
      const found =
        `the signing key file ${leftover} is inside the shared folder ` +
        `${sharedFolderAsOpened(shared)}.`;
      expect(warnings()).toEqual([
        `${found} This run does not sign with it. Your partner can read its ` +
          "private key and sign as you, and may already have a copy. Move " +
          "its file out of the shared folder, or remove it if you do not use " +
          "it. Any partner who trusts its fingerprint should trust the key " +
          "you sign with afterwards instead.",
      ]);

      fs.writeFileSync(leftover, "PRIVATE");
      expect(warnings()).toEqual([
        `${found} It is a copy of your signing key ${inUse}. ` +
          SHARED_KEY_ACCOUNT.replace(
            "make a new key",
            `move ${inUse} somewhere else, make a new key`,
          ),
      ]);
    },
  );

  test("a key left beside a named key file that is missing is not the one in use", () => {
    const shared = sharedFolder();
    const leftover = path.join(shared, "old.json");
    fs.writeFileSync(leftover, "OLD");
    const warnings = shownWarnings({
      connection: { channel: "filedrop", path: shared },
      output: undefined,
      writeRecord: false,
      keyFilePath: undefined,
      ownSigningIdentityFiles: {
        inUse: path.join(dir, "gone.json"),
        present: [leftover],
      },
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("remove it if you do not use it");
    expect(warnings[0]).not.toContain("make a new key");
  });

  test("a signing run is warned once of the key it signs with, and of each other key", () => {
    const shared = sharedFolder();
    const signsWith = path.join(shared, "identity.json");
    const other = path.join(shared, "other.json");
    const link = path.join(dir, "link");
    for (const key of [signsWith, other]) fs.writeFileSync(key, key);
    fs.symlinkSync(shared, link, "junction");
    const warnings = shownWarnings({
      connection: { channel: "filedrop", path: shared },
      output: undefined,
      writeRecord: false,
      keyFilePath: undefined,
      signingIdentityFilePath: signsWith,
      ownSigningIdentityFiles: {
        inUse: signsWith,
        present: [path.join(link, "identity.json"), other],
      },
    });
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain(`${other} is inside`);
    expect(warnings[0]).toContain("This run does not sign with it");
    expect(warnings[1]).toContain(`${signsWith} is inside`);
    expect(warnings[1]).not.toContain("This run does not sign with it");
  });

  test.each([
    { run: "signs", signs: true },
    { run: "does not sign", signs: false },
  ])(
    "a run that $run is warned of a leftover key before the key in use and its copy",
    ({ signs }) => {
      const shared = sharedFolder();
      const inUse = path.join(shared, "identity.json");
      const copy = path.join(shared, "copy.json");
      const leftover = path.join(shared, "old.json");
      fs.writeFileSync(inUse, "PRIVATE");
      fs.writeFileSync(copy, "PRIVATE");
      fs.writeFileSync(leftover, "OLD");
      const warnings = shownWarnings({
        connection: { channel: "filedrop", path: shared },
        output: undefined,
        writeRecord: false,
        keyFilePath: undefined,
        ...(signs && { signingIdentityFilePath: inUse }),
        ownSigningIdentityFiles: { inUse, present: [inUse, copy, leftover] },
      });
      expect(
        warnings.map((warning) =>
          [inUse, copy, leftover].find((key) =>
            warning.startsWith(`the signing key file ${key} is inside`),
          ),
        ),
      ).toEqual([leftover, inUse, copy]);
    },
  );

  test("a log file inside a split-directory outbound folder is named", () => {
    const outbound = sharedFolder();
    const logFilePath = path.join(outbound, "alcove.log");
    const warnings = shownWarnings({
      connection: {
        channel: "filedrop",
        inboundPath: path.join(dir, "inbound"),
        outboundPath: outbound,
      },
      output: path.join(dir, "results"),
      writeRecord: true,
      keyFilePath: path.join(dir, ".alcove.key"),
      signingIdentityFilePath: path.join(dir, "identity.json"),
      logFilePath,
    });
    expect(warnings).toEqual([
      `the log file ${logFilePath} is inside the shared folder ${sharedFolderAsOpened(outbound)}, ` +
        "so anyone who can read that folder, your partner included, can " +
        "read what this run logs. Name a log file outside it with " +
        "--log-file.",
    ]);
  });

  /** The output folder warning for `shared`, reached through a short link. */
  function warningThroughLink(shared: string): {
    output: string;
    warnings: Array<string>;
  } {
    fs.mkdirSync(shared, { recursive: true });
    const link = path.join(dir, "link");
    fs.symlinkSync(shared, link, "junction");
    const output = path.join(link, "results");
    const warnings = shownWarnings({
      connection: { channel: "filedrop", path: shared },
      output,
      writeRecord: true,
      keyFilePath: undefined,
    });
    return { output, warnings };
  }

  const OUTPUT_FOLDER_REMEDY =
    "so anyone who can read that folder, your partner included, can read " +
    "the result, the exchange record, and its keys. Name an output folder " +
    "outside it.";

  test("a private key marker in the shared folder's path is redacted, and the remedy after it stays", () => {
    const { output, warnings } = warningThroughLink(
      path.join(dir, "-----BEGIN PRIVATE KEY-----"),
    );
    expect(warnings).toEqual([
      `the output folder ${output} is inside the shared folder ` +
        `${sharedFolderAsOpened(dir)}/[redacted private key], ` +
        OUTPUT_FOLDER_REMEDY,
    ]);
  });

  test("a long shared folder path is cut, and the remedy after it stays", () => {
    const shared = path.join(dir, "a".repeat(200), "b".repeat(200));
    const { output, warnings } = warningThroughLink(shared);
    const cut = sharedFolderAsOpened(shared).slice(
      0,
      DEFAULT_MAX_DISPLAY_LENGTH - DISPLAY_TRUNCATION_MARKER.length,
    );
    expect(warnings).toEqual([
      `the output folder ${output} is inside the shared folder ` +
        `${cut}${DISPLAY_TRUNCATION_MARKER}, ${OUTPUT_FOLDER_REMEDY}`,
    ]);
  });

  test.skipIf(process.platform === "win32")(
    "the shared folder is escaped in each warning, and the operator's own path is not",
    () => {
      const shared = path.join(dir, "shared\u202e");
      fs.mkdirSync(shared);
      const link = path.join(dir, "li\\nk");
      fs.symlinkSync(shared, link);
      const connection = { channel: "filedrop", path: `${dir}\\shared\u202e` };
      const shownFolder = `${dir}/shared\\u202e`;
      const cwd = process.cwd();
      let warnings: string[];
      try {
        process.chdir(shared);
        warnings = [
          ...shownWarnings({
            connection,
            output: path.join(link, "results"),
            writeRecord: true,
            keyFilePath: path.join(link, ".alcove.key"),
            signingIdentityFilePath: path.join(link, "identity.json"),
            logFilePath: path.join(link, "alcove.log"),
          }),
          ...shownWarnings({
            connection,
            output: undefined,
            writeRecord: true,
            keyFilePath: undefined,
          }),
        ];
      } finally {
        process.chdir(cwd);
      }
      expect(warnings).toHaveLength(5);
      for (const warning of warnings)
        expect(warning).toContain(`the shared folder ${shownFolder}`);
      for (const [at, name] of [
        "results",
        ".alcove.key",
        "identity.json",
        "alcove.log",
      ].entries())
        expect(warnings[at]).toContain(` ${path.join(link, name)} is inside`);
    },
  );

  test("a signing identity file and a log file outside the shared folder get no warning", () => {
    const shared = sharedFolder();
    expect(
      shownWarnings({
        connection: { channel: "filedrop", path: shared },
        output: path.join(dir, "results"),
        writeRecord: true,
        keyFilePath: path.join(dir, ".alcove.key"),
        signingIdentityFilePath: path.join(dir, "identity.json"),
        logFilePath: path.join(dir, "alcove.log"),
      }),
    ).toEqual([]);
  });

  test("the working directory counts when the run writes its record there", () => {
    const shared = sharedFolder();
    const cwd = process.cwd();
    try {
      process.chdir(shared);
      const connection = { channel: "filedrop", path: shared };
      expect(
        shownWarnings({
          connection,
          output: undefined,
          writeRecord: true,
          keyFilePath: undefined,
        }),
      ).toHaveLength(1);
      expect(
        shownWarnings({
          connection,
          output: undefined,
          writeRecord: false,
          keyFilePath: undefined,
        }),
      ).toEqual([]);
    } finally {
      process.chdir(cwd);
    }
  });

  test.skipIf(process.platform === "win32")(
    "a path reaching the shared folder through a symlink is caught",
    () => {
      const shared = sharedFolder();
      const link = path.join(dir, "link");
      fs.symlinkSync(shared, link);
      expect(
        shownWarnings({
          connection: { channel: "filedrop", path: shared },
          output: path.join(link, "results"),
          writeRecord: true,
          keyFilePath: undefined,
        }),
      ).toHaveLength(1);
    },
  );

  test("files beside the shared folder, or on another channel, get no warning", () => {
    const shared = sharedFolder();
    expect(
      shownWarnings({
        connection: { channel: "filedrop", path: shared },
        output: path.join(dir, "shared-results"),
        writeRecord: true,
        keyFilePath: path.join(dir, ".alcove.key"),
      }),
    ).toEqual([]);
    expect(
      shownWarnings({
        connection: { channel: "sftp" },
        output: path.join(shared, "results"),
        writeRecord: true,
        keyFilePath: path.join(shared, ".alcove.key"),
      }),
    ).toEqual([]);
  });
});
