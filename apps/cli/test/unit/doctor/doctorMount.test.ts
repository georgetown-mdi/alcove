import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { SIGNING_FOLDER_VARIABLE } from "@alcove/cli-contract/signing-identity-location";

import {
  MOUNT_CHECK_IDS,
  nodeMountFs,
  runMountChecks,
} from "../../../src/doctor/mount";
import type { MountFs } from "../../../src/doctor/mount";
import {
  overallOf,
  verdictJson,
  verdictLines,
} from "../../../src/doctor/verdict";
import type { DoctorReport } from "../../../src/doctor/verdict";
import { setPlatform } from "../../stubPlatform";

const MARKER = "alcove-check.txt";
const TOKEN = "abc123";
const INPUT = { marker: MARKER, token: TOKEN };

const created: string[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-mount-"));
  created.push(directory);
  return directory;
}

afterEach(() => {
  while (created.length > 0)
    fs.rmSync(created.pop() as string, { recursive: true, force: true });
});

function checkById(report: DoctorReport, id: string) {
  const check = report.checks.find((entry) => entry.id === id);
  if (check === undefined) throw new Error(`no check ${id} in the report`);
  return check;
}

describe("a mounted folder that behaves the way Alcove needs", () => {
  test("reports every check ok, in the fixed order", () => {
    const directory = tempDirectory();
    fs.writeFileSync(path.join(directory, MARKER), `${TOKEN}\n`);
    const report = runMountChecks(directory, INPUT);
    expect(report.checks.map((check) => check.id)).toEqual([
      ...MOUNT_CHECK_IDS,
    ]);
    expect(overallOf(report)).toBe("ok");
    for (const check of report.checks) expect(check.status).toBe("ok");
  });

  test("leaves nothing of its own behind, and consumes the marker", () => {
    const directory = tempDirectory();
    fs.writeFileSync(path.join(directory, MARKER), `${TOKEN}\n`);
    runMountChecks(directory, INPUT);
    expect(fs.readdirSync(directory)).toEqual([]);
  });
});

describe("the marker cross-check", () => {
  afterEach(() => vi.unstubAllEnvs());

  test("a missing marker means the mount and the probe are different folders", () => {
    vi.stubEnv(SIGNING_FOLDER_VARIABLE, "/run/signing");
    const report = runMountChecks(tempDirectory(), INPUT);
    const check = checkById(report, "marker");
    expect(check.status).toBe("fail");
    expect(check.meaning).toContain("different directories");
    expect(check.action).toContain("DFS");
    expect(overallOf(report)).toBe("fix_and_retry");
  });

  test("a marker from another run is a warning, not a failure", () => {
    const directory = tempDirectory();
    fs.writeFileSync(path.join(directory, MARKER), "someone-else\n");
    const report = runMountChecks(directory, INPUT);
    const check = checkById(report, "marker");
    expect(check.status).toBe("warn");
    expect(check.action).toContain(MARKER);
    expect(overallOf(report)).toBe("ok");
    // Another operator may be relying on it right now, so it stays.
    expect(fs.existsSync(path.join(directory, MARKER))).toBe(true);
  });

  test("without a marker and token the cross-check is skipped, not assumed", () => {
    const report = runMountChecks(tempDirectory(), {
      marker: "",
      token: "",
    });
    expect(checkById(report, "marker").status).toBe("skipped");
    expect(overallOf(report)).toBe("ok");
  });

  test.each([
    ["nothing", ""],
    ["a token alone", TOKEN],
  ])(
    "given %s, prints no row on the cross-check and keeps it in the verdict",
    (_given, token) => {
      const input = { marker: "", token };
      const report = runMountChecks(tempDirectory(), input);
      expect(verdictLines(report)).toEqual([
        expect.stringMatching(/^OK: .* is readable\.$/),
        "OK: wrote a file and renamed it into place.",
        "OK: the share refuses to create a file twice.",
        "OK: the share renames onto an existing file.",
        "",
        "ALL CHECKS PASSED",
      ]);
      expect(
        (
          JSON.parse(verdictJson(report)) as { checks: Array<{ id: string }> }
        ).checks.map(({ id }) => id),
      ).toEqual([...MOUNT_CHECK_IDS]);

      const stopped = verdictLines(
        runMountChecks(path.join(tempDirectory(), "absent"), input),
      );
      expect(
        stopped.filter((line) => /^(SKIP|MEANING: an)/.test(line)),
      ).toEqual([
        "SKIP: writing a file and renaming it into place - not run.",
        "SKIP: refusing to create a file twice - not run.",
        "SKIP: renaming onto an existing file - not run.",
        "MEANING: an earlier check failed and stopped the run.",
      ]);
    },
  );

  test("given a marker and no token, prints the row and says both are needed", () => {
    const lines = verdictLines(
      runMountChecks(tempDirectory(), { marker: MARKER, token: "" }),
    );
    expect(lines.slice(1, 4)).toEqual([
      "SKIP: this folder was not compared with the one `alcove doctor probe` tested.",
      "MEANING: SMB_MARKER is set and SMB_TOKEN is not, and the comparison needs",
      "         both.",
    ]);
  });

  test("the write checks still run when the marker is absent", () => {
    const report = runMountChecks(tempDirectory(), INPUT);
    expect(checkById(report, "write_rename").status).toBe("ok");
    expect(checkById(report, "exclusive_create").status).toBe("ok");
  });
});

