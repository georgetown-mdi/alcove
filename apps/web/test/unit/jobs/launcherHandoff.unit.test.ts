import { describe, expect, test } from "vitest";

import { resolveLauncher, withLauncher } from "@jobs/launcherHandoff";

import type { JobHandoff } from "@jobContract/jobHandoff";

const POSIX = {
  JOB_LAUNCHER_PATH: "/opt/alcove/start-alcove.sh",
  JOB_DATA_ROOT_HOST_PATH: "/home/dana/work",
};

const WINDOWS = {
  JOB_LAUNCHER_PATH: "C:\\alcove\\Start-Alcove.ps1",
  JOB_DATA_ROOT_HOST_PATH: "C:\\alcove\\work",
};

const WORKING_FOLDER_HANDOFF: JobHandoff = {
  mode: "exchange",
  channel: "filedrop",
  usedKeyFile: true,
  keyFileBesideConfiguration: true,
  credentialPasted: false,
  usedSigningIdentity: false,
  pathsAsRead: { credential: false, sharedDirectory: false, signing: false },
  bindPaths: [],
  template: {
    kind: "workingFolder",
    argv: ["alcove", "exchange", "clients.csv", "./"],
  },
};

describe("resolveLauncher", () => {
  test("names a POSIX launcher and each folder it passed", () => {
    expect(
      resolveLauncher({
        ...POSIX,
        JOB_INPUT_DIR_HOST_PATH: "/home/dana/input",
        JOB_RENDEZVOUS_DIR_HOST_PATH: "/home/dana/shared",
      }),
    ).toEqual({
      platform: "posix",
      launcherPath: "/opt/alcove/start-alcove.sh",
      dataRoot: "/home/dana/work",
      inputDir: "/home/dana/input",
      rendezvousDir: "/home/dana/shared",
      networkShare: false,
    });
  });

  test("names a Windows launcher, a network folder and the network-share flag", () => {
    expect(
      resolveLauncher({
        ...WINDOWS,
        JOB_RENDEZVOUS_DIR_HOST_PATH: "\\\\fs-04\\exchange\\in",
        JOB_RENDEZVOUS_OUTBOUND_DIR_HOST_PATH: "\\\\fs-04\\exchange\\out",
        JOB_LAUNCHER_NETWORK_SHARE: "1",
      }),
    ).toEqual({
      platform: "windows",
      launcherPath: "C:\\alcove\\Start-Alcove.ps1",
      dataRoot: "C:\\alcove\\work",
      rendezvousDir: "\\\\fs-04\\exchange\\in",
      rendezvousOutboundDir: "\\\\fs-04\\exchange\\out",
      networkShare: true,
    });
  });

  test("names none for a console started by hand", () => {
    expect(resolveLauncher({})).toBeUndefined();
    expect(
      resolveLauncher({ JOB_LAUNCHER_PATH: POSIX.JOB_LAUNCHER_PATH }),
    ).toBeUndefined();
    expect(
      resolveLauncher({
        JOB_DATA_ROOT_HOST_PATH: POSIX.JOB_DATA_ROOT_HOST_PATH,
      }),
    ).toBeUndefined();
  });

  test("names none where any folder is not an absolute path for the launcher's platform", () => {
    for (const env of [
      { ...POSIX, JOB_DATA_ROOT_HOST_PATH: "work" },
      { ...POSIX, JOB_LAUNCHER_PATH: "./start-alcove.sh" },
      { ...POSIX, JOB_INPUT_DIR_HOST_PATH: "C:\\input" },
      { ...WINDOWS, JOB_RENDEZVOUS_DIR_HOST_PATH: "/home/dana/shared" },
      { ...POSIX, JOB_RENDEZVOUS_DIR_HOST_PATH: "/home/dana/sh\nared" },
      { ...POSIX, JOB_DATA_ROOT_HOST_PATH: "/home/dana/\u202ework" },
      { ...POSIX, JOB_RENDEZVOUS_OUTBOUND_DIR_HOST_PATH: "/home/dana/out" },
      { ...WINDOWS, JOB_INPUT_DIR_HOST_PATH: "\\\\" },
    ])
      expect(resolveLauncher(env)).toBeUndefined();
  });

  test("names the volume the Windows launcher was started with", () => {
    expect(
      resolveLauncher({ ...WINDOWS, JOB_LAUNCHER_VOLUME_NAME: "alcove-two" })
        ?.volumeName,
    ).toBe("alcove-two");
    expect(resolveLauncher(WINDOWS)).not.toHaveProperty("volumeName");
    expect(
      resolveLauncher({ ...WINDOWS, JOB_LAUNCHER_VOLUME_NAME: "" }),
    ).not.toHaveProperty("volumeName");
    expect(
      resolveLauncher({ ...POSIX, JOB_LAUNCHER_VOLUME_NAME: "alcove-two" }),
    ).not.toHaveProperty("volumeName");
  });

  test("names none where the volume name holds a control or direction character", () => {
    for (const name of ["alcove\nsync", "alcove\u0000", "alcove\u202esync"])
      expect(
        resolveLauncher({ ...WINDOWS, JOB_LAUNCHER_VOLUME_NAME: name }),
      ).toBeUndefined();
  });

  test("reads the network-share flag on Windows alone", () => {
    expect(
      resolveLauncher({ ...POSIX, JOB_LAUNCHER_NETWORK_SHARE: "1" })
        ?.networkShare,
    ).toBe(false);
    expect(
      resolveLauncher({ ...WINDOWS, JOB_LAUNCHER_NETWORK_SHARE: "yes" })
        ?.networkShare,
    ).toBe(false);
  });
});

describe("withLauncher", () => {
  test("adds the launcher to a working-folder hand-off", () => {
    expect(withLauncher(WORKING_FOLDER_HANDOFF, POSIX).launcher).toEqual({
      platform: "posix",
      launcherPath: POSIX.JOB_LAUNCHER_PATH,
      dataRoot: POSIX.JOB_DATA_ROOT_HOST_PATH,
      networkShare: false,
    });
  });

  test("leaves the hand-off as it is without a launcher, or for another template", () => {
    expect(withLauncher(WORKING_FOLDER_HANDOFF, {})).toBe(
      WORKING_FOLDER_HANDOFF,
    );
    const command: JobHandoff = {
      ...WORKING_FOLDER_HANDOFF,
      template: { kind: "command", argv: ["alcove", "a.csv", "./"] },
    };
    expect(withLauncher(command, POSIX)).toBe(command);
  });
});
