import fs from "node:fs";

import { pathInFolder } from "@alcove/cli-contract/config-paths";
import { defaultSigningFolder } from "@alcove/cli-contract/signing-identity-location";
import {
  SHARE_SIGN_IN_POSSIBLE_CAUSE,
  SHARE_SIGN_IN_STEP,
} from "@alcove/failure-causes/checkProblem";

import {
  NATIVE_SHARE_CHECK_DOC_URL,
  windowsTroubleshootingSection,
} from "../docLinks";
import { missingDrive, noDriveFact, noDriveStep } from "../missingDrive";
import { isUnnamedNetworkFolderError } from "../networkFolder";
import type { SmbMountInput } from "./smbEnvironment";
import type { DoctorCheckRecord, DoctorReport } from "./verdict";
import { fail, ok, padSkipped, skipped, warn } from "./verdict";

// The kernel half of the file-drop checks: the operations Alcove's rendezvous
// is built on, run over the real mount rather than over smbclient, which refuses
// a rename onto an existing file whatever the server would have allowed. A share
// can pass every userspace check and still fail here, so both halves are run --
// and the marker cross-check is what proves they were looking at the same
// directory.

/**
 * The checks `doctor mount` reports, in order. Fixed, for the reason the probe's
 * list is: a check that did not run is `skipped`, never absent.
 */
export const MOUNT_CHECK_IDS = [
  "mount_readable",
  "marker",
  "write_rename",
  "exclusive_create",
  "rename_onto_existing",
] as const;

/**
 * What each check asks, in the words a check that did not run names itself by.
 * A run that stopped early costs the operator the checks below the failure, and
 * the report says which they were rather than repeating one sentence per id.
 */
const MOUNT_CHECK_NAMES: Record<(typeof MOUNT_CHECK_IDS)[number], string> = {
  mount_readable: "reading the mounted folder",
  marker: "matching the file the network checks left behind",
  write_rename: "writing a file and renaming it into place",
  exclusive_create: "refusing to create a file twice",
  rename_onto_existing: "renaming onto an existing file",
};

/** Working names the checks create and remove inside the mounted folder. */
const WRITE_NAME = ".alcove-w.tmp";
const WRITE_RENAMED_NAME = ".alcove-w2.tmp";
const EXCLUSIVE_NAME = ".alcove-x.tmp";
const RENAME_SOURCE_NAME = ".alcove-a.tmp";
const RENAME_TARGET_NAME = ".alcove-b.tmp";

/**
 * The filesystem operations the checks perform, injectable so a share that
 * answers differently from the local disk -- one that does not refuse an
 * exclusive create, one that will not rename onto an existing file -- can be
 * exercised without one.
 */
export interface MountFs {
  /** Throws unless `directory` exists and can be listed. */
  readDirectory(directory: string): string[];
  readFileUtf8(file: string): string;
  writeFile(file: string, contents: string): void;
  /**
   * Create `file`, failing if it already exists. This is `O_EXCL` on a real
   * open(2) -- the same call Alcove's rendezvous uses to decide which side goes
   * first, not a proxy for it -- so a share that does not honour the refusal is
   * caught here rather than at the start of an exchange.
   */
  createExclusive(file: string): void;
  rename(from: string, to: string): void;
  /** Best-effort removal; a file that is not there is not an error. */
  remove(file: string): void;
}

/** The real filesystem. */
export const nodeMountFs: MountFs = {
  readDirectory: (directory) => fs.readdirSync(directory),
  readFileUtf8: (file) => fs.readFileSync(file, "utf8"),
  writeFile: (file, contents) => fs.writeFileSync(file, contents),
  createExclusive: (file) => fs.closeSync(fs.openSync(file, "wx")),
  rename: (from, to) => fs.renameSync(from, to),
  remove: (file) => fs.rmSync(file, { force: true }),
};

function errorCode(err: unknown): string {
  return (err as NodeJS.ErrnoException).code ?? "unknown error";
}

/**
 * The words that differ between the container image, where the folder is a
 * volume, and a machine that opens the folder itself. Outside the image the
 * probe cannot run without `smbclient`, so no words there ask for it or for
 * the `SMB_*` variables only it reads.
 */
