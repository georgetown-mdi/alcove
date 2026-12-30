import { afterEach, describe, expect, test, vi } from "vitest";

import {
  parseExchangeRecord,
  parseVerificationKeys,
} from "@alcove/records/exchangeRecord";
import { parseAgreedTerms } from "@alcove/records/agreedTerms";

import {
  chooseManagedWorkingDirectory,
  removeBackupFromWorkingFolder,
  runFilesStamp,
  storedWorkingDirectoryUsable,
  workingDirectoryGrantSupported,
  writeBackupToWorkingFolder,
  writeResultsToWorkingDirectory,
  writeRunRecordToWorkingFolder,
  writeRunResultsToWorkingFolder,
} from "@psi/managed/managedWorkingDirectory";
import { runResultsFileName } from "@psi/parkedResults";

import { builtDisclosure } from "../../utils/disclosureFixtures";

import type { HandlePermissionQuery } from "@psi/managed/managedInputHandle";

/**
 * The working-folder grant's platform layer: what the grant asks for, what the
 * runtime reports about being able to take one, and how each way a write into the
 * granted folder can go classifies. A real directory handle needs a picker grant
 * no Node project can summon, so the handle here is built to the two platform
 * calls the write makes, and the permission layer is injected for the states an
 * OPFS handle cannot report.
 */

/** The bytes a run's results hold, asserted back out of the fake folder. */
const RESULTS_CSV = "id,county\nA-19,Riverbend\n";

/** A permission layer reporting a fixed state, recording whether it prompted --
 * which an unattended write may never do -- and under which mode it was asked. */
function fakePermission(state: "granted" | "denied" | "prompt") {
  const seam = {
    requested: false,
    modes: [] as Array<string>,
    query: (_handle: FileSystemHandle, mode: string) => {
      seam.modes.push(mode);
      return Promise.resolve(state);
    },
    request: () => {
      seam.requested = true;
      return Promise.resolve(state);
    },
  };
  return seam as typeof seam & HandlePermissionQuery;
}

/** A granted folder built to the calls the write makes: `getFileHandle`, with
 * `create` for the entry it writes and without it to ask whether the folder
 * already holds that name, then one writable the bytes go through, and
 * `removeEntry` for the entry a failed write leaves empty. `failWrite` makes the
 * stream refuse the bytes, as a full disk or a removed folder would; `holding`
 * are the names the folder already has. */
function fakeFolder(failWrite?: Error, holding: Array<string> = []) {
  const written: Array<{ fileName: string; text: string }> = [];
  const aborted: Array<string> = [];
  const opened: Array<{ fileName: string; create: boolean }> = [];
  const names = new Set(holding);
  const handle = {
    name: "Riverbend results",
    getFileHandle: (fileName: string, options?: { create?: boolean }) => {
      const create = options?.create === true;
      opened.push({ fileName, create });
      if (!create && !names.has(fileName))
        return Promise.reject(
          new DOMException("no such entry", "NotFoundError"),
        );
      names.add(fileName);
      return Promise.resolve({
        createWritable: () =>
          Promise.resolve({
            write: async (blob: Blob) => {
              if (failWrite !== undefined) throw failWrite;
              written.push({ fileName, text: await blob.text() });
            },
            close: () => Promise.resolve(),
            abort: () => {
              aborted.push(fileName);
              return Promise.resolve();
            },
          }),
      });
    },
    removeEntry: (fileName: string) =>
      names.delete(fileName)
        ? Promise.resolve()
        : Promise.reject(new DOMException("no such entry", "NotFoundError")),
  };
  return {
    written,
    aborted,
    opened,
    names,
    handle: handle as unknown as FileSystemDirectoryHandle,
  };
}

/** The refusal Chromium raises while the write lock an aborted stream took is
 * still held, which a removal has to wait out rather than accept. */