describe("a folder that is not there", () => {
  test("is fatal rather than a verdict about the share", () => {
    const report = runMountChecks(
      path.join(tempDirectory(), "not-mounted"),
      INPUT,
    );
    const check = checkById(report, "mount_readable");
    expect(check.status).toBe("fail");
    expect(check.meaning).toContain("Nothing about the share itself");
    expect(overallOf(report)).toBe("fatal");
    expect(checkById(report, "write_rename").status).toBe("skipped");
    expect(report.checks.map((entry) => entry.id)).toEqual([
      ...MOUNT_CHECK_IDS,
    ]);
  });
});

test("a folder that cannot be read and may be an address is not named", () => {
  const report = runMountChecks("smb://user:SECRETZ@host/share", INPUT);
  expect(checkById(report, "mount_readable").summary).toBe(
    "the folder given could not be read (no such file or directory, ENOENT).",
  );
  expect(verdictJson(report)).not.toContain("SECRETZ");
  expect(verdictLines(report).join("\n")).not.toContain("SECRETZ");
});

describe("a network folder Windows gives an unnamed error for", () => {
  const SHARE = "//host/share/folder";
  let restore = (): void => {};
  afterEach(() => {
    restore();
    vi.unstubAllEnvs();
  });

  function reportOf(directory: string, code: string): DoctorReport {
    vi.stubEnv(SIGNING_FOLDER_VARIABLE, "");
    restore = setPlatform("win32");
    return runMountChecks(directory, INPUT, {
      ...nodeMountFs,
      readDirectory: () => {
        throw Object.assign(new Error(code), { code });
      },
    });
  }

  test("names a missing sign-in as a possible cause, and the account to check", () => {
    const report = reportOf(SHARE, "UNKNOWN");
    const check = checkById(report, "mount_readable");
    expect(check.summary).toBe(
      `${SHARE} could not be read (unknown error, UNKNOWN).`,
    );
    expect(check.meaning).toBe(
      "nothing about the share itself has been established. The account " +
        "running Alcove may have no sign-in to the share. Windows gave an " +
        "error that Alcove has no name for, so the cause may be something " +
        "else.",
    );
    expect(check.action).toBe(
      "run this check as the account that will run the exchange. That " +
        "account needs its own sign-in to the share, even if the folder " +
        "opens for you in File Explorer. If it has none, ask whoever runs " +
        "the file server to give it one. If it has one, check the path, and " +
        "that this computer can reach the file server. See " +
        "https://alcoveproject.org/docs/NATIVE_INSTALL#check-a-network-shared-folder",
    );
    expect(overallOf(report)).toBe("fatal");
  });

  test.each([
    [SHARE, "ENOENT"],
    ["C:/share", "UNKNOWN"],
  ])("%s failing with %s keeps the general words", (directory, code) => {
    const report = reportOf(directory, code);
    expect(checkById(report, "mount_readable").action).toMatch(
      /^check the path, and that this folder opens on this computer/,
    );
    expect(overallOf(report)).toBe("fatal");
  });
});

