import { execFileSync } from "node:child_process";

import { describe, expect, test } from "vitest";

import {
  dockerRunArgv,
  workingFolderCommand,
} from "@alcove/printed-run-commands/dockerRunCommand";

import { windowsBindPathHostSource } from "@alcove/printed-run-commands/handoffBindPaths";

import type { ScheduledRunSource } from "@alcove/printed-run-commands/dockerRunCommand";

const IMAGE = "ghcr.io/georgetown-mdi/alcove:1.2.3";

const DOCKER_USER = '--user "$(id -u):$(id -g)"';
const PODMAN_USER = "--userns=keep-id:uid=1000,gid=1000";

describe("a command-line step the console's copy names", () => {
  const WORKING_FOLDER_MOUNT =
    '--mount "type=bind,src=/path/to/your/working-folder,dst=/work"';
  const WINDOWS_WORKING_FOLDER_MOUNT =
    '--mount "type=bind,src=C:\\path\\to\\your\\working-folder,dst=/work"';

  test("runs the image once over the operator's working folder, as the operator, in each shell", () => {
    expect(workingFolderCommand(["update"], { image: IMAGE })).toEqual({
      runCommand: `docker run --rm ${DOCKER_USER} ${WORKING_FOLDER_MOUNT} ${IMAGE} update`,
      windowsRunCommand: `docker run --rm ${WINDOWS_WORKING_FOLDER_MOUNT} ${IMAGE} update`,
      podmanRunCommand: `podman run --rm ${PODMAN_USER} ${WORKING_FOLDER_MOUNT} ${IMAGE} update`,
    });
  });

  test("one that asks before it writes gets a terminal, and PowerShell gets its @ argument quoted", () => {
    expect(
      workingFolderCommand(["apply", "@run/alcove.proposed-terms"], {
        image: IMAGE,
        interactive: true,
      }),
    ).toEqual({
      runCommand:
        `docker run --rm -it ${DOCKER_USER} ${WORKING_FOLDER_MOUNT} ` +
        `${IMAGE} apply @run/alcove.proposed-terms`,
      windowsRunCommand:
        `docker run --rm -it ${WINDOWS_WORKING_FOLDER_MOUNT} ` +
        `${IMAGE} apply "@run/alcove.proposed-terms"`,
      podmanRunCommand:
        `podman run --rm -it ${PODMAN_USER} ${WORKING_FOLDER_MOUNT} ` +
        `${IMAGE} apply @run/alcove.proposed-terms`,
    });
  });

  test("a folder outside the working folder is mounted at its own path, from its Windows path on Windows", () => {
    const lines = workingFolderCommand(
      [
        "signing",
        "fingerprint",
        "--identity-file",
        "/path/to/your/secrets-folder/FILE",
      ],
      {
        image: IMAGE,
        bindPaths: [
          {
            path: "/path/to/your/secrets-folder",
            windowsPath: "C:\\path\\to\\your\\secrets-folder",
            readOnly: true,
          },
        ],
      },
    );
    const mount =
      '--mount "type=bind,src=/path/to/your/secrets-folder,' +
      'dst=/path/to/your/secrets-folder,readonly"';
    const args =
      'signing fingerprint --identity-file "/path/to/your/secrets-folder/FILE"';
    expect(lines).toEqual({
      runCommand: `docker run --rm ${DOCKER_USER} ${WORKING_FOLDER_MOUNT} ${mount} ${IMAGE} ${args}`,
      windowsRunCommand:
        `docker run --rm ${WINDOWS_WORKING_FOLDER_MOUNT} ` +
        '--mount "type=bind,src=C:\\path\\to\\your\\secrets-folder,' +
        `dst=/path/to/your/secrets-folder,readonly" ${IMAGE} ${args}`,
      podmanRunCommand: `podman run --rm ${PODMAN_USER} ${WORKING_FOLDER_MOUNT} ${mount} ${IMAGE} ${args}`,
    });
  });

  test("a folder with a host path of its own is mounted from it, at its fixed place in the image", () => {
    const lines = workingFolderCommand(["signing", "fingerprint"], {
      image: IMAGE,
      bindPaths: [
        {
          path: "/run/signing",
          hostPath: "/path/to/your/signing-folder",
          windowsPath: "C:\\path\\to\\your\\signing-folder",
          readOnly: false,
        },
      ],
    });
    const mount =
      '--mount "type=bind,src=/path/to/your/signing-folder,dst=/run/signing"';
    expect(lines).toEqual({
      runCommand: `docker run --rm ${DOCKER_USER} ${WORKING_FOLDER_MOUNT} ${mount} ${IMAGE} signing fingerprint`,
      windowsRunCommand:
        `docker run --rm ${WINDOWS_WORKING_FOLDER_MOUNT} ` +
        '--mount "type=bind,src=C:\\path\\to\\your\\signing-folder,' +
        `dst=/run/signing" ${IMAGE} signing fingerprint`,
      podmanRunCommand: `podman run --rm ${PODMAN_USER} ${WORKING_FOLDER_MOUNT} ${mount} ${IMAGE} signing fingerprint`,
    });
  });

  test("the Windows line carries no account option and nothing for a POSIX shell to expand", () => {
    const { windowsRunCommand } = workingFolderCommand(["update"], {
      image: IMAGE,
      interactive: true,
    });
    expect(windowsRunCommand).not.toContain("--user");
    expect(windowsRunCommand).not.toContain("--userns");
    expect(windowsRunCommand).not.toContain("$(");
  });

  test("the shell expands the account to the operator's own ids, as one argument", () => {
    const { runCommand } = workingFolderCommand(["update"], { image: IMAGE });
    const tokens = execFileSync(
      "/bin/sh",
      ["-c", `printf '%s\\n' ${runCommand}`],
      { encoding: "utf8" },
    ).split("\n");
    const operator =
      `${execFileSync("id", ["-u"], { encoding: "utf8" }).trim()}:` +
      execFileSync("id", ["-g"], { encoding: "utf8" }).trim();
    expect(tokens.slice(0, 4)).toEqual(["docker", "run", "--rm", "--user"]);
    expect(tokens[4]).toBe(operator);
  });
});