function writeLockRefusal(): Error {
  const refusal = new Error("modifications are not allowed here");
  refusal.name = "NoModificationAllowedError";
  return refusal;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("whether this runtime can take a folder grant", () => {
  test("says no where there is no directory picker, and yes where there is", () => {
    expect(workingDirectoryGrantSupported()).toBe(false);
    vi.stubGlobal("showDirectoryPicker", () => Promise.resolve({}));
    expect(workingDirectoryGrantSupported()).toBe(true);
  });

  test("holds a stored grant unusable where this engine has no directory handles", () => {
    const { handle } = fakeFolder();
    expect(storedWorkingDirectoryUsable(handle)).toBe(false);
    vi.stubGlobal("FileSystemDirectoryHandle", class {});
    expect(storedWorkingDirectoryUsable(handle)).toBe(true);
    // Both halves are required, so no grant is no grant either way.
    expect(storedWorkingDirectoryUsable(undefined)).toBe(false);
  });
});

describe("asking the operator for a folder", () => {
  test("asks in readwrite, since the run it is taken for writes", async () => {
    const asked: Array<{ mode: string }> = [];
    vi.stubGlobal("showDirectoryPicker", (options: { mode: string }) => {
      asked.push(options);
      return Promise.resolve({ name: "Riverbend results" });
    });
    expect(await chooseManagedWorkingDirectory()).toMatchObject({
      name: "Riverbend results",
    });
    expect(asked[0].mode).toBe("readwrite");
  });

  test("yields no handle where the operator dismissed the picker", async () => {
    const dismissed = new Error("the operator closed it");
    dismissed.name = "AbortError";
    vi.stubGlobal("showDirectoryPicker", () => Promise.reject(dismissed));
    expect(await chooseManagedWorkingDirectory()).toBeUndefined();
  });

  test("raises any other refusal, which is not the operator declining", async () => {
    vi.stubGlobal("showDirectoryPicker", () =>
      Promise.reject(new Error("no transient activation")),
    );
    await expect(chooseManagedWorkingDirectory()).rejects.toThrow(
      "no transient activation",
    );
  });
});

describe("writing a run's results into the granted folder", () => {
  test("writes the file and names where it went", async () => {
    const folder = fakeFolder();
    const permission = fakePermission("granted");
    const delivery = await writeResultsToWorkingDirectory(
      folder.handle,
      "alcove-results-2026-03-01.csv",
      new Blob([RESULTS_CSV]),
      permission,
    );

    expect(delivery).toEqual({
      kind: "written",
      fileName: "alcove-results-2026-03-01.csv",
      directoryName: "Riverbend results",
    });
    expect(folder.written).toEqual([
      { fileName: "alcove-results-2026-03-01.csv", text: RESULTS_CSV },
    ]);
    // The entry is opened with `create`, which is what makes a first run's file
    // exist at all.
    expect(folder.opened.at(-1)?.create).toBe(true);
    // The write is queried in readwrite, and never prompted: nobody is present.
    expect(permission.modes).toEqual(["readwrite"]);
    expect(permission.requested).toBe(false);
  });

  test("reports a grant it may not use, without prompting for one", async () => {
    for (const state of ["prompt", "denied"] as const) {
      const folder = fakeFolder();
      const permission = fakePermission(state);
      const delivery = await writeResultsToWorkingDirectory(
        folder.handle,
        "alcove-results-2026-03-01.csv",
        new Blob([RESULTS_CSV]),
        permission,
      );

      expect(delivery).toEqual({ kind: "ungranted", state });
      expect(folder.written).toHaveLength(0);
      expect(permission.requested).toBe(false);
    }
  });

  test("reports a write that threw, and leaves no stream open behind it", async () => {
    const folder = fakeFolder(new Error("the disk is full"));
    const delivery = await writeResultsToWorkingDirectory(
      folder.handle,
      "alcove-results-2026-03-01.csv",
      new Blob([RESULTS_CSV]),
      fakePermission("granted"),
    );

    expect(delivery.kind).toBe("write-failed");
    expect(folder.written).toHaveLength(0);
    expect(folder.aborted).toEqual(["alcove-results-2026-03-01.csv"]);
  });

  test("removes the empty entry a failed write created", async () => {
    const folder = fakeFolder(new Error("the disk is full"));
    await writeResultsToWorkingDirectory(
      folder.handle,
      "alcove-results-2026-03-01.csv",
      new Blob([RESULTS_CSV]),
      fakePermission("granted"),
    );

    expect([...folder.names]).toEqual([]);
  });

  test("asks again when the removal is refused over the write lock", async () => {
    const folder = fakeFolder(new Error("the disk is full"));
    let asked = 0;
    const lockedOnce = {
      name: "Riverbend results",
      getFileHandle: folder.handle.getFileHandle,
      removeEntry: (fileName: string) =>
        asked++ === 0
          ? Promise.reject(writeLockRefusal())
          : folder.handle.removeEntry(fileName),
    } as unknown as FileSystemDirectoryHandle;

    await writeResultsToWorkingDirectory(
      lockedOnce,
      "alcove-results-2026-03-01.csv",
      new Blob([RESULTS_CSV]),
      fakePermission("granted"),
    );

    expect(asked).toBe(2);
    expect([...folder.names]).toEqual([]);
  });

  test("gives up on a write lock that never clears", async () => {
    const folder = fakeFolder(new Error("the disk is full"));
    let asked = 0;
    const lockedThroughout = {
      name: "Riverbend results",
      getFileHandle: folder.handle.getFileHandle,
      removeEntry: () => {
        asked++;
        return Promise.reject(writeLockRefusal());
      },
    } as unknown as FileSystemDirectoryHandle;

    await expect(
      writeResultsToWorkingDirectory(
        lockedThroughout,
        "alcove-results-2026-03-01.csv",
        new Blob([RESULTS_CSV]),
        fakePermission("granted"),
      ),
    ).resolves.toMatchObject({ kind: "write-failed" });
    // Settling at all is the bound; more than one ask is the retry it bounds.
    expect(asked).toBeGreaterThan(1);
  });

  test("keeps a file the folder already held when the write fails", async () => {
    const folder = fakeFolder(new Error("the disk is full"), [
      "alcove-results-2026-03-01.csv",
      "last-quarter.csv",
    ]);
    await writeResultsToWorkingDirectory(
      folder.handle,
      "alcove-results-2026-03-01.csv",
      new Blob([RESULTS_CSV]),
      fakePermission("granted"),
    );

    expect([...folder.names].sort()).toEqual([
      "alcove-results-2026-03-01.csv",
      "last-quarter.csv",
    ]);
  });

  test("never rejects over a folder that will not take the removal", async () => {
    const folder = fakeFolder(new Error("the disk is full"));
    const refusingRemoval = {
      name: "Riverbend results",
      getFileHandle: folder.handle.getFileHandle,
      removeEntry: () => Promise.reject(new Error("the folder is read-only")),
    } as unknown as FileSystemDirectoryHandle;

    await expect(
      writeResultsToWorkingDirectory(
        refusingRemoval,
        "alcove-results-2026-03-01.csv",
        new Blob([RESULTS_CSV]),
        fakePermission("granted"),
      ),
    ).resolves.toMatchObject({ kind: "write-failed" });
  });

  test("never rejects: the run it belongs to has already completed", async () => {
    const refusing = {
      name: "Riverbend results",
      getFileHandle: () => Promise.reject(new Error("the folder is gone")),
    } as unknown as FileSystemDirectoryHandle;

    await expect(
      writeResultsToWorkingDirectory(
        refusing,
        "alcove-results-2026-03-01.csv",
        new Blob([RESULTS_CSV]),
        fakePermission("granted"),
      ),
    ).resolves.toMatchObject({ kind: "write-failed" });
  });
});

describe("writing a completed run's results into its exchange's folder", () => {
  const runAt = "2026-03-01T14:00:00.000Z";

  test("writes under the name the exchange's label and the run's instant give", async () => {
    vi.stubGlobal("FileSystemDirectoryHandle", class {});
    const folder = fakeFolder();
    const delivery = await writeRunResultsToWorkingFolder(
      { label: "Riverbend quarterly", workingDirectoryHandle: folder.handle },
      runAt,
      new Blob([RESULTS_CSV]),
      fakePermission("granted"),
    );

    const fileName = runResultsFileName("Riverbend quarterly", runAt);
    expect(delivery).toEqual({
      kind: "written",
      fileName,
      directoryName: "Riverbend results",
    });
    expect(folder.written).toEqual([{ fileName, text: RESULTS_CSV }]);
  });

  test("writes nothing, and asks nothing, for an exchange holding no folder", async () => {
    const permission = fakePermission("granted");
    await expect(
      writeRunResultsToWorkingFolder(
        { label: "Riverbend quarterly", workingDirectoryHandle: undefined },
        runAt,
        new Blob([RESULTS_CSV]),
        permission,
      ),
    ).resolves.toEqual({ kind: "no-folder" });
    expect(permission.modes).toEqual([]);
  });

  test("writes nothing where this engine cannot follow the grant it holds", async () => {
    const folder = fakeFolder();
    await expect(
      writeRunResultsToWorkingFolder(
        { label: "Riverbend quarterly", workingDirectoryHandle: folder.handle },
        runAt,
        new Blob([RESULTS_CSV]),
        fakePermission("granted"),
      ),
    ).resolves.toEqual({ kind: "no-folder" });
    expect(folder.opened).toEqual([]);
  });
});

describe("removing the previous automatic backup from the folder", () => {
  const PREVIOUS = "alcove-backup-Riverbend-quarterly-2026-03-01T140000Z.json";

  /** A folder holding `files` as files and `directories` as directories,
   * refusing a lookup of anything else as the platform does. */
  function folderHolding(
    files: Array<string>,
    directories: Array<string> = [],
  ) {
    const names = new Set(files);
    const handle = {
      name: "Riverbend results",
      getFileHandle: (fileName: string) => {
        if (directories.includes(fileName))
          return Promise.reject(
            new DOMException("a directory", "TypeMismatchError"),
          );
        return names.has(fileName)
          ? Promise.resolve({})
          : Promise.reject(new DOMException("no entry", "NotFoundError"));
      },
      removeEntry: vi.fn((fileName: string) => {
        names.delete(fileName);
        return Promise.resolve();
      }),
    };
    return {
      names,
      handle,
      record: {
        workingDirectoryHandle: handle as unknown as FileSystemDirectoryHandle,
      },
    };
  }

  test("removes the named file and nothing else", async () => {
    vi.stubGlobal("FileSystemDirectoryHandle", class {});
    const folder = folderHolding([PREVIOUS, "kept-by-hand.json"]);
    const permission = fakePermission("granted");

    await expect(
      removeBackupFromWorkingFolder(folder.record, PREVIOUS, permission),
    ).resolves.toEqual({ kind: "removed" });
    expect([...folder.names]).toEqual(["kept-by-hand.json"]);
    expect(permission.modes).toEqual(["readwrite"]);
    expect(permission.requested).toBe(false);
  });

  test("reports a file already gone as absent", async () => {
    vi.stubGlobal("FileSystemDirectoryHandle", class {});
    const folder = folderHolding([]);
    await expect(
      removeBackupFromWorkingFolder(
        folder.record,
        PREVIOUS,
        fakePermission("granted"),
      ),
    ).resolves.toEqual({ kind: "absent" });
  });

  test("reports a record with no working folder as no-folder", async () => {
    await expect(
      removeBackupFromWorkingFolder({}, PREVIOUS, fakePermission("granted")),
    ).resolves.toEqual({ kind: "no-folder" });
  });

  test("leaves a directory under the name, and a folder it may not use, untouched", async () => {
    vi.stubGlobal("FileSystemDirectoryHandle", class {});
    const directory = folderHolding([], [PREVIOUS]);
    await expect(
      removeBackupFromWorkingFolder(
        directory.record,
        PREVIOUS,
        fakePermission("granted"),
      ),
    ).resolves.toMatchObject({ kind: "remove-failed" });
    expect(directory.handle.removeEntry).not.toHaveBeenCalled();

    const ungranted = folderHolding([PREVIOUS]);
    const permission = fakePermission("prompt");
    await expect(
      removeBackupFromWorkingFolder(ungranted.record, PREVIOUS, permission),
    ).resolves.toMatchObject({ kind: "remove-failed" });
    expect(ungranted.names.has(PREVIOUS)).toBe(true);
    expect(permission.requested).toBe(false);
  });
});

describe("a folder that cannot say whether it holds a name", () => {
  /** A folder refusing every lookup made without `create`, and taking every
   * write, over the file of that name it holds. */
  function undecidedFolder() {
    const created: Array<string> = [];
    const removed: Array<string> = [];
    const handle = {
      name: "Riverbend results",
      getFileHandle: (fileName: string, options?: { create?: boolean }) => {
        if (options?.create !== true)
          return Promise.reject(
            new DOMException("the disk did not answer", "NotReadableError"),
          );
        created.push(fileName);
        return Promise.resolve({
          createWritable: () => Promise.reject(new Error("the disk is full")),
        });
      },
      removeEntry: (fileName: string) => {
        removed.push(fileName);
        return Promise.resolve();
      },
    } as unknown as FileSystemDirectoryHandle;
    return { handle, created, removed };
  }

  test.each([
    [
      "results",
      (handle: FileSystemDirectoryHandle) =>
        writeResultsToWorkingDirectory(
          handle,
          "alcove-results-2026-03-01.csv",
          new Blob([RESULTS_CSV]),
          fakePermission("granted"),
        ),
    ],
    [
      "record",
      async (handle: FileSystemDirectoryHandle) =>
        writeRunRecordToWorkingFolder(
          { workingDirectoryHandle: handle },
          await builtDisclosure(),
          fakePermission("granted"),
        ),
    ],
    [
      "backup",
      (handle: FileSystemDirectoryHandle) =>
        writeBackupToWorkingFolder(
          { workingDirectoryHandle: handle },
          "alcove-backup-Riverbend.json",
          new Blob(["{}\n"]),
          fakePermission("granted"),
        ),
    ],
  ])(
    "takes no %s: nothing is overwritten or removed, and the write is reported as not made",
    async (_kind, write) => {
      vi.stubGlobal("FileSystemDirectoryHandle", class {});
      const folder = undecidedFolder();

      await expect(write(folder.handle)).resolves.toMatchObject({
        kind: "write-failed",
        error: { name: "NotReadableError" },
      });
      expect(folder.created).toEqual([]);
      expect(folder.removed).toEqual([]);
    },
  );
});

describe("a run's record in its working folder", () => {
  const STEM = "alcove-record-2026-07-01T09-00-00-000Z";

  function holding(folder: ReturnType<typeof fakeFolder>) {
    vi.stubGlobal("FileSystemDirectoryHandle", class {});
    return { workingDirectoryHandle: folder.handle };
  }

  test("goes in under the command line's names, keys first, never prompting", async () => {
    const audit = await builtDisclosure({ outcome: "receipt-swap-terminated" });
    const folder = fakeFolder();
    const permission = fakePermission("granted");

    await expect(
      writeRunRecordToWorkingFolder(holding(folder), audit, permission),
    ).resolves.toEqual({
      kind: "written",
      directoryName: "Riverbend results",
    });

    expect(folder.written.map((file) => file.fileName)).toEqual([
      `${STEM}.keys.json`,
      `${STEM}.json`,
      `${STEM}.terms.json`,
    ]);
    const [keys, record, terms] = folder.written.map(
      (file) => JSON.parse(file.text) as unknown,
    );
    expect(parseVerificationKeys(keys)).toEqual(audit.keys);
    expect(parseExchangeRecord(record)).toEqual(audit.record);
    expect(parseExchangeRecord(record).outcome).toBe("receipt-swap-terminated");
    expect(parseAgreedTerms(terms)).toEqual(audit.agreedTerms);
    expect(permission.requested).toBe(false);
    expect(new Set(permission.modes)).toEqual(new Set(["readwrite"]));
  });

  test.each([".json", ".keys.json", ".terms.json"])(
    "writes nothing beside a %s the folder already holds, so no run's keys sit beside another's record",
    async (held) => {
      const folder = fakeFolder(undefined, [`${STEM}${held}`]);
      const write = await writeRunRecordToWorkingFolder(
        holding(folder),
        await builtDisclosure(),
        fakePermission("granted"),
      );
      expect(write.kind).toBe("write-failed");
      expect(folder.written).toEqual([]);
      expect([...folder.names]).toEqual([`${STEM}${held}`]);
    },
  );

  test("keeps one run's three files together where two runs share a stamp", async () => {
    const [first, second] = [await builtDisclosure(), await builtDisclosure()];
    expect(first.record.bindingNonce).not.toBe(second.record.bindingNonce);
    const folder = fakeFolder();
    const record = holding(folder);

    const writes = await Promise.all(
      [first, second].map((audit) =>
        writeRunRecordToWorkingFolder(record, audit, fakePermission("granted")),
      ),
    );

    expect(writes.map(({ kind }) => kind)).toEqual(["written", "write-failed"]);
    const [keys, written] = folder.written.map(
      (file) => JSON.parse(file.text) as unknown,
    );
    expect(folder.written).toHaveLength(3);
    expect(parseVerificationKeys(keys)).toEqual(first.keys);
    expect(parseExchangeRecord(written)).toEqual(first.record);
  });

  test("says the files are not all there where only the keys landed", async () => {
    const folder = fakeFolder();
    const real = folder.handle;
    const refusing = {
      name: real.name,
      getFileHandle: (name: string, options?: { create?: boolean }) =>
        options?.create === true && name === `${STEM}.json`
          ? Promise.reject(new Error("the disk is full"))
          : real.getFileHandle(name, options),
      removeEntry: (name: string) => real.removeEntry(name),
    } as unknown as FileSystemDirectoryHandle;
    vi.stubGlobal("FileSystemDirectoryHandle", class {});

    const write = await writeRunRecordToWorkingFolder(
      { workingDirectoryHandle: refusing },
      await builtDisclosure(),
      fakePermission("granted"),
    );

    expect(write.kind).toBe("write-failed");
    expect([...folder.names]).toEqual([`${STEM}.keys.json`]);
  });

  test("classifies each way it can fail rather than rejecting", async () => {
    const audit = await builtDisclosure();
    await expect(
      writeRunRecordToWorkingFolder({}, audit, fakePermission("granted")),
    ).resolves.toEqual({ kind: "no-folder" });

    const ungranted = fakeFolder();
    const permission = fakePermission("prompt");
    await expect(
      writeRunRecordToWorkingFolder(holding(ungranted), audit, permission),
    ).resolves.toEqual({ kind: "ungranted", state: "prompt" });
    expect(permission.requested).toBe(false);
    expect(ungranted.opened).toEqual([]);

    const full = fakeFolder(new Error("the disk is full"));
    await expect(
      writeRunRecordToWorkingFolder(
        holding(full),
        audit,
        fakePermission("granted"),
      ),
    ).resolves.toMatchObject({ kind: "write-failed" });
    expect([...full.names]).toEqual([]);
  });

  test("shares its stamp with the run's results, which take the run's own instant without it", async () => {
    const runAt = "2026-07-01T09:00:07.000Z";
    const audit = await builtDisclosure();
    expect(runResultsFileName("Riverbend", runFilesStamp(audit, runAt))).toBe(
      "alcove-results-Riverbend-2026-07-01T09-00-00-000Z.csv",
    );
    expect(runFilesStamp(undefined, runAt)).toBe(runAt);
  });
});