describe("shares whose semantics differ from a local disk", () => {
  test("one that does not refuse a second exclusive create asks for --lockless-rendezvous", () => {
    // O_EXCL is exactly what Alcove's rendezvous uses to decide which side goes
    // first, so a share that honours it only weakly is the case this catches.
    const permissive: MountFs = {
      ...nodeMountFs,
      createExclusive: (file) => fs.writeFileSync(file, ""),
    };
    const directory = tempDirectory();
    fs.writeFileSync(path.join(directory, MARKER), `${TOKEN}\n`);
    const report = runMountChecks(directory, INPUT, permissive);
    const check = checkById(report, "exclusive_create");
    expect(check.status).toBe("warn");
    expect(check.action).toContain("--lockless-rendezvous");
    expect(overallOf(report)).toBe("ok");
  });

  test("one that cannot create exclusively at all reports the check untested", () => {
    const refusing: MountFs = {
      ...nodeMountFs,
      createExclusive: () => {
        throw Object.assign(new Error("nope"), { code: "EPERM" });
      },
    };
    const report = runMountChecks(tempDirectory(), INPUT, refusing);
    const check = checkById(report, "exclusive_create");
    expect(check.status).toBe("skipped");
    expect(check.action).toContain("--lockless-rendezvous");
  });

  test("a second create failing with an I/O error is untested, not a refusal", () => {
    let creates = 0;
    const flaky: MountFs = {
      ...nodeMountFs,
      createExclusive: (file) => {
        creates += 1;
        if (creates === 2)
          throw Object.assign(new Error("i/o"), { code: "EIO" });
        nodeMountFs.createExclusive(file);
      },
    };
    const directory = tempDirectory();
    fs.writeFileSync(path.join(directory, MARKER), `${TOKEN}\n`);
    const report = runMountChecks(directory, INPUT, flaky);
    const check = checkById(report, "exclusive_create");
    expect(check.status).toBe("skipped");
    expect(check.summary).toContain("EIO");
    expect(check.action).toContain("--lockless-rendezvous");
    expect(fs.readdirSync(directory)).toEqual([]);
  });

  test("one that will not rename onto an existing file asks for the same flag", () => {
    const noClobber: MountFs = {
      ...nodeMountFs,
      rename: (from, to) => {
        if (fs.existsSync(to))
          throw Object.assign(new Error("exists"), { code: "EEXIST" });
        fs.renameSync(from, to);
      },
    };
    const directory = tempDirectory();
    fs.writeFileSync(path.join(directory, MARKER), `${TOKEN}\n`);
    const report = runMountChecks(directory, INPUT, noClobber);
    const check = checkById(report, "rename_onto_existing");
    expect(check.status).toBe("warn");
    expect(check.action).toContain("--lockless-rendezvous");
    // The plain write-then-rename still passed, so the folder is usable.
    expect(checkById(report, "write_rename").status).toBe("ok");
    expect(overallOf(report)).toBe("ok");
    expect(fs.readdirSync(directory)).toEqual([]);
  });

  test("one that mounts but refuses a write reports that, not a mount failure", () => {
    const readOnly: MountFs = {
      ...nodeMountFs,
      writeFile: () => {
        throw Object.assign(new Error("read-only"), { code: "EACCES" });
      },
    };
    const directory = tempDirectory();
    fs.writeFileSync(path.join(directory, MARKER), `${TOKEN}\n`);
    const report = runMountChecks(directory, INPUT, readOnly);
    expect(checkById(report, "mount_readable").status).toBe("ok");
    expect(checkById(report, "marker").status).toBe("ok");
    const check = checkById(report, "write_rename");
    expect(check.status).toBe("fail");
    expect(check.summary).toContain("EACCES");
    expect(overallOf(report)).toBe("fix_and_retry");
  });

  test("one where the rename test cannot be staged says renaming was not tested", () => {
    const noStaging: MountFs = {
      ...nodeMountFs,
      writeFile: (file, contents) => {
        if (path.basename(file) === ".alcove-a.tmp")
          throw Object.assign(new Error("denied"), { code: "EACCES" });
        fs.writeFileSync(file, contents);
      },
    };
    const directory = tempDirectory();
    fs.writeFileSync(path.join(directory, MARKER), `${TOKEN}\n`);
    const report = runMountChecks(directory, INPUT, noStaging);
    const check = checkById(report, "rename_onto_existing");
    expect(check.status).toBe("skipped");
    expect(check.meaning).toBe(
      "the files this check renames could not be created, so renaming was " +
        "not tested.",
    );
  });
});