function wordingFor(inImage: boolean) {
  if (inImage)
    return {
      unreadableMeaning:
        "the folder the exchange runs in is not there, or is not a directory " +
        "this process can list. Nothing about the share itself has been " +
        "established.",
      unreadableAction:
        "check that the volume is mounted at this path and that the " +
        "container was started with it attached.",
      otherRunReached: "The mount reached the folder either way.",
      notComparedSummary:
        "no marker and token were supplied, so this folder was not " +
        "cross-checked against the one `alcove doctor probe` tested.",
      notComparedMeaning:
        "does not apply to the inputs given: no marker and token were " +
        "supplied.",
      markerCheckName: MOUNT_CHECK_NAMES.marker,
      markerMissingMeaning:
        "the file the network checks left behind is not visible here. Either " +
        "a previous `doctor mount` already consumed it - run `doctor probe` " +
        "again first - or the mount and those checks are pointing at " +
        "different directories: the server, share, or subfolder is wrong " +
        "somewhere, and a DFS path is the usual reason, because the " +
        "namespace and the real location can differ in all three.",
      markerMissingAction:
        "read the real path from the folder's Properties, DFS tab, and set " +
        "SMB_SERVER, SMB_SHARE, and SMB_PATH from it. See " +
        windowsTroubleshootingSection("Reading the real path from Windows"),
      staleMarkerAction: (marker: string) =>
        `to tell the two apart, delete ${marker} from the drop folder and ` +
        "run this again: if it comes back, you have company.",
      markerKeptMeaning:
        "the mount and the network checks agree on this folder, and this " +
        "mount refuses deletes. Expect the write checks below to fail too.",
      markerMatchedSummary:
        "the mount and the network checks agree on this folder.",
      writeRefusedMeaning:
        "the mount reached a folder but Alcove cannot write in it. Either " +
        "the account this container runs as does not own the folder, or it " +
        "can open the folder but not create files in it, or the share is " +
        "out of space.",
      writeRefusedAction:
        "see " +
        windowsTroubleshootingSection("The folder cannot be written to"),
    };
  return {
    unreadableMeaning:
      "the folder the exchange runs in is not there, is not a folder, or is " +
      "one this account cannot open, such as a shared folder it has no " +
      "sign-in to. Nothing about the share itself has been established.",
    unreadableAction:
      "check the path, and that this folder opens on this computer, in File " +
      "Explorer on Windows. The account that runs the exchange needs its own " +
      "sign-in to a shared folder, even if the folder opens for you. If it " +
      "has none, ask whoever runs the file server to give it one.",
    otherRunReached: "The folder opens either way.",
    notComparedSummary:
      "this check is for the container image, where `alcove doctor probe` " +
      "tests the folder first.",
    notComparedMeaning:
      "no marker file was named to compare with, which is normal outside the " +
      "container image.",
    markerCheckName: "matching the marker file",
    markerMissingMeaning:
      "SMB_MARKER and SMB_TOKEN are set, so this run looked for the file " +
      "`alcove doctor probe` leaves, and it is not here. The probe tested " +
      "another folder or did not run, or an earlier `alcove doctor mount` " +
      "removed the file.",
    markerMissingAction:
      "check that this path is the folder you share with your partner, then " +
      "clear SMB_MARKER and SMB_TOKEN and run this again. The other checks " +
      "do not use them.",
    staleMarkerAction: (marker: string) =>
      `to tell the two apart, delete ${marker} from this folder and see ` +
      "whether it comes back: if it does, someone else is setting up this " +
      "folder. Then clear SMB_MARKER and SMB_TOKEN and run this again.",
    markerKeptMeaning:
      "this is the folder `alcove doctor probe` tested, and it refuses " +
      "deletes. Expect the write checks below to fail too.",
    markerMatchedSummary: "this is the folder `alcove doctor probe` tested.",
    writeRefusedMeaning:
      "the folder opens but Alcove cannot write in it. Either the account " +
      "you are running as does not own the folder, or it can open the " +
      "folder but not create files in it, or the share is out of space.",
    writeRefusedAction:
      "check that your account may create and change files in this folder, " +
      "and that the share has free space.",
  };
}

