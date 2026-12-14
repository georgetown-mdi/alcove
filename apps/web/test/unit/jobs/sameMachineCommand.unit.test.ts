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
} from "@jobs/sameMachineCommand";
import { resolveConsoleMounts, warnConsoleMounts } from "@jobs/consoleMounts";

import type { ConsoleMount } from "@jobs/consoleMounts";

const IMAGE = "docker.io/gumdi/alcove:1.2.3";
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
      [
        { folder: "working", path: "/data", hostPath: "/home/op/work" },
        { folder: "input", path: "/input", hostPath: "/home/op/in" },
        { folder: "shared", path: "/rendezvous", hostPath: "/home/op/share" },
      ],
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
      inputFolder: true,
    });
  });

  test("name a placeholder for each folder with no host path, in both platforms' lines", () => {
    const lines = sameMachineRunLines(
      ARGV,
      [
        { folder: "working", path: "/data" },
        { folder: "secrets", path: "/run/secrets" },
      ],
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
      [
        { folder: "working", path: "/data", hostPath: "/home/op/work" },
        { folder: "input", path: "/input" },
      ],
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
      [
        { folder: "working", path: "/data", hostPath: "C:\\Users\\op\\work" },
        { folder: "shared", path: "/rendezvous" },
        { folder: "outbound", path: "/rendezvous-out" },
      ],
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
        [
          { folder: "working", path: "/data" },
          { folder: "input", path: "/input" },
        ],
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
      const lines = sameMachineRunLines(ARGV, MOUNTS, IMAGE);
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
    const lines = sameMachineRunLines(ARGV, MOUNTS, IMAGE);
    expect(lines.posix?.cronLine).toContain("100\\%d");
    expect(lines.posix?.runCommand).not.toContain("\\%");
  });
});

describe("the console's mounts, read from its launch settings", () => {
  const BASE = { JOB_DATA_ROOT: "/data" };

  test("list the working folder alone where nothing else is set", () => {
    expect(resolveConsoleMounts(BASE)).toEqual([
      { folder: "working", path: "/data" },
    ]);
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
    ).toEqual([
      { folder: "working", path: "/data", hostPath: "/home/op/work" },
      { folder: "input", path: "/input", hostPath: "/home/op/in" },
      { folder: "shared", path: "/rendezvous", hostPath: "/home/op/share" },
      { folder: "outbound", path: "/rendezvous-out", hostPath: "/home/op/out" },
      { folder: "secrets", path: "/run/secrets", hostPath: "/home/op/secrets" },
    ]);
  });

  test("leave out a folder inside a listed one unless it has a host path of its own", () => {
    expect(
      resolveConsoleMounts({
        JOB_DATA_ROOT: "/data/jobs",
        JOB_INPUT_DIR: "/data/jobs/input",
        JOB_RENDEZVOUS_DIR: "/data/jobs/share",
        JOB_RENDEZVOUS_DIR_HOST_PATH: "/home/op/share",
      }),
    ).toEqual([
      { folder: "working", path: "/data/jobs" },
      {
        folder: "shared",
        path: "/data/jobs/share",
        hostPath: "/home/op/share",
      },
    ]);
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
    expect(resolveConsoleMounts(env)).toEqual([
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