describe("the real filesystem implementation", () => {
  test("createExclusive refuses a second create", () => {
    const file = path.join(tempDirectory(), "x");
    nodeMountFs.createExclusive(file);
    expect(() => nodeMountFs.createExclusive(file)).toThrow(
      expect.objectContaining({ code: "EEXIST" }),
    );
  });

  test("remove tolerates a file that is not there", () => {
    expect(() =>
      nodeMountFs.remove(path.join(tempDirectory(), "absent")),
    ).not.toThrow();
  });
});

describe("working names occupied by directories", () => {
  test.each([".alcove-w.tmp", ".alcove-w2.tmp"])(
    "a directory named %s blocks write_rename with a verdict, not a throw",
    (name) => {
      const directory = tempDirectory();
      fs.writeFileSync(path.join(directory, MARKER), `${TOKEN}\n`);
      fs.mkdirSync(path.join(directory, name));
      const report = runMountChecks(directory, INPUT);
      const check = checkById(report, "write_rename");
      expect(check.status).toBe("fail");
      expect(check.action).toContain(name);
      expect(report.checks.map((entry) => entry.id)).toEqual([
        ...MOUNT_CHECK_IDS,
      ]);
      expect(overallOf(report)).toBe("fix_and_retry");
    },
  );

  test.each([
    [".alcove-x.tmp", "exclusive_create"],
    [".alcove-a.tmp", "rename_onto_existing"],
    [".alcove-b.tmp", "rename_onto_existing"],
  ])("a directory named %s blocks only %s", (name, id) => {
    const directory = tempDirectory();
    fs.writeFileSync(path.join(directory, MARKER), `${TOKEN}\n`);
    fs.mkdirSync(path.join(directory, name));
    const report = runMountChecks(directory, INPUT);
    const check = checkById(report, id);
    expect(check.status).toBe("fail");
    expect(check.action).toContain(name);
    expect(checkById(report, "write_rename").status).toBe("ok");
    expect(report.checks.map((entry) => entry.id)).toEqual([
      ...MOUNT_CHECK_IDS,
    ]);
  });
});

describe("a matching marker that cannot be removed", () => {
  test("is a warning with a full verdict, not a crash", () => {
    const directory = tempDirectory();
    fs.writeFileSync(path.join(directory, MARKER), `${TOKEN}\n`);
    const refusesMarkerDelete: MountFs = {
      ...nodeMountFs,
      remove: (file) => {
        if (path.basename(file) === MARKER) throw new Error("EACCES");
        nodeMountFs.remove(file);
      },
    };
    const report = runMountChecks(directory, INPUT, refusesMarkerDelete);
    const check = checkById(report, "marker");
    expect(check.status).toBe("warn");
    expect(check.action).toContain(MARKER);
    expect(report.checks.map((entry) => entry.id)).toEqual([
      ...MOUNT_CHECK_IDS,
    ]);
    expect(fs.existsSync(path.join(directory, MARKER))).toBe(true);
  });
});

describe("every skipped record explains itself", () => {
  test("padded and inapplicable skips all have a meaning", () => {
    const reports = [
      runMountChecks(path.join(os.tmpdir(), "alcove-no-such-dir"), INPUT),
      runMountChecks(tempDirectory(), { marker: "", token: "" }),
    ];
    let skips = 0;
    for (const report of reports)
      for (const check of report.checks)
        if (check.status === "skipped") {
          skips += 1;
          expect(check.meaning).toBeDefined();
        }
    expect(skips).toBeGreaterThan(0);
  });

  test("a check a failure stopped the run before names itself", () => {
    const report = runMountChecks(
      path.join(os.tmpdir(), "alcove-no-such-dir"),
      INPUT,
    );
    const padded = report.checks.filter(
      (check) =>
        check.status === "skipped" && check.summary.endsWith("not run."),
    );
    expect(padded.map((check) => check.id)).toEqual([
      "marker",
      "write_rename",
      "exclusive_create",
      "rename_onto_existing",
    ]);
    // A summary of its own per check, so the run reports what the failure
    // cost rather than one sentence repeated.
    expect(new Set(padded.map((check) => check.summary)).size).toBe(
      padded.length,
    );
    expect(checkById(report, "write_rename").summary).toContain(
      "renaming it into place",
    );
    expect(new Set(padded.map((check) => check.meaning)).size).toBe(1);
    expect(padded[0].meaning).toBe(
      "an earlier check failed and stopped the run.",
    );
  });
});