/** What the check says of a folder it could not list, `err` being why. */
function unreadableWording(
  directory: string,
  err: unknown,
  wording: ReturnType<typeof wordingFor>,
): { meaning: string; action: string } {
  const drive =
    errorCode(err) === "ENOENT" ? missingDrive(directory) : undefined;
  if (drive !== undefined)
    return { meaning: noDriveFact(drive), action: noDriveStep("folder") };
  if (!isUnnamedNetworkFolderError(directory, err))
    return {
      meaning: wording.unreadableMeaning,
      action: wording.unreadableAction,
    };
  return {
    meaning:
      "nothing about the share itself has been established. " +
      SHARE_SIGN_IN_POSSIBLE_CAUSE,
    action:
      "run this check as the account that will run the exchange. " +
      `${SHARE_SIGN_IN_STEP} See ${NATIVE_SHARE_CHECK_DOC_URL}`,
  };
}

/** The marker cross-check: is the mounted folder the one the probe tested? */
function markerCheck(
  directory: string,
  input: SmbMountInput,
  mountFs: MountFs,
  wording: ReturnType<typeof wordingFor>,
): DoctorCheckRecord {
  if (input.marker === "" || input.token === "")
    return skipped("marker", wording.notComparedSummary, {
      meaning: wording.notComparedMeaning,
    });
  const markerPath = pathInFolder(directory, input.marker);
  let contents: string;
  try {
    contents = mountFs.readFileUtf8(markerPath);
  } catch {
    return fail(
      "marker",
      `${input.marker} is not in this folder.`,
      wording.markerMissingMeaning,
      wording.markerMissingAction,
    );
  }
  if (contents.trim() !== input.token)
    return warn(
      "marker",
      `${input.marker} is here but is not this run's file.`,
      "either someone else is setting up this same share right now, or an " +
        `earlier run left the file behind. ${wording.otherRunReached}`,
      wording.staleMarkerAction(input.marker),
    );
  // The mount check owns the marker's lifecycle: the probe leaves it, and this
  // is where it is consumed. A mount that matches but refuses the delete still
  // gets its verdict -- the write checks below own that diagnosis.
  try {
    mountFs.remove(markerPath);
  } catch {
    return warn(
      "marker",
      "the folders match, but the marker could not be removed.",
      wording.markerKeptMeaning,
      `remove ${input.marker} from the drop folder yourself once write ` +
        "access is fixed.",
    );
  }
  return ok("marker", wording.markerMatchedSummary);
}

/**
 * Run the mount-semantics checks against an already-mounted directory and
 * report a verdict. Every file it creates is removed before it returns.
 */
