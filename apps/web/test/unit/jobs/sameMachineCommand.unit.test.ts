import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { afterEach, describe, expect, test, vi } from "vitest";

import { getLogger } from "@alcove/core";

import {
  INPUT_FOLDER_PLACEHOLDER,
  sameMachineRunLines,
  sameMachineWindowsArgv,
  withSameMachineLines,
} from "@jobs/sameMachineCommand";
import { resolveConsoleMounts, warnConsoleMounts } from "@jobs/consoleMounts";
import { sameMachineCredentialStep } from "@psi/managed/recurringHandoff";

import type { ConsoleMount, ConsoleMounts } from "@jobs/consoleMounts";
import type { JobHandoff } from "@jobContract/jobHandoff";

const IMAGE = "docker.io/gumdi/alcove:1.2.3";

/** `mounts`, with the input read from the input mount where there is one. */
function over(mounts: ReadonlyArray<ConsoleMount>): ConsoleMounts {
  const input = mounts.find(({ folder }) => folder === "input");
  return input !== undefined
    ? { mounts: [...mounts], inputPath: input.path }
    : { mounts: [...mounts] };
}
const ARGV = [
  "alcove",
  "exchange",
  "--log-file=exchange.log",
  "clients.csv",
  "./",
];

const DOCKER_USER = '--user "$(id -u):$(id -g)"';

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the same-machine commands", () => {
  test("name the host paths the launcher passed, for Linux and macOS alone", () => {
    const lines = sameMachineRunLines(
      ARGV,
      over([
        { folder: "working", path: "/data", hostPath: "/home/op/work" },
        { folder: "input", path: "/input", hostPath: "/home/op/in" },
        { folder: "shared", path: "/rendezvous", hostPath: "/home/op/share" },
      ]),
      IMAGE,
    );
    const run =
      `docker run --rm ${DOCKER_USER} --workdir /data ` +
      "--mount type=bind,src=/home/op/work,dst=/data " +
      "--mount type=bind,src=/home/op/in,dst=/input,readonly " +
      "--mount type=bind,src=/home/op/share,dst=/rendezvous " +
      `${IMAGE} exchange --log-file=exchange.log /input/clients.csv ./`;
    const podmanRun = run
      .replace("docker", "podman")
      .replace(DOCKER_USER, "--userns=keep-id:uid=1000,gid=1000");
    expect(lines).toEqual({
      posix: {
        runCommand: run,
        cronLine: `0 2 * * * /usr/bin/${run}`,
        podmanRunCommand: podmanRun,
        podmanCronLine: `0 2 * * * /usr/bin/${podmanRun}`,
      },
      placeholders: [],
      volumes: [],
      inputFolder: true,
    });
  });

  test("mount a named volume by name where the console mounts it, with no placeholder for it", () => {
    const lines = sameMachineRunLines(
      ARGV,
      over([
        { folder: "working", path: "/data", hostPath: "C:\\Users\\op\\work" },
        { folder: "shared", path: "/rendezvous", hostVolume: "alcove-sync" },
      ]),
      IMAGE,
    );
    expect(lines.posix).toBeUndefined();
    expect(lines.windows?.runCommand).toBe(
      "docker run --rm --workdir /data " +
        '--mount "type=bind,src=C:\\Users\\op\\work,dst=/data" ' +
        '--mount "type=volume,src=alcove-sync,dst=/rendezvous" ' +
        `${IMAGE} exchange "--log-file=exchange.log" clients.csv ./`,
    );
    expect(lines.placeholders).toEqual([]);
    expect(lines.volumes).toEqual(["alcove-sync"]);
  });

  test("start the Task Scheduler line in the profile folder where the working folder is a volume", () => {
    const lines = sameMachineRunLines(
      ARGV,
      over([{ folder: "working", path: "/data", hostVolume: "work" }]),
      IMAGE,
    );
    expect(lines.posix?.runCommand).toContain(
      "--mount type=volume,src=work,dst=/data ",
    );
    expect(lines.windows?.taskSchedulerLine).toContain("cd /d ");
    expect(lines.windows?.taskSchedulerLine).toContain("%USERPROFILE%");
    expect(lines.placeholders).toEqual([]);
  });

  test("start in the working folder's own container path, not the mount point of the volume it is within", () => {
    const env = {
      JOB_DATA_ROOT: "/data/sub",
      JOB_DATA_ROOT_HOST_VOLUME: "vol/sub",
    };
    const consoleMounts = resolveConsoleMounts(env);
    expect(consoleMounts).toEqual({
      mounts: [{ folder: "working", path: "/data", hostVolume: "vol" }],
      workdir: "/data/sub",
    });
    const lines = sameMachineRunLines(ARGV, consoleMounts!, IMAGE);
    expect(lines.posix?.runCommand).toContain(
      "--workdir /data/sub --mount type=volume,src=vol,dst=/data ",
    );
    expect(
      sameMachineWindowsArgv(ARGV, consoleMounts!, IMAGE).slice(0, 5),
    ).toEqual(["docker", "run", "--rm", "--workdir", "/data/sub"]);
  });

  test("read the input from an input folder inside the working folder's mount", () => {
    const lines = sameMachineRunLines(
      ARGV,
      {
        mounts: [{ folder: "working", path: "/data/jobs" }],
        inputPath: "/data/jobs/input",
      },
      IMAGE,
    );
    expect(lines.posix?.runCommand).toMatch(
      / exchange --log-file=exchange.log \/data\/jobs\/input\/clients.csv \.\/$/,
    );
    expect(lines.posix?.runCommand).not.toContain("dst=/data/jobs/input");
    expect(lines.inputFolder).toBe(true);
  });

  test("name a placeholder for each folder with no host path, in both platforms' lines", () => {
    const lines = sameMachineRunLines(
      ARGV,
      over([
        { folder: "working", path: "/data" },
        { folder: "secrets", path: "/run/secrets" },
      ]),
      IMAGE,
    );
    expect(lines.posix?.runCommand).toContain(
      '--mount "type=bind,src=/path/to/your/working-folder,dst=/data"',
    );
    expect(lines.posix?.runCommand).toContain(
      '--mount "type=bind,src=/path/to/your/secrets-folder,dst=/run/secrets,readonly"',
    );
    expect(lines.windows?.runCommand).toBe(
      "docker run --rm --workdir /data " +
        '--mount "type=bind,src=C:\\path\\to\\your\\working-folder,dst=/data" ' +
        '--mount "type=bind,src=C:\\path\\to\\your\\secrets-folder,dst=/run/secrets,readonly" ' +
        `${IMAGE} exchange "--log-file=exchange.log" clients.csv ./`,
    );
    expect(lines.windows?.taskSchedulerLine).toContain(
      'cd /d ""C:\\path\\to\\your\\working-folder""',
    );
    expect(lines.placeholders).toEqual([
      "/path/to/your/working-folder",
      "/path/to/your/secrets-folder",
      "C:\\path\\to\\your\\working-folder",
      "C:\\path\\to\\your\\secrets-folder",
    ]);
    expect(lines.inputFolder).toBe(false);
  });

  test("name a placeholder only for the folders the launcher passed no host path for", () => {
    const lines = sameMachineRunLines(
      ARGV,
      over([
        { folder: "working", path: "/data", hostPath: "/home/op/work" },
        { folder: "input", path: "/input" },
      ]),
      IMAGE,
    );
    expect(lines.windows).toBeUndefined();
    expect(lines.placeholders).toEqual([INPUT_FOLDER_PLACEHOLDER]);
    expect(lines.posix?.runCommand).toContain(
      "--mount type=bind,src=/home/op/work,dst=/data " +
        '--mount "type=bind,src=/path/to/your/input-folder,dst=/input,readonly"',
    );
  });

  test("are for Windows alone where the launcher passed a drive path", () => {
    const lines = sameMachineRunLines(
      ARGV,
      over([
        { folder: "working", path: "/data", hostPath: "C:\\Users\\op\\work" },
        { folder: "shared", path: "/rendezvous" },
        { folder: "outbound", path: "/rendezvous-out" },
      ]),
      IMAGE,
    );
    expect(lines.posix).toBeUndefined();
    expect(lines.windows?.runCommand).toBe(
      "docker run --rm --workdir /data " +
        '--mount "type=bind,src=C:\\Users\\op\\work,dst=/data" ' +
        '--mount "type=bind,src=C:\\path\\to\\your\\inbound-directory,dst=/rendezvous" ' +
        '--mount "type=bind,src=C:\\path\\to\\your\\outbound-directory,dst=/rendezvous-out" ' +
        `${IMAGE} exchange "--log-file=exchange.log" clients.csv ./`,
    );
    expect(lines.windows?.taskSchedulerLine).toContain(
      'cd /d ""C:\\Users\\op\\work""',
    );
    expect(lines.placeholders).toEqual([
      "C:\\path\\to\\your\\inbound-directory",
      "C:\\path\\to\\your\\outbound-directory",
    ]);
  });

  test("read an input named with a leading dash from the input folder by its path", () => {
    const argv = [
      "alcove",
      "exchange",
      "--log-file=exchange.log",
      "./-x.csv",
      "./",
    ];
    expect(
      sameMachineWindowsArgv(
        argv,
        over([
          { folder: "working", path: "/data" },
          { folder: "input", path: "/input" },
        ]),
        IMAGE,
      ).slice(-2),
    ).toEqual(["/input/-x.csv", "./"]);
  });
});

