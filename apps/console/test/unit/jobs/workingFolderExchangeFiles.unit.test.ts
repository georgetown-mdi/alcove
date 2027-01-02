import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import {
  WorkingFolderFilesRefusedError,
  createWorkingFolderConfiguration,
  invitationIdOf,
  workingFolderExchangeFileDigests,
  workingFolderExchangeFilesMatch,
  workingFolderExchangeFilesPresent,
} from "@jobs/workingFolderExchangeFiles";
import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";

import { tempDataRoot } from "@alcove/testkit/scratchDirs";

import type { ExchangeFileDigests } from "@jobs/workingFolderExchangeFiles";

const SECRET = "A".repeat(43);
const CONFIG = "connection:\n  channel: webrtc\n";
const KEY = JSON.stringify({ sharedSecret: SECRET });
const ROTATED_KEY = JSON.stringify({ sharedSecret: "C".repeat(42) + "A" });

const roots: Array<string> = [];

afterEach(() => {
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

function folder(): string {
  const root = tempDataRoot("working-folder-files");
  roots.push(root);
  fs.mkdirSync(root, { recursive: true });
  return root;
}

function refusal(write: () => unknown): string | undefined {
  try {
    write();
  } catch (error) {
    if (error instanceof WorkingFolderFilesRefusedError) return error.fault;
    throw error;
  }
  return undefined;
}

/** Put the pair a mint leaves into `root`, and return its digests. */
function writePair(root: string): ExchangeFileDigests {
  fs.writeFileSync(path.join(root, JOB_FILE_NAMES.config), CONFIG);
  fs.writeFileSync(path.join(root, JOB_FILE_NAMES.key), KEY);
  const digests = workingFolderExchangeFileDigests(root);
  if (digests === undefined) throw new Error("the pair could not be read");
  return digests;
}

describe("createWorkingFolderConfiguration", () => {
  test("writes the configuration alone, owner-only, into an empty folder", () => {
    const root = folder();
    expect(createWorkingFolderConfiguration(root, CONFIG)).toBe(true);
    const configPath = path.join(root, JOB_FILE_NAMES.config);
    expect(fs.readFileSync(configPath, "utf8")).toBe(CONFIG);
    expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(root)).toEqual([JOB_FILE_NAMES.config]);
  });

  test("a link at alcove.yaml, live or dangling, is left and not followed", () => {
    const root = folder();
    const outside = path.join(root, "outside");
    fs.mkdirSync(outside);
    const live = path.join(outside, "live");
    fs.writeFileSync(live, "the operator's file\n");
    const configPath = path.join(root, JOB_FILE_NAMES.config);
    for (const target of [live, path.join(outside, "dangling")]) {
      fs.symlinkSync(target, configPath);
      expect(workingFolderExchangeFilesPresent(root)).toBe(true);
      expect(createWorkingFolderConfiguration(root, CONFIG)).toBe(false);
      expect(fs.readlinkSync(configPath)).toBe(target);
      fs.rmSync(configPath);
    }
    expect(fs.readFileSync(live, "utf8")).toBe("the operator's file\n");
    expect(fs.readdirSync(outside)).toEqual(["live"]);
  });

  test("a file created at the name while it is written is left, and none is written", () => {
    const root = folder();
    const configPath = path.join(root, JOB_FILE_NAMES.config);
    const link = fs.linkSync;
    const linking = vi.spyOn(fs, "linkSync").mockImplementation((...args) => {
      fs.writeFileSync(configPath, "the operator's file\n");
      link(...args);
    });
    try {
      expect(createWorkingFolderConfiguration(root, CONFIG)).toBe(false);
      expect(linking).toHaveBeenCalledTimes(1);
    } finally {
      linking.mockRestore();
    }
    expect(fs.readFileSync(configPath, "utf8")).toBe("the operator's file\n");
    expect(fs.readdirSync(root)).toEqual([JOB_FILE_NAMES.config]);
  });

  test("a missing folder is unwritable and is not made", () => {
    const missing = path.join(folder(), "missing");
    expect(
      refusal(() => createWorkingFolderConfiguration(missing, CONFIG)),
    ).toBe("unwritable");
    expect(fs.existsSync(missing)).toBe(false);
  });

  test("a folder that refuses the write is unwritable", () => {
    const root = folder();
    const notAFolder = path.join(root, "not-a-folder");
    fs.writeFileSync(notAFolder, "");
    expect(
      refusal(() => createWorkingFolderConfiguration(notAFolder, CONFIG)),
    ).toBe("unwritable");
  });

  test("a write that fails after the file is opened leaves no file behind", () => {
    const root = folder();
    const write = vi.spyOn(fs, "writeFileSync").mockImplementation(() => {
      throw Object.assign(new Error("no space left on device"), {
        code: "ENOSPC",
      });
    });
    try {
      expect(
        refusal(() => createWorkingFolderConfiguration(root, CONFIG)),
      ).toBe("unwritable");
      expect(write).toHaveBeenCalledTimes(1);
    } finally {
      write.mockRestore();
    }
    expect(fs.readdirSync(root)).toEqual([]);
  });
});

describe("workingFolderExchangeFilesMatch", () => {
  test("matches the bytes recorded, or a key file holding the invitation's original secret", () => {
    const root = folder();
    const written = writePair(root);
    const invitation = invitationIdOf(SECRET);
    expect(workingFolderExchangeFilesMatch(root, written, invitation)).toBe(
      true,
    );
    // The same secret in other bytes: the original secret still identifies it.
    fs.writeFileSync(
      path.join(root, JOB_FILE_NAMES.key),
      JSON.stringify({
        sharedSecret: SECRET,
        expires: "2030-01-01T00:00:00.000Z",
      }),
    );
    expect(workingFolderExchangeFilesMatch(root, written, invitation)).toBe(
      true,
    );
    expect(
      workingFolderExchangeFilesMatch(
        root,
        written,
        invitationIdOf("B".repeat(42) + "A"),
      ),
    ).toBe(false);
  });

  test("another configuration, another key, a missing file or a link does not match", () => {
    const root = folder();
    const written = writePair(root);
    const invitation = invitationIdOf(SECRET);
    const configPath = path.join(root, JOB_FILE_NAMES.config);
    const keyPath = path.join(root, JOB_FILE_NAMES.key);

    fs.writeFileSync(configPath, `${CONFIG}# edited\n`);
    expect(workingFolderExchangeFilesMatch(root, written, invitation)).toBe(
      false,
    );
    fs.writeFileSync(configPath, CONFIG);

    fs.writeFileSync(keyPath, ROTATED_KEY);
    expect(workingFolderExchangeFilesMatch(root, written, invitation)).toBe(
      false,
    );

    fs.rmSync(keyPath);
    expect(workingFolderExchangeFilesMatch(root, written, invitation)).toBe(
      false,
    );

    const copy = path.join(root, "copy");
    fs.writeFileSync(copy, KEY);
    fs.symlinkSync(copy, keyPath);
    expect(workingFolderExchangeFilesMatch(root, written, invitation)).toBe(
      false,
    );
  });
});