describe("the docker run argv", () => {
  test("places the terminal flag before the mounts only when asked", () => {
    const source: ScheduledRunSource = {
      argv: ["alcove", "update"],
      bindPaths: [],
      image: IMAGE,
    };
    const tail = [
      "--mount",
      "type=bind,src=/folder,dst=/work",
      IMAGE,
      "update",
    ];
    expect(dockerRunArgv(source, "docker", "/folder")).toEqual([
      "docker",
      "run",
      "--rm",
      ...tail,
    ]);
    expect(
      dockerRunArgv(source, "docker", "/folder", { interactive: true }),
    ).toEqual(["docker", "run", "--rm", "-it", ...tail]);
  });

  test("mounts a shared folder at its fixed mount point and any other path at itself", () => {
    const mounts = (paths: ReadonlyArray<string>) =>
      dockerRunArgv(
        {
          argv: ["alcove", "exchange"],
          bindPaths: paths.map((path) => ({ path, readOnly: false })),
          image: IMAGE,
        },
        "docker",
        "/folder",
      )?.filter((token) => token.startsWith("type=bind,"));
    expect(mounts(["/rendezvous", "/srv/exchange"])).toEqual([
      "type=bind,src=/folder,dst=/work",
      "type=bind,src=/path/to/your/shared-directory,dst=/rendezvous",
      "type=bind,src=/srv/exchange,dst=/srv/exchange",
    ]);
    expect(mounts(["/rendezvous", "/rendezvous-out"])).toEqual([
      "type=bind,src=/folder,dst=/work",
      "type=bind,src=/path/to/your/inbound-directory,dst=/rendezvous",
      "type=bind,src=/path/to/your/outbound-directory,dst=/rendezvous-out",
    ]);
  });

  test("mounts only the shared folders from a Windows host", () => {
    const mounts = (paths: ReadonlyArray<string>) => {
      const bindPaths = paths.map((path) => ({ path, readOnly: false }));
      return dockerRunArgv(
        { argv: ["alcove", "exchange"], bindPaths, image: IMAGE },
        "docker",
        "C:\\folder",
        {
          bindPathSource: (path) => windowsBindPathHostSource(path, bindPaths),
        },
      )?.filter((token) => token.startsWith("type=bind,"));
    };
    expect(mounts(["/rendezvous", "/srv/credential"])).toEqual([
      "type=bind,src=C:\\folder,dst=/work",
      "type=bind,src=C:\\path\\to\\your\\shared-directory,dst=/rendezvous",
    ]);
    expect(mounts(["/rendezvous", "/rendezvous-out"])).toEqual([
      "type=bind,src=C:\\folder,dst=/work",
      "type=bind,src=C:\\path\\to\\your\\inbound-directory,dst=/rendezvous",
      "type=bind,src=C:\\path\\to\\your\\outbound-directory,dst=/rendezvous-out",
    ]);
  });

  test("runs as the operator under the engine asked for, before the mounts", () => {
    const source: ScheduledRunSource = {
      argv: ["alcove", "update"],
      bindPaths: [],
      image: IMAGE,
    };
    const tail = [
      "--mount",
      "type=bind,src=/folder,dst=/work",
      IMAGE,
      "update",
    ];
    expect(
      dockerRunArgv(source, "docker", "/folder", {
        operatorAccountFor: "docker",
      }),
    ).toEqual([
      "docker",
      "run",
      "--rm",
      "--user",
      '"$(id -u):$(id -g)"',
      ...tail,
    ]);
    expect(
      dockerRunArgv(source, "podman", "/folder", {
        operatorAccountFor: "podman",
        interactive: true,
      }),
    ).toEqual([
      "podman",
      "run",
      "--rm",
      "-it",
      "--userns=keep-id:uid=1000,gid=1000",
      ...tail,
    ]);
  });
});