describe("a host path with a space, $, ', ! and % in it", () => {
  const SHELLS = ["/bin/sh", "/bin/bash"];
  const HOST_PATH = "/srv/it's $HOME !x 100%d";
  const MOUNTS: ReadonlyArray<ConsoleMount> = [
    { folder: "working", path: "/data", hostPath: HOST_PATH },
    { folder: "input", path: "/input", hostPath: `${HOST_PATH}/in` },
  ];

  let stubs: string | undefined;
  afterEach(() => {
    if (stubs !== undefined) rmSync(stubs, { recursive: true, force: true });
    stubs = undefined;
  });

  /** A folder holding `docker` and `podman` stand-ins that print each argument
   * they receive on its own line. */
  function standIns(): string {
    stubs = mkdtempSync(join(tmpdir(), "alcove-same-machine-"));
    for (const program of ["docker", "podman"]) {
      const file = join(stubs, program);
      writeFileSync(
        file,
        '#!/bin/sh\nfor a in "$@"; do printf "%s\\n" "$a"; done\n',
      );
      chmodSync(file, 0o755);
    }
    return stubs;
  }

  /** The arguments `command` hands its program under `shell`, with the
   * stand-ins first on the PATH. */
  function argumentsUnder(shell: string, command: string, folder: string) {
    return execFileSync(shell, ["-c", command], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${folder}:${process.env.PATH ?? ""}` },
    })
      .split("\n")
      .slice(0, -1);
  }

  /** The command of a cron line, as cron hands it to the shell, with its
   * program by absolute path changed to the stand-in. */
  function cronCommand(line: string | undefined, folder: string): string {
    if (line === undefined) throw new Error("no cron line");
    return line
      .replace(/^(\S+ ){5}/, "")
      .replaceAll("\\%", "%")
      .replace(/^\/usr\/bin\//, `${folder}/`);
  }

  const operatorAccount = () =>
    `${execFileSync("id", ["-u"], { encoding: "utf8" }).trim()}:` +
    execFileSync("id", ["-g"], { encoding: "utf8" }).trim();

  test.each(SHELLS)(
    "reaches docker and podman as one argument from each line under %s",
    (shell) => {
      const folder = standIns();
      const lines = sameMachineRunLines(ARGV, over(MOUNTS), IMAGE);
      const mounts = [
        "--workdir",
        "/data",
        "--mount",
        `type=bind,src=${HOST_PATH},dst=/data`,
        "--mount",
        `type=bind,src=${HOST_PATH}/in,dst=/input,readonly`,
        IMAGE,
        "exchange",
        "--log-file=exchange.log",
        "/input/clients.csv",
        "./",
      ];
      const docker = ["run", "--rm", "--user", operatorAccount(), ...mounts];
      const podman = [
        "run",
        "--rm",
        "--userns=keep-id:uid=1000,gid=1000",
        ...mounts,
      ];
      expect(
        argumentsUnder(shell, lines.posix?.runCommand ?? "", folder),
      ).toEqual(docker);
      expect(
        argumentsUnder(
          shell,
          cronCommand(lines.posix?.cronLine, folder),
          folder,
        ),
      ).toEqual(docker);
      expect(
        argumentsUnder(shell, lines.posix?.podmanRunCommand ?? "", folder),
      ).toEqual(podman);
      expect(
        argumentsUnder(
          shell,
          cronCommand(lines.posix?.podmanCronLine, folder),
          folder,
        ),
      ).toEqual(podman);
    },
  );

  test("is escaped for cron in the cron lines", () => {
    const lines = sameMachineRunLines(ARGV, over(MOUNTS), IMAGE);
    expect(lines.posix?.cronLine).toContain("100\\%d");
    expect(lines.posix?.runCommand).not.toContain("\\%");
  });
});

describe("the console's mounts, read from its launch settings", () => {
  const BASE = { JOB_DATA_ROOT: "/data" };

  test("list the working folder alone where nothing else is set", () => {
    expect(resolveConsoleMounts(BASE)).toEqual({
      mounts: [{ folder: "working", path: "/data" }],
    });
  });

  test("list each folder set by its own variable, with the host path passed for it, trimmed", () => {
    expect(
      resolveConsoleMounts({
        ...BASE,
        JOB_DATA_ROOT_HOST_PATH: " /home/op/work\n",
        JOB_INPUT_DIR: "/input",
        JOB_INPUT_DIR_HOST_PATH: "/home/op/in",
        JOB_RENDEZVOUS_DIR: "/rendezvous",
        JOB_RENDEZVOUS_DIR_HOST_PATH: "/home/op/share",
        JOB_RENDEZVOUS_OUTBOUND_DIR: "/rendezvous-out",
        JOB_RENDEZVOUS_OUTBOUND_DIR_HOST_PATH: "/home/op/out",
        JOB_SECRETS_DIR: "/run/secrets",
        JOB_SECRETS_DIR_HOST_PATH: "/home/op/secrets",
      }),
    ).toEqual({
      mounts: [
        { folder: "working", path: "/data", hostPath: "/home/op/work" },
        { folder: "input", path: "/input", hostPath: "/home/op/in" },
        { folder: "shared", path: "/rendezvous", hostPath: "/home/op/share" },
        {
          folder: "outbound",
          path: "/rendezvous-out",
          hostPath: "/home/op/out",
        },
        {
          folder: "secrets",
          path: "/run/secrets",
          hostPath: "/home/op/secrets",
        },
      ],
      inputPath: "/input",
    });
  });

  test("leave out a folder inside a listed one unless it has a host path of its own, and still read the input from it", () => {
    expect(
      resolveConsoleMounts({
        JOB_DATA_ROOT: "/data/jobs",
        JOB_INPUT_DIR: "/data/jobs/input",
        JOB_RENDEZVOUS_DIR: "/data/jobs/share",
        JOB_RENDEZVOUS_DIR_HOST_PATH: "/home/op/share",
      }),
    ).toEqual({
      mounts: [
        { folder: "working", path: "/data/jobs" },
        {
          folder: "shared",
          path: "/data/jobs/share",
          hostPath: "/home/op/share",
        },
      ],
      inputPath: "/data/jobs/input",
    });
  });

  test("read no input folder where it is the working folder", () => {
    expect(resolveConsoleMounts({ ...BASE, JOB_INPUT_DIR: "/data" })).toEqual({
      mounts: [{ folder: "working", path: "/data" }],
    });
  });

  test("mount a volume passed for a folder at that folder, and a host path in its place where both are passed", () => {
    expect(
      resolveConsoleMounts({
        ...BASE,
        JOB_DATA_ROOT_HOST_PATH: "/home/op/work",
        JOB_DATA_ROOT_HOST_VOLUME: "work",
        JOB_RENDEZVOUS_DIR: "/rendezvous",
        JOB_RENDEZVOUS_DIR_HOST_VOLUME: " alcove-sync ",
      })?.mounts,
    ).toEqual([
      { folder: "working", path: "/data", hostPath: "/home/op/work" },
      { folder: "shared", path: "/rendezvous", hostVolume: "alcove-sync" },
    ]);
  });

  test("mount a pair's one volume once, where the folders within it end their container paths", () => {
    expect(
      resolveConsoleMounts({
        ...BASE,
        JOB_RENDEZVOUS_DIR: "/rendezvous/shares/from-clinic",
        JOB_RENDEZVOUS_DIR_HOST_VOLUME: "alcove-sync/shares/from-clinic",
        JOB_RENDEZVOUS_OUTBOUND_DIR: "/rendezvous/shares/to-clinic",
        JOB_RENDEZVOUS_OUTBOUND_DIR_HOST_VOLUME: "alcove-sync/shares/to-clinic",
      })?.mounts,
    ).toEqual([
      { folder: "working", path: "/data" },
      { folder: "shared", path: "/rendezvous", hostVolume: "alcove-sync" },
    ]);
  });

  test("read a volume it cannot mount as unset, and warn naming the variable alone", () => {
    const env = {
      ...BASE,
      VITE_DEPLOYMENT_PROFILE: "console",
      JOB_INPUT_DIR: "/input",
      JOB_INPUT_DIR_HOST_VOLUME: "-not-a-volume",
      JOB_RENDEZVOUS_DIR: "/rendezvous/from-clinic",
      JOB_RENDEZVOUS_DIR_HOST_VOLUME: "alcove-sync/to-clinic",
      JOB_SECRETS_DIR: "/run/secrets",
      JOB_SECRETS_DIR_HOST_VOLUME: "keys/../secrets",
    };
    expect(resolveConsoleMounts(env)?.mounts).toEqual([
      { folder: "working", path: "/data" },
      { folder: "input", path: "/input" },
      { folder: "shared", path: "/rendezvous/from-clinic" },
      { folder: "secrets", path: "/run/secrets" },
    ]);
    const warn = vi
      .spyOn(getLogger("job-api"), "warn")
      .mockImplementation(() => undefined);
    warnConsoleMounts(env);
    const warnings = warn.mock.calls.map(([message]) => String(message));
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toMatch(/^JOB_INPUT_DIR_HOST_VOLUME is not a volume/);
    expect(warnings[1]).toMatch(
      /^JOB_RENDEZVOUS_DIR_HOST_VOLUME names a path within the volume/,
    );
    expect(warnings[2]).toMatch(/^JOB_SECRETS_DIR_HOST_VOLUME is not a volume/);
    for (const message of warnings) expect(message).not.toContain("clinic");
  });

  test("give a folder whose volume differs from the one at its mount point a placeholder, and warn naming the variable alone", () => {
    const env = {
      ...BASE,
      VITE_DEPLOYMENT_PROFILE: "console",
      JOB_RENDEZVOUS_DIR: "/r/a",
      JOB_RENDEZVOUS_DIR_HOST_VOLUME: "va/a",
      JOB_RENDEZVOUS_OUTBOUND_DIR: "/r/b",
      JOB_RENDEZVOUS_OUTBOUND_DIR_HOST_VOLUME: "vb/b",
    };
    const consoleMounts = resolveConsoleMounts(env);
    expect(consoleMounts?.mounts).toEqual([
      { folder: "working", path: "/data" },
      { folder: "shared", path: "/r", hostVolume: "va" },
      { folder: "outbound", path: "/r/b" },
    ]);
    const lines = sameMachineRunLines(ARGV, consoleMounts!, IMAGE);
    expect(lines.volumes).toEqual(["va"]);
    expect(lines.placeholders).toContain("/path/to/your/outbound-directory");
    expect(lines.posix?.runCommand).toContain(
      "--mount type=volume,src=va,dst=/r " +
        '--mount "type=bind,src=/path/to/your/outbound-directory,dst=/r/b"',
    );
    expect(lines.posix?.runCommand).not.toContain("vb");
    const warn = vi
      .spyOn(getLogger("job-api"), "warn")
      .mockImplementation(() => undefined);
    warnConsoleMounts(env);
    const warnings = warn.mock.calls.map(([message]) => String(message));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(
      /^JOB_RENDEZVOUS_OUTBOUND_DIR_HOST_VOLUME names a different host folder or volume/,
    );
    expect(warnings[0]).not.toContain("vb");
  });

  test.each([
    ["a C1 control", "/home/op/a\u0085b"],
    ["a line separator", "/home/op/a\u2028b"],
    ["a paragraph separator", "/home/op/a\u2029b"],
    ["a left-to-right mark", "/home/op/a\u200eb"],
    ["a right-to-left mark", "/home/op/a\u200fb"],
    ["an Arabic letter mark", "/home/op/a\u061cb"],
    ["a bidirectional override", "/home/op/a\u202eb"],
  ])("read a host path holding %s as unset, and warn", (_name, hostPath) => {
    const env = {
      ...BASE,
      VITE_DEPLOYMENT_PROFILE: "console",
      JOB_DATA_ROOT_HOST_PATH: hostPath,
    };
    expect(resolveConsoleMounts(env)?.mounts).toEqual([
      { folder: "working", path: "/data" },
    ]);
    const warn = vi
      .spyOn(getLogger("job-api"), "warn")
      .mockImplementation(() => undefined);
    warnConsoleMounts(env);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(
      /^JOB_DATA_ROOT_HOST_PATH contains a line break/,
    );
  });

  test("read a host path a --mount option cannot name as unset, and warn naming the variable alone", () => {
    const env = {
      ...BASE,
      VITE_DEPLOYMENT_PROFILE: "console",
      JOB_DATA_ROOT_HOST_PATH: "relative/work",
      JOB_INPUT_DIR: "/input",
      JOB_INPUT_DIR_HOST_PATH: "/home/op/a,b",
      JOB_SECRETS_DIR: "/run/secrets",
      JOB_SECRETS_DIR_HOST_PATH: "/home/op/line\nbreak",
    };
    expect(resolveConsoleMounts(env)?.mounts).toEqual([
      { folder: "working", path: "/data" },
      { folder: "input", path: "/input" },
      { folder: "secrets", path: "/run/secrets" },
    ]);
    const warn = vi
      .spyOn(getLogger("job-api"), "warn")
      .mockImplementation(() => undefined);
    warnConsoleMounts(env);
    const warnings = warn.mock.calls.map(([message]) => String(message));
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toMatch(/^JOB_DATA_ROOT_HOST_PATH is not an absolute/);
    expect(warnings[1]).toMatch(/^JOB_INPUT_DIR_HOST_PATH contains a comma/);
    expect(warnings[2]).toMatch(/^JOB_SECRETS_DIR_HOST_PATH contains a line/);
    for (const message of warnings) {
      expect(message).not.toContain("relative/work");
      expect(message).not.toContain("/home/op");
    }
  });

  test("warn about nothing when the job API is off, or every value is usable", () => {
    const warn = vi
      .spyOn(getLogger("job-api"), "warn")
      .mockImplementation(() => undefined);
    warnConsoleMounts({ JOB_DATA_ROOT_HOST_PATH: "relative" });
    warnConsoleMounts({
      ...BASE,
      VITE_DEPLOYMENT_PROFILE: "console",
      JOB_DATA_ROOT_HOST_PATH: "C:\\Users\\op\\work",
    });
    expect(warn).not.toHaveBeenCalled();
  });

  test("name no command where the working folder's container path cannot be mounted", () => {
    expect(resolveConsoleMounts({ JOB_DATA_ROOT: "/data,x" })).toBeUndefined();
    expect(resolveConsoleMounts({})).toBeUndefined();
  });
});

describe("an SFTP credential in no folder the commands mount", () => {
  const SFTP_HANDOFF: JobHandoff = {
    mode: "exchange",
    channel: "sftp",
    usedKeyFile: true,
    keyFileBesideConfiguration: true,
    credentialPasted: false,
    usedSigningIdentity: false,
    pathsAsRead: { credential: false, sharedDirectory: false, signing: false },
    bindPaths: [],
    template: { kind: "workingFolder", argv: ARGV },
  };
  const ENV = {
    JOB_DATA_ROOT: "/data",
    JOB_SECRETS_DIR: "/run/secrets",
    JOB_DATA_ROOT_HOST_PATH: "/home/op/work",
  };

  test("is named, with the setting and the secrets folder, where the file is outside every mount", () => {
    const lines = withSameMachineLines(
      SFTP_HANDOFF,
      [
        { field: "privateKey", path: "/home/node/.ssh/id_ed25519" },
        { field: "privateKeyPassphrase", path: "/run/secrets/passphrase" },
      ],
      ENV,
    ).sameMachine;
    expect(lines?.posix?.runCommand).toContain("dst=/run/secrets,readonly");
    expect(lines?.credential).toEqual({
      settings: ["connection.server.private_key"],
      secretsFolder: "/run/secrets",
    });
    expect(sameMachineCredentialStep(lines!.credential!)).toBe(
      "The SFTP credential this run used is not in a folder these commands " +
        "mount, so a scheduled run cannot read it. Save it as a file in your " +
        "secrets folder and set connection.server.private_key in alcove.yaml " +
        "to @/run/secrets/ followed by the file's name.",
    );
  });

  test("is named where it was pasted, with no secrets folder mounted", () => {
    const lines = withSameMachineLines(
      { ...SFTP_HANDOFF, credentialPasted: true },
      [{ field: "password", path: "/run/alcove/sftp-credentials/password" }],
      { JOB_DATA_ROOT: "/data" },
    ).sameMachine;
    expect(lines?.credential).toEqual({
      settings: ["connection.server.password"],
    });
    expect(sameMachineCredentialStep(lines!.credential!)).toContain(
      "start the console with that folder mounted read-only as its secrets " +
        "folder",
    );
  });

  test("is not named where every file is in a mount, or the run is not over SFTP", () => {
    expect(
      withSameMachineLines(
        SFTP_HANDOFF,
        [
          { field: "privateKey", path: "/run/secrets/id_ed25519" },
          { field: "privateKeyPassphrase", path: "/data/passphrase" },
        ],
        ENV,
      ).sameMachine?.credential,
    ).toBeUndefined();
    expect(
      withSameMachineLines(
        { ...SFTP_HANDOFF, channel: "webrtc" },
        [{ field: "privateKey", path: "/elsewhere/key" }],
        ENV,
      ).sameMachine?.credential,
    ).toBeUndefined();
  });
});