export function runMountChecks(
  directory: string,
  input: SmbMountInput,
  mountFs: MountFs = nodeMountFs,
): DoctorReport {
  const checks: DoctorCheckRecord[] = [];
  const wording = wordingFor(defaultSigningFolder().inImage);
  const at = (name: string): string => pathInFolder(directory, name);

  // A working name the checks cannot clear -- usually a directory someone left
  // in the shared drop folder, which best-effort remove() cannot take -- blocks
  // that one check, never the checks: the verdict document comes back whatever
  // the folder holds.
  const clearName = (name: string): boolean => {
    try {
      mountFs.remove(at(name));
      return true;
    } catch {
      return false;
    }
  };
  const occupied = (id: string, name: string): DoctorCheckRecord =>
    fail(
      id,
      `${name} is in this folder and cannot be removed.`,
      "something is occupying a name this check creates and removes - " +
        "usually a folder with the doctor's working name.",
      `remove ${name} from the drop folder and run this again.`,
    );

  try {
    mountFs.readDirectory(directory);
  } catch (err) {
    const { meaning, action } = unreadableWording(directory, err, wording);
    checks.push(
      fail(
        "mount_readable",
        `${directory} could not be read (${errorCode(err)}).`,
        meaning,
        action,
        { blocksRun: true },
      ),
    );
    return {
      mode: "mount",
      checks: padSkipped(checks, MOUNT_CHECK_IDS, {
        ...MOUNT_CHECK_NAMES,
        marker: wording.markerCheckName,
      }),
    };
  }
  checks.push(ok("mount_readable", `${directory} is readable.`));

  checks.push(markerCheck(directory, input, mountFs, wording));

  const writeBlocked = !clearName(WRITE_NAME)
    ? WRITE_NAME
    : !clearName(WRITE_RENAMED_NAME)
      ? WRITE_RENAMED_NAME
      : undefined;
  if (writeBlocked !== undefined) {
    checks.push(occupied("write_rename", writeBlocked));
    return {
      mode: "mount",
      checks: padSkipped(checks, MOUNT_CHECK_IDS, MOUNT_CHECK_NAMES),
    };
  }
  try {
    // Write under a temporary name and rename into place, which is what Alcove
    // does for every message: read access alone is not enough, and neither is
    // create-without-rename.
    mountFs.writeFile(at(WRITE_NAME), "Alcove write probe\n");
    mountFs.rename(at(WRITE_NAME), at(WRITE_RENAMED_NAME));
    mountFs.remove(at(WRITE_RENAMED_NAME));
    checks.push(ok("write_rename", "wrote a file and renamed it into place."));
  } catch (err) {
    checks.push(
      fail(
        "write_rename",
        `could not write and rename in this folder (${errorCode(err)}).`,
        wording.writeRefusedMeaning,
        wording.writeRefusedAction,
      ),
    );
    clearName(WRITE_NAME);
    clearName(WRITE_RENAMED_NAME);
    return {
      mode: "mount",
      checks: padSkipped(checks, MOUNT_CHECK_IDS, MOUNT_CHECK_NAMES),
    };
  }

  if (!clearName(EXCLUSIVE_NAME)) {
    checks.push(occupied("exclusive_create", EXCLUSIVE_NAME));
  } else {
    runExclusiveCreate();
  }

  const renameBlocked = !clearName(RENAME_SOURCE_NAME)
    ? RENAME_SOURCE_NAME
    : !clearName(RENAME_TARGET_NAME)
      ? RENAME_TARGET_NAME
      : undefined;
  if (renameBlocked !== undefined) {
    checks.push(occupied("rename_onto_existing", renameBlocked));
  } else {
    runRenameOntoExisting();
  }

  return { mode: "mount", checks };

  function runExclusiveCreate(): void {
    const untestable = (summary: string): DoctorCheckRecord =>
      skipped("exclusive_create", summary, {
        meaning:
          "the check was attempted and could not be completed: Alcove " +
          "uses an exclusive create to decide which side goes first, and " +
          "this share would not stage one.",
        action:
          "if the exchange hangs at the start, pass --lockless-rendezvous on " +
          "both sides.",
      });
    let created = false;
    try {
      mountFs.createExclusive(at(EXCLUSIVE_NAME));
      created = true;
    } catch {
      checks.push(untestable("could not test exclusive create on this share."));
    }
    if (created) {
      // Only EEXIST is the refusal under test; any other error on the second
      // create (EIO, ESTALE, EACCES) says nothing about it.
      let secondCreateError: string | undefined;
      try {
        mountFs.createExclusive(at(EXCLUSIVE_NAME));
      } catch (err) {
        secondCreateError = errorCode(err);
      }
      checks.push(
        secondCreateError === "EEXIST"
          ? ok("exclusive_create", "the share refuses to create a file twice.")
          : secondCreateError !== undefined
            ? untestable(
                `the second create failed with ${secondCreateError} rather ` +
                  "than as a file that already exists.",
              )
            : warn(
                "exclusive_create",
                "this share does not refuse to create a file that already exists.",
                "Alcove uses that refusal to decide which side goes first, so " +
                  "without it both sides can believe they did.",
                "pass --lockless-rendezvous on BOTH sides of the exchange.",
              ),
      );
      clearName(EXCLUSIVE_NAME);
    }
  }

  function runRenameOntoExisting(): void {
    try {
      mountFs.writeFile(at(RENAME_SOURCE_NAME), "a\n");
      mountFs.writeFile(at(RENAME_TARGET_NAME), "b\n");
      try {
        mountFs.rename(at(RENAME_SOURCE_NAME), at(RENAME_TARGET_NAME));
        checks.push(
          ok(
            "rename_onto_existing",
            "the share renames onto an existing file.",
          ),
        );
      } catch {
        checks.push(
          warn(
            "rename_onto_existing",
            "this share will not rename a file onto an existing one.",
            "Alcove does that when two sides meet at once.",
            "pass --lockless-rendezvous on BOTH sides of the exchange.",
          ),
        );
      }
    } catch (err) {
      checks.push(
        skipped(
          "rename_onto_existing",
          `could not stage the rename test (${errorCode(err)}).`,
          {
            meaning:
              "the files this check renames could not be created, so renaming " +
              "was not tested.",
          },
        ),
      );
    } finally {
      clearName(RENAME_SOURCE_NAME);
      clearName(RENAME_TARGET_NAME);
    }
  }
}