describe("the marker token must match exactly", () => {
  test("a stale token that merely contains this run's is another run's marker", () => {
    const directory = tempDirectory();
    fs.writeFileSync(path.join(directory, MARKER), `kernel${TOKEN}\n`);
    const report = runMountChecks(directory, INPUT);
    expect(checkById(report, "marker").status).toBe("warn");
    expect(fs.existsSync(path.join(directory, MARKER))).toBe(true);
  });
});

describe("the wording in the container image and outside it", () => {
  afterEach(() => vi.unstubAllEnvs());

  const TROUBLESHOOTING_URL =
    "https://github.com/georgetown-mdi/alcove/blob/main/support/" +
    "windows-network-filedrop/troubleshooting.md";

  const readOnly: MountFs = {
    ...nodeMountFs,
    writeFile: () => {
      throw Object.assign(new Error("read-only"), { code: "EACCES" });
    },
  };

  const refusesMarkerDelete: MountFs = {
    ...nodeMountFs,
    remove: (file) => {
      if (path.basename(file) === MARKER) throw new Error("EACCES");
      nodeMountFs.remove(file);
    },
  };

  function directoryWithMarker(contents: string): string {
    const directory = tempDirectory();
    fs.writeFileSync(path.join(directory, MARKER), contents);
    return directory;
  }

  /** One run for each outcome whose text could name a container. */
  function troubledRuns() {
    const stale = directoryWithMarker("someone-else\n");
    const occupied = tempDirectory();
    for (const name of [".alcove-x.tmp", ".alcove-a.tmp"])
      fs.mkdirSync(path.join(occupied, name));
    return {
      unreadable: runMountChecks(path.join(tempDirectory(), "absent"), INPUT),
      noMarker: runMountChecks(tempDirectory(), INPUT),
      staleMarker: runMountChecks(stale, INPUT),
      writeRefused: runMountChecks(tempDirectory(), INPUT, readOnly),
      occupied: runMountChecks(occupied, INPUT),
      matched: runMountChecks(directoryWithMarker(`${TOKEN}\n`), INPUT),
      markerKept: runMountChecks(
        directoryWithMarker(`${TOKEN}\n`),
        INPUT,
        refusesMarkerDelete,
      ),
      notCompared: runMountChecks(tempDirectory(), { marker: "", token: "" }),
    };
  }

  test("outside the image no line asks for what only the probe reads", () => {
    vi.stubEnv(SIGNING_FOLDER_VARIABLE, "");
    for (const report of Object.values(troubledRuns())) {
      const printed = [...verdictLines(report), verdictJson(report)].join("\n");
      expect(printed).not.toMatch(
        /SMB_(SERVER|SHARE|PATH)|run `(alcove )?doctor probe|network checks|the mount\b|this mount\b/i,
      );
    }
  });

  test("outside the image no check says anything about a container", () => {
    vi.stubEnv(SIGNING_FOLDER_VARIABLE, "");
    const runs = troubledRuns();

    // The skipped cross-check says it is for the image, and is asserted below.
    expect(JSON.stringify({ ...runs, notCompared: undefined })).not.toMatch(
      /container|volume|mount reached|troubleshooting/i,
    );
    expect(checkById(runs.unreadable, "mount_readable").meaning).toBe(
      "the folder the exchange runs in is not there, is not a folder, or is " +
        "one this account cannot open, such as a shared folder it has no " +
        "sign-in to. Nothing about the share itself has been established.",
    );
    expect(checkById(runs.unreadable, "mount_readable").action).toBe(
      "check the path, and that this folder opens on this computer, in File " +
        "Explorer on Windows. The account that runs the exchange needs its " +
        "own sign-in to a shared folder, even if the folder opens for you. " +
        "If it has none, ask whoever runs the file server to give it one.",
    );
    expect(checkById(runs.noMarker, "marker").meaning).toBe(
      "SMB_MARKER and SMB_TOKEN are set, so this run looked for the file " +
        "`alcove doctor probe` leaves, and it is not here. The probe tested " +
        "another folder or did not run, or an earlier `alcove doctor mount` " +
        "removed the file.",
    );
    expect(checkById(runs.noMarker, "marker").action).toBe(
      "check that this path is the folder you share with your partner, then " +
        "clear SMB_MARKER and SMB_TOKEN and run this again. The other checks " +
        "do not use them.",
    );
    expect(checkById(runs.staleMarker, "marker").action).toBe(
      `to tell the two apart, delete ${MARKER} from this folder and see ` +
        "whether it comes back: if it does, someone else is setting up this " +
        "folder. Then clear SMB_MARKER and SMB_TOKEN and run this again.",
    );
    expect(checkById(runs.matched, "marker").summary).toBe(
      "this is the folder `alcove doctor probe` tested.",
    );
    expect(checkById(runs.markerKept, "marker").meaning).toBe(
      "this is the folder `alcove doctor probe` tested, and it refuses " +
        "deletes. Expect the write checks below to fail too.",
    );
    expect(checkById(runs.unreadable, "marker").summary).toBe(
      "matching the marker file - not run.",
    );
    expect(checkById(runs.staleMarker, "marker").meaning).toMatch(
      /The folder opens either way\.$/,
    );
    const refused = checkById(runs.writeRefused, "write_rename");
    expect(refused.meaning).toBe(
      "the folder opens but Alcove cannot write in it. Either the account " +
        "you are running as does not own the folder, or it can open the " +
        "folder but not create files in it, or the share is out of space.",
    );
    expect(refused.action).toBe(
      "check that your account may create and change files in this folder, " +
        "and that the share has free space.",
    );
    expect(checkById(runs.notCompared, "marker").meaning).toBe(
      "no marker file was named to compare with, which is normal outside the " +
        "container image.",
    );
  });

  test("in the image the checks name the volume, the container and the troubleshooting page", () => {
    vi.stubEnv(SIGNING_FOLDER_VARIABLE, "/run/signing");
    const runs = troubledRuns();

    expect(checkById(runs.unreadable, "mount_readable").action).toBe(
      "check that the volume is mounted at this path and that the container " +
        "was started with it attached.",
    );
    expect(checkById(runs.noMarker, "marker").meaning).toContain(
      "run `doctor probe` again first",
    );
    expect(checkById(runs.noMarker, "marker").action).toBe(
      "read the real path from the folder's Properties, DFS tab, and set " +
        "SMB_SERVER, SMB_SHARE, and SMB_PATH from it. See 'Reading the real " +
        `path from Windows' on the troubleshooting page, ${TROUBLESHOOTING_URL}`,
    );
    expect(checkById(runs.staleMarker, "marker").action).toBe(
      `to tell the two apart, delete ${MARKER} from the drop folder and run ` +
        "this again: if it comes back, you have company.",
    );
    expect(checkById(runs.matched, "marker").summary).toBe(
      "the mount and the network checks agree on this folder.",
    );
    expect(checkById(runs.markerKept, "marker").meaning).toBe(
      "the mount and the network checks agree on this folder, and this mount " +
        "refuses deletes. Expect the write checks below to fail too.",
    );
    expect(checkById(runs.unreadable, "marker").summary).toBe(
      "matching the file the network checks left behind - not run.",
    );
    expect(checkById(runs.staleMarker, "marker").meaning).toMatch(
      /The mount reached the folder either way\.$/,
    );
    const refused = checkById(runs.writeRefused, "write_rename");
    expect(refused.meaning).toBe(
      "the mount reached a folder but Alcove cannot write in it. Either the " +
        "account this container runs as does not own the folder, or it can " +
        "open the folder but not create files in it, or the share is out of " +
        "space.",
    );
    expect(refused.action).toBe(
      "see 'The folder cannot be written to' on the troubleshooting page, " +
        TROUBLESHOOTING_URL,
    );
    expect(checkById(runs.notCompared, "marker").meaning).toBe(
      "does not apply to the inputs given: no marker was supplied.",
    );
  });
});
