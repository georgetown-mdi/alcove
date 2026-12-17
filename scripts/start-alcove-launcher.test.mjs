import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// The POSIX launcher, driven end to end against a stub container engine.
//
// What it stands in for: an operator on macOS or Linux with a folder and an
// engine, and a container whose doctor exit code decides whether the console
// starts. The engine is stubbed rather than mocked out of the script -- the
// launcher builds a real argument vector and a real process reads it -- so the
// mount flags, the publish binding and the exit-code handling are asserted as
// the engine would receive them.
//
// What it cannot reach: the real image (nothing here pulls one), the browser,
// and Windows. Start-Alcove.ps1's share of this ground is covered by the Pester
// suite the windows_resolution workflow runs.

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const LAUNCHER = resolve(
  repoRoot,
  "support/windows-network-filedrop/start-alcove.sh",
);

// Named absolutely for the one case that strips PATH down to a directory
// holding no engine: Node resolves a child's program through the child's own
// PATH, so a bare "bash" would not be found there.
const BASH = existsSync("/bin/bash") ? "/bin/bash" : "bash";

const PLACEHOLDER_LINE = "ALCOVE_IMAGE_DIGEST='@@ALCOVE_IMAGE_DIGEST@@'";
const TEST_DIGEST = `sha256:${"a1b2c3d4".repeat(8)}`;

// A container engine that records its argument vectors, answers the doctor from
// fixture files in turn on standard error, where the doctor writes its lines,
// and can hold a port open for the console.
const STUB_ENGINE = `#!/usr/bin/env node
"use strict";
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

const dir = process.env.ALCOVE_STUB_DIR;
const args = process.argv.slice(2);
const engine = path.basename(process.argv[1]);
fs.appendFileSync(path.join(dir, "calls.log"), engine + " " + args.join(" ") + "\\n");

if (fs.existsSync(path.join(dir, engine + ".broken"))) process.exit(1);
if (args[0] === "version") process.exit(0);

if (args.includes("doctor")) {
  const turnFile = path.join(dir, "turn");
  let turn = 0;
  try { turn = Number(fs.readFileSync(turnFile, "utf8")) || 0; } catch { turn = 0; }
  turn += 1;
  fs.writeFileSync(turnFile, String(turn));
  let fixture = path.join(dir, "verdict-" + turn);
  if (!fs.existsSync(fixture)) fixture = path.join(dir, "verdict-last");
  const lines = fs.readFileSync(fixture, "utf8").split("\\n");
  const code = Number(lines[0]);
  const body = lines.slice(1).join("\\n").trim();
  if (body) process.stderr.write(body + "\\n");
  process.exit(code);
}

if (args.includes("exchange")) {
  const exit = path.join(dir, "exchange-exit");
  process.exit(fs.existsSync(exit) ? Number(fs.readFileSync(exit, "utf8")) : 0);
}

if (args.includes("serve")) {
  const publish = args[args.indexOf("--publish") + 1];
  const port = Number(publish.split(":")[1]);
  const server = net.createServer((socket) => socket.end());
  server.listen(port, "127.0.0.1");
  setTimeout(() => process.exit(0), 60000);
  return;
}

// An image is on this machine only where a test says so, and a download from a
// registry fails, printing what the test staged, only where a test says so.
const registryOf = (reference) => reference.split("/")[0];
if (args[0] === "image" && args[1] === "inspect") {
  process.exit(fs.existsSync(path.join(dir, "local-" + registryOf(args[2]))) ? 0 : 1);
}
if (args[0] === "pull") {
  const failure = path.join(dir, "pull-fails-" + registryOf(args[1]));
  if (fs.existsSync(failure)) {
    process.stderr.write(fs.readFileSync(failure, "utf8"));
    process.exit(1);
  }
  process.stdout.write("pulled " + args[1] + "\\n");
  process.exit(0);
}

process.exit(0);
`;

const workspaces = [];

function makeWorkspace() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "alcove-launcher-")));
  workspaces.push(root);
  const binDir = join(root, "bin");
  const stubDir = join(root, "stub");
  const dataDir = join(root, "data");
  for (const dir of [binDir, stubDir, dataDir]) mkdirSync(dir);
  return { root, binDir, stubDir, dataDir };
}

afterEach(() => {
  while (workspaces.length > 0) {
    rmSync(workspaces.pop(), { recursive: true, force: true });
  }
});

function installEngine(workspace, name) {
  const target = join(workspace.binDir, name);
  writeFileSync(target, STUB_ENGINE);
  chmodSync(target, 0o755);
}

/**
 * A `uname` ahead of the real one, answering with `system`. The launcher reads
 * the host's kind to decide whether a bind mount keeps ownership inside the
 * container, so stubbing it is what lets both answers be driven from one host.
 */
function stubUname(workspace, system) {
  const target = join(workspace.binDir, "uname");
  writeFileSync(target, `#!/bin/sh\necho ${system}\n`);
  chmodSync(target, 0o755);
}

/**
 * An `id` ahead of the real one, answering with `uid` and `gid`. The launcher
 * reads them to decide which account to run the container as, so stubbing it is
 * what lets a root run be driven from an ordinary account.
 */
function stubId(workspace, uid, gid) {
  const target = join(workspace.binDir, "id");
  writeFileSync(
    target,
    [
      "#!/bin/sh",
      'case "$1" in',
      `  -u) echo ${uid} ;;`,
      `  -g) echo ${gid} ;;`,
      "  *) exit 1 ;;",
      "esac",
      "",
    ].join("\n"),
  );
  chmodSync(target, 0o755);
}

/** The account the launcher runs the container as on a host that keeps
 * ownership through: the one running this suite. */
const OPERATOR_IDENTITY = `${process.getuid()}:${process.getgid()}`;

/** The console argument vector the launcher would hand the engine, one argument
 * per line, for the folders given. */
function consoleArguments(workspace, folders, environment = {}) {
  const assignments = Object.entries(folders)
    .map(([name, value]) => `${name}='${value}'`)
    .join("\n");
  const run = sourced(
    workspace,
    `${assignments}\nALCOVE_CONTAINER_NAME=alcove-console-1\nALCOVE_PORT=3000\n` +
      'alcove_build_console_arguments\nprintf "%s\\n" "${ALCOVE_CONSOLE_ARGUMENTS[@]}"',
    environment,
  );
  expect(run.status).toBe(0);
  return run.stdout.trim().split("\n");
}

/** The console argument vector for folders collected as the launcher collects
 * them, run from `cwd`: relative folders resolved, as a real run has them. */
function collectedConsoleArguments(workspace, folders, cwd) {
  const assignments = Object.entries(folders)
    .map(([name, value]) => `${name}='${value}'`)
    .join("\n");
  const run = sourced(
    workspace,
    `${assignments}\nALCOVE_CONTAINER_NAME=alcove-console-1\nALCOVE_PORT=3000\n` +
      'alcove_collect_directories >/dev/null || exit 1\nalcove_build_console_arguments\nprintf "%s\\n" "${ALCOVE_CONSOLE_ARGUMENTS[@]}"',
    {},
    cwd,
  );
  expect(run.status).toBe(0);
  return run.stdout.trim().split("\n");
}

/** Every `--volume` spec an argument vector holds, in order. */
function volumeSpecs(args) {
  return args.filter((value, index) => args[index - 1] === "--volume");
}

/** The container-side path of a volume spec, with any mount options stripped. */
function mountTarget(spec) {
  const withoutOptions = spec.replace(/:(ro|rw)$/, "");
  return withoutOptions.slice(withoutOptions.lastIndexOf(":") + 1);
}

function breakEngine(workspace, name) {
  writeFileSync(join(workspace.stubDir, `${name}.broken`), "");
}

/** What the stub prints, exiting `exitCode`, on its `turn`-th doctor run and
 * on every run after the last one staged. */
function stageVerdict(workspace, turn, exitCode, lines) {
  writeFileSync(
    join(workspace.stubDir, `verdict-${turn}`),
    `${exitCode}\n${lines}\n`,
  );
  writeFileSync(
    join(workspace.stubDir, "verdict-last"),
    `${exitCode}\n${lines}\n`,
  );
}

/** Everything a run printed, the doctor's lines on standard error included. */
function printed(run) {
  return `${run.stdout}${run.stderr}`;
}

/** The launcher with its digest line stamped, as a release copy would be. */
function stampedLauncher(workspace) {
  const source = readFileSync(LAUNCHER, "utf8");
  const stamped = source.replace(
    PLACEHOLDER_LINE,
    `ALCOVE_IMAGE_DIGEST='${TEST_DIGEST}'`,
  );
  expect(stamped).not.toBe(source);
  const target = join(workspace.root, "start-alcove.sh");
  writeFileSync(target, stamped);
  chmodSync(target, 0o755);
  return target;
}

function launcherEnvironment(workspace, extra = {}) {
  const environment = {
    ...process.env,
    PATH: `${workspace.binDir}:${process.env.PATH}`,
    ALCOVE_STUB_DIR: workspace.stubDir,
    ...extra,
  };
  // The launcher reads these to find the account a sudo run came from, and the
  // registry to download from, so a case that does not name them must not
  // inherit them from whatever invoked this suite.
  for (const name of ["SUDO_UID", "SUDO_GID", "ALCOVE_IMAGE_REGISTRY"])
    if (!(name in extra)) delete environment[name];
  return environment;
}

function runLauncher(
  workspace,
  script,
  args,
  input = "",
  extra = {},
  cwd = undefined,
) {
  return spawnSync(BASH, [script, ...args], {
    input,
    cwd,
    encoding: "utf8",
    timeout: 60_000,
    env: launcherEnvironment(workspace, extra),
  });
}

function engineCalls(workspace) {
  try {
    return readFileSync(join(workspace.stubDir, "calls.log"), "utf8");
  } catch {
    return "";
  }
}

/** Run a shell snippet with the launcher sourced, as the suite's own harness. */
function sourced(workspace, snippet, environment = {}, cwd = undefined) {
  return spawnSync(BASH, ["-c", `. '${LAUNCHER}'\n${snippet}`], {
    cwd,
    encoding: "utf8",
    timeout: 30_000,
    env: launcherEnvironment(workspace, environment),
  });
}

// What `alcove doctor mount` prints, in the doctor's own wording, for the
// outcomes the launcher branches on.
const NOT_READY = [
  "OK: /rz is readable.",
  "FAIL: could not write and rename in this folder (EACCES).",
  "      MEANING: the folder cannot be written to, {even} as this account.",
  '      ACTION:  ask for write permission on "the folder".',
  "",
  "NOT READY YET - follow the ACTION lines above and run this again.",
].join("\n");

const ALL_PASSED = ["OK: /rz is readable.", "", "ALL CHECKS PASSED"].join("\n");

const COULD_NOT_RUN = [
  "FAIL: /rz could not be read (ENOENT).",
  "      MEANING: the folder the exchange runs in is not there, or is not a directory this process can list.",
  "      ACTION:  check that the volume is mounted at this path.",
  "",
  "COULD NOT RUN THE CHECKS - fix the failure above and run this again.",
].join("\n");

// A read-only folder: read, and its writes refused.
const READ_ONLY = [
  "OK: /rz is readable.",
  "FAIL: could not write and rename in this folder (EROFS).",
  "      ACTION:  see 'The folder cannot be written to' on the troubleshooting page,",
  "               https://github.com/georgetown-mdi/alcove/blob/main/support/windows-network-filedrop/troubleshooting.md",
  "",
  "NOT READY YET - follow the ACTION lines above and run this again.",
].join("\n");

describe("the release stamp", () => {
  it("refuses to run an unstamped copy, before touching the engine", () => {
    const workspace = makeWorkspace();
    installEngine(workspace, "docker");

    const run = runLauncher(workspace, LAUNCHER, [
      "--data-root",
      workspace.dataDir,
    ]);

    expect(run.status).not.toBe(0);
    expect(run.stdout).toMatch(/did not come from a release/);
    expect(run.stdout).toMatch(/github\.com\/georgetown-mdi\/alcove\/releases/);
    // Nothing ran: an unpinned launcher must not reach an engine at all.
    expect(engineCalls(workspace)).toBe("");
  });
});

describe("the sourcing contract", () => {
  it("defines the functions and runs nothing when sourced", () => {
    const workspace = makeWorkspace();
    const run = sourced(workspace, "type -t alcove_doctor_loop alcove_main");

    expect(run.status).toBe(0);
    expect(run.stderr.trim()).toBe("");
    // Exactly the two words: the flow announces itself with a banner before it
    // does anything, so any of it running shows up here.
    expect(run.stdout.trim().split("\n")).toEqual(["function", "function"]);
  });

  it("leaves an ordinary run running the flow", () => {
    const workspace = makeWorkspace();
    const run = runLauncher(workspace, LAUNCHER, [
      "--data-root",
      workspace.dataDir,
    ]);

    expect(run.stdout).toMatch(/Alcove console/);
    expect(run.status).not.toBe(0);
  });
});

describe("the shared folder's name passed to the console", () => {
  it("names the rendezvous folder the operator picked", () => {
    // The container is shown /rendezvous whatever folder was picked, so the
    // folder's own name has to travel beside the mount.
    const args = consoleArguments(makeWorkspace(), {
      ALCOVE_DATA_ROOT: "/home/dana/alcove-work",
      ALCOVE_RENDEZVOUS_DIR: "/home/dana/Egnyte/agency-a-agency-b",
    });

    expect(args).toContain("JOB_RENDEZVOUS_DIR=/rendezvous");
    expect(args).toContain("JOB_RENDEZVOUS_NAME=agency-a-agency-b");
  });

  it("names the working folder when it is the only one", () => {
    // A single-folder console rendezvouses out of the data mount, which the
    // container sees as /data -- a name no partner could match.
    const args = consoleArguments(makeWorkspace(), {
      ALCOVE_DATA_ROOT: "/home/dana/county-exchange",
    });

    expect(args.join(" ")).not.toContain("JOB_RENDEZVOUS_DIR");
    expect(args).toContain("JOB_RENDEZVOUS_NAME=county-exchange");
  });

  it("keeps a folder name containing a space in one argument", () => {
    const args = consoleArguments(makeWorkspace(), {
      ALCOVE_DATA_ROOT: "/home/dana/Shared Drive/County Exchange/",
    });

    expect(args).toContain("JOB_RENDEZVOUS_NAME=County Exchange");
  });

  it("passes an empty name for a folder that has none", () => {
    // The filesystem root reduces to no name at all. The variable still travels,
    // empty: leaving it out has the console name the folder after the mount point
    // THIS launcher picked -- /data or /rendezvous -- and mint that as the name
    // the partner is told to look for.
    for (const folders of [
      { ALCOVE_DATA_ROOT: "/" },
      {
        ALCOVE_DATA_ROOT: "/home/dana/alcove-work",
        ALCOVE_RENDEZVOUS_DIR: "/",
      },
    ]) {
      const args = consoleArguments(makeWorkspace(), folders);

      expect(args).toContain("JOB_RENDEZVOUS_NAME=");
      expect(args.join(" ")).not.toMatch(/JOB_RENDEZVOUS_NAME=\S/);
    }
  });
});

describe("where the image is downloaded from", () => {
  const DOCKERHUB = `docker.io/gumdi/alcove@${TEST_DIGEST}`;
  const GHCR = `ghcr.io/georgetown-mdi/alcove@${TEST_DIGEST}`;
  // What podman prints when a registry sends a manifest other than the digest
  // asked for: the wording the mismatch check matches, staged rather than driven.
  const MISMATCH =
    "Error: copying system image from manifest list: Digest did not match, " +
    `expected ${TEST_DIGEST}, got sha256:${"0".repeat(64)}\n`;
  const REFUSED =
    "Error response from daemon: denied: requested access to the resource is denied\n";

  function stagePullFailure(workspace, registry, output) {
    writeFileSync(join(workspace.stubDir, `pull-fails-${registry}`), output);
  }

  /** The registry choice and the download, run alone, with the repository the
   * launcher would run every container from printed last. */
  function fetchImage(workspace, environment = {}) {
    installEngine(workspace, "docker");
    return sourced(
      workspace,
      `ALCOVE_IMAGE_DIGEST='${TEST_DIGEST}'\nALCOVE_ENGINE=docker\n` +
        "alcove_resolve_registry_choice && alcove_fetch_image\n" +
        'status=$?\nprintf "repository=%s\\n" "$ALCOVE_IMAGE_REPOSITORY"\nexit $status',
      environment,
    );
  }

  const pulls = (workspace) =>
    engineCalls(workspace)
      .split("\n")
      .filter((line) => line.startsWith("docker pull "));

  it("downloads from Docker Hub first and does not download from ghcr.io on success", () => {
    const workspace = makeWorkspace();

    const run = fetchImage(workspace);

    expect(run.status).toBe(0);
    expect(pulls(workspace)).toEqual([`docker pull ${DOCKERHUB}`]);
    expect(run.stdout).toContain("repository=docker.io/gumdi/alcove");
    expect(run.stdout).not.toMatch(/WARN/);
  });

  it("downloads the same digest from ghcr.io after a failed Docker Hub download, and says so in one line", () => {
    const workspace = makeWorkspace();
    stagePullFailure(workspace, "docker.io", REFUSED);

    const run = fetchImage(workspace);

    expect(run.status).toBe(0);
    expect(pulls(workspace)).toEqual([
      `docker pull ${DOCKERHUB}`,
      `docker pull ${GHCR}`,
    ]);
    const warnings = run.stdout
      .split("\n")
      .filter((line) => line.startsWith("  WARN"));
    expect(warnings).toEqual([
      "  WARN  Could not download from Docker Hub; downloading the same image from ghcr.io instead.",
    ]);
    // The engine's own message is shown, not swallowed.
    expect(run.stderr).toContain("requested access to the resource is denied");
    expect(run.stdout).toContain("repository=ghcr.io/georgetown-mdi/alcove");
  });

  it("does not fall back when Docker Hub sends something other than the pinned digest", () => {
    const workspace = makeWorkspace();
    stagePullFailure(workspace, "docker.io", MISMATCH);

    const run = fetchImage(workspace);

    expect(run.status).not.toBe(0);
    expect(pulls(workspace)).toEqual([`docker pull ${DOCKERHUB}`]);
    expect(run.stdout).toContain(
      "Docker Hub sent an image that does not match the pinned digest.",
    );
    expect(run.stdout).not.toMatch(/WARN/);
  });

  it("uses an image already on this machine without downloading it", () => {
    const workspace = makeWorkspace();
    writeFileSync(join(workspace.stubDir, "local-ghcr.io"), "");

    const run = fetchImage(workspace);

    expect(run.status).toBe(0);
    expect(pulls(workspace)).toEqual([]);
    expect(run.stdout).toContain("repository=ghcr.io/georgetown-mdi/alcove");
  });

  it("says both registries were tried when neither download works", () => {
    const workspace = makeWorkspace();
    stagePullFailure(workspace, "docker.io", REFUSED);
    stagePullFailure(workspace, "ghcr.io", REFUSED);

    const run = fetchImage(workspace);

    expect(run.status).not.toBe(0);
    expect(pulls(workspace)).toHaveLength(2);
    expect(run.stdout).toContain("The Alcove image could not be downloaded.");
    expect(run.stdout).toContain("Both Docker Hub and ghcr.io were tried.");
    expect(run.stdout).toMatch(/troubleshooting\.md/);
  });

  it("keeps to ghcr.io alone when ALCOVE_IMAGE_REGISTRY names it", () => {
    const workspace = makeWorkspace();

    const run = fetchImage(workspace, { ALCOVE_IMAGE_REGISTRY: "ghcr.io" });

    expect(run.status).toBe(0);
    expect(pulls(workspace)).toEqual([`docker pull ${GHCR}`]);
    // Not even asked whether a Docker Hub copy is on this machine.
    expect(engineCalls(workspace)).not.toContain("docker.io");
    expect(run.stdout).toContain("repository=ghcr.io/georgetown-mdi/alcove");
  });

  it("keeps to Docker Hub alone when ALCOVE_IMAGE_REGISTRY names it, failure included", () => {
    const workspace = makeWorkspace();
    stagePullFailure(workspace, "docker.io", REFUSED);

    const run = fetchImage(workspace, { ALCOVE_IMAGE_REGISTRY: "docker.io" });

    expect(run.status).not.toBe(0);
    expect(pulls(workspace)).toEqual([`docker pull ${DOCKERHUB}`]);
    expect(engineCalls(workspace)).not.toContain("ghcr.io");
    expect(run.stdout).toContain(
      "ALCOVE_IMAGE_REGISTRY is set to docker.io, so no other registry was tried.",
    );
  });

  it("refuses a registry it does not download from, before touching the engine", () => {
    const workspace = makeWorkspace();
    installEngine(workspace, "docker");
    const launcher = stampedLauncher(workspace);

    const run = runLauncher(
      workspace,
      launcher,
      ["--data-root", workspace.dataDir, "--no-browser"],
      "",
      { ALCOVE_IMAGE_REGISTRY: "quay.io" },
    );

    expect(run.status).not.toBe(0);
    expect(run.stdout).toContain(
      "ALCOVE_IMAGE_REGISTRY is set to 'quay.io', which is not a registry this launcher downloads from.",
    );
    expect(engineCalls(workspace)).toBe("");
  });

  it("shows each control byte of a refused registry as a question mark", () => {
    const workspace = makeWorkspace();
    installEngine(workspace, "docker");
    const launcher = stampedLauncher(workspace);

    const run = runLauncher(
      workspace,
      launcher,
      ["--data-root", workspace.dataDir, "--no-browser"],
      "",
      { ALCOVE_IMAGE_REGISTRY: "quay.io\u001b[2J\u007f\tx" },
    );

    expect(run.status).not.toBe(0);
    expect(run.stdout).toContain(
      "ALCOVE_IMAGE_REGISTRY is set to 'quay.io?[2J??x', which is not a registry this launcher downloads from.",
    );
    expect(run.stdout).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f]/);
    expect(engineCalls(workspace)).toBe("");
  });

  it("runs the checks from the registry it downloaded from", () => {
    const workspace = makeWorkspace();
    installEngine(workspace, "docker");
    stagePullFailure(workspace, "docker.io", REFUSED);
    stageVerdict(workspace, 1, 69, COULD_NOT_RUN);
    const launcher = stampedLauncher(workspace);

    runLauncher(workspace, launcher, [
      "--data-root",
      workspace.dataDir,
      "--no-browser",
    ]);

    const doctorRuns = engineCalls(workspace)
      .split("\n")
      .filter((line) => line.includes(" doctor "));
    expect(doctorRuns).toHaveLength(1);
    expect(doctorRuns[0]).toContain(`${GHCR} doctor mount`);
  });

  it("tells the console the registry and the digest it runs", () => {
    const args = consoleArguments(makeWorkspace(), {
      ALCOVE_DATA_ROOT: "/home/dana/alcove-work",
      ALCOVE_IMAGE_DIGEST: TEST_DIGEST,
      ALCOVE_IMAGE_REPOSITORY: "ghcr.io/georgetown-mdi/alcove",
    });

    expect(args).toContain("JOB_IMAGE_REGISTRY=ghcr.io");
    expect(args).toContain(`JOB_IMAGE_DIGEST=${TEST_DIGEST}`);
    expect(args.slice(-2)).toEqual([GHCR, "serve"]);
  });

  it("names Docker Hub to the console when nothing else was chosen", () => {
    const args = consoleArguments(makeWorkspace(), {
      ALCOVE_DATA_ROOT: "/home/dana/alcove-work",
    });

    expect(args).toContain("JOB_IMAGE_REGISTRY=docker.io");
  });
});

describe("the account the container runs as", () => {
  // A Linux bind mount keeps its host directory's ownership inside the
  // container, so an image running as its own fixed account can only write what
  // that account's number owns -- and an operator numbered from a directory
  // service is not it. The launcher runs the container as the operator instead,
  // which moves the one thing that account cannot then reach: the directory the
  // image built for itself to hold a pasted SFTP credential.

  it("runs the console as the operator's own account", () => {
    const workspace = makeWorkspace();
    stubUname(workspace, "Linux");

    const args = consoleArguments(workspace, {
      ALCOVE_DATA_ROOT: "/home/dana/alcove-work",
    });

    expect(args).toContain("--user");
    expect(args[args.indexOf("--user") + 1]).toBe(OPERATOR_IDENTITY);
  });

  it("points the pasted-credential scratch outside every mount it makes", () => {
    const workspace = makeWorkspace();
    stubUname(workspace, "Linux");

    const args = consoleArguments(workspace, {
      ALCOVE_DATA_ROOT: "/home/dana/work",
      ALCOVE_INPUT_DIR: "/home/dana/input",
      ALCOVE_RENDEZVOUS_DIR: "/home/dana/shared",
    });

    const override = args.find((value) =>
      value.startsWith("JOB_SFTP_CREDENTIAL_DIR="),
    );
    expect(override).toBeDefined();
    const scratch = override.slice("JOB_SFTP_CREDENTIAL_DIR=".length);
    const mountPoints = volumeSpecs(args).map(mountTarget);
    expect(mountPoints).toEqual(["/data", "/input", "/rendezvous"]);
    // The console refuses to start when the scratch directory is, contains, or
    // sits inside a mounted folder: a pasted secret there would land where the
    // partner's sync or the operator's own results already are.
    for (const mount of mountPoints) {
      expect(scratch).not.toBe(mount);
      expect(scratch.startsWith(`${mount}/`)).toBe(false);
      expect(mount.startsWith(`${scratch}/`)).toBe(false);
    }
  });

  it("passes no identity where the mount keeps no ownership through", () => {
    // A macOS engine runs the container in a virtual machine and presents the
    // mount to whichever account it runs as, so there is nothing to match and
    // the image's own account keeps its own scratch directory.
    const workspace = makeWorkspace();
    stubUname(workspace, "Darwin");

    const args = consoleArguments(workspace, {
      ALCOVE_DATA_ROOT: "/Users/dana/alcove-work",
    });

    expect(args).not.toContain("--user");
    expect(args.join(" ")).not.toContain("JOB_SFTP_CREDENTIAL_DIR");
  });

  it("runs a sudo-invoked launcher as the account sudo came from", () => {
    // `sudo ./start-alcove.sh` is the standard workaround for an account that
    // is not in the docker group, which this launcher's own message points at.
    // Root is not the account to run the container as: it would write the
    // operator's folders as root and hold privileges the image's posture says
    // neither of its roles has.
    const workspace = makeWorkspace();
    stubUname(workspace, "Linux");
    stubId(workspace, 0, 0);

    const args = consoleArguments(
      workspace,
      { ALCOVE_DATA_ROOT: "/home/dana/alcove-work" },
      { SUDO_UID: "1000", SUDO_GID: "2000" },
    );

    expect(args).toContain("--user");
    expect(args[args.indexOf("--user") + 1]).toBe("1000:2000");
    expect(args).toContain(
      "JOB_SFTP_CREDENTIAL_DIR=/tmp/alcove-sftp-credentials",
    );
  });

  it("passes no identity for a root run naming no account outside root", () => {
    // With nothing to run as but root, nothing is passed at all and the image's
    // own unprivileged account runs the container -- which owns the scratch
    // directory the image built, so the override must not travel here either.
    // Root is more than the string `0`: an engine reads `00` as uid 0 just as
    // readily, and the group is its own case, a container given group 0 writing
    // to that group whatever account it ran as.
    //
    // One workspace serves every case: macOS takes about 200ms over the first
    // run of a newly written executable, so fresh stubs per case run the test
    // past its timeout there.
    const workspace = makeWorkspace();
    stubUname(workspace, "Linux");
    stubId(workspace, 0, 0);
    for (const environment of [
      {},
      { SUDO_UID: "", SUDO_GID: "" },
      { SUDO_UID: "1000" },
      { SUDO_GID: "1000" },
      { SUDO_UID: "root", SUDO_GID: "root" },
      { SUDO_UID: "1000 2000", SUDO_GID: "1000" },
      { SUDO_UID: "0", SUDO_GID: "0" },
      { SUDO_UID: "00", SUDO_GID: "00" },
      { SUDO_UID: "0000", SUDO_GID: "0000" },
      { SUDO_UID: "00", SUDO_GID: "1000" },
      { SUDO_UID: "1000", SUDO_GID: "0" },
      { SUDO_UID: "1000", SUDO_GID: "00" },
    ]) {
      const args = consoleArguments(
        workspace,
        { ALCOVE_DATA_ROOT: "/home/dana/alcove-work" },
        environment,
      );

      expect(args).not.toContain("--user");
      expect(args.join(" ")).not.toContain("JOB_SFTP_CREDENTIAL_DIR");
    }
  });

  it("runs the checks as the account the console will run as", () => {
    // A run as some other account reports on that account: the check
    // and the console it gates have to be the same one.
    const workspace = makeWorkspace();
    stubUname(workspace, "Linux");
    installEngine(workspace, "docker");
    stageVerdict(workspace, 1, 78, NOT_READY);
    const launcher = stampedLauncher(workspace);

    runLauncher(
      workspace,
      launcher,
      ["--data-root", workspace.dataDir, "--no-browser"],
      "n\n",
    );

    const doctorRun = engineCalls(workspace)
      .split("\n")
      .find((line) => line.includes("doctor"));
    expect(doctorRun).toContain(`--user ${OPERATOR_IDENTITY}`);
  });
});

describe("what the console may write through each mount", () => {
  it("binds the input folder read-only", () => {
    // The console lists the CSVs there and the exchange reads the chosen one in
    // place; nothing is written back. The mount is what holds the console to
    // that, rather than the prose saying so.
    const args = consoleArguments(makeWorkspace(), {
      ALCOVE_DATA_ROOT: "/home/dana/work",
      ALCOVE_INPUT_DIR: "/home/dana/input",
      ALCOVE_RENDEZVOUS_DIR: "/home/dana/shared",
    });

    expect(volumeSpecs(args)).toEqual([
      "/home/dana/work:/data",
      "/home/dana/input:/input:ro",
      "/home/dana/shared:/rendezvous",
    ]);
  });

  it("keeps a folder given as both input and rendezvous writable", () => {
    // The rendezvous is written by both sides, and it is bound separately: the
    // read-only input view of that folder does not reach the writes Alcove
    // makes through /rendezvous.
    const args = consoleArguments(makeWorkspace(), {
      ALCOVE_DATA_ROOT: "/home/dana/work",
      ALCOVE_INPUT_DIR: "/home/dana/shared",
      ALCOVE_RENDEZVOUS_DIR: "/home/dana/shared",
    });

    expect(volumeSpecs(args)).toEqual([
      "/home/dana/work:/data",
      "/home/dana/shared:/input:ro",
      "/home/dana/shared:/rendezvous",
    ]);
  });

  it("mounts a relative folder by its absolute path, since the engine reads a bare name as a named volume", () => {
    const workspace = makeWorkspace();
    mkdirSync(join(workspace.root, "county-exchange"));
    mkdirSync(join(workspace.root, "exchanges/input.d"), { recursive: true });
    mkdirSync(join(workspace.root, "alcove_sync.1"));

    const args = collectedConsoleArguments(
      workspace,
      {
        ALCOVE_DATA_ROOT: "county-exchange",
        ALCOVE_INPUT_DIR: "./exchanges/input.d",
        ALCOVE_RENDEZVOUS_DIR: "alcove_sync.1",
      },
      workspace.root,
    );

    expect(volumeSpecs(args)).toEqual([
      `${workspace.root}/county-exchange:/data`,
      `${workspace.root}/exchanges/input.d:/input:ro`,
      `${workspace.root}/alcove_sync.1:/rendezvous`,
    ]);
  });

  it.each([".", "./", "sub/.."])(
    "mounts the folder it runs in, given as %s, by its absolute path",
    (spelling) => {
      const workspace = makeWorkspace();
      mkdirSync(join(workspace.root, "sub"));

      const args = collectedConsoleArguments(
        workspace,
        { ALCOVE_DATA_ROOT: spelling },
        workspace.root,
      );

      expect(volumeSpecs(args)).toEqual([`${workspace.root}:/data`]);
    },
  );

  it("mounts the parent folder, given as .., by its absolute path", () => {
    const workspace = makeWorkspace();

    const args = collectedConsoleArguments(
      workspace,
      { ALCOVE_DATA_ROOT: ".." },
      workspace.dataDir,
    );

    expect(volumeSpecs(args)).toEqual([`${workspace.root}:/data`]);
  });

  describe("a folder given as a symbolic link", () => {
    /** Working, input and rendezvous folders, each reached through a link. */
    function linkedFolders() {
      const workspace = makeWorkspace();
      for (const name of ["work-real", "input-real", "shared-real"])
        mkdirSync(join(workspace.root, name));
      symlinkSync("work-real", join(workspace.root, "work-link"));
      symlinkSync("input-real", join(workspace.root, "input-link"));
      symlinkSync("shared-real", join(workspace.root, "shared-link"));
      return {
        workspace,
        folders: {
          ALCOVE_DATA_ROOT: "work-link",
          ALCOVE_INPUT_DIR: "./input-link",
          ALCOVE_RENDEZVOUS_DIR: "shared-link",
        },
      };
    }

    it("mounts the link, not the folder it points to", () => {
      const { workspace, folders } = linkedFolders();

      const args = collectedConsoleArguments(
        workspace,
        folders,
        workspace.root,
      );

      expect(volumeSpecs(args)).toEqual([
        `${workspace.root}/work-link:/data`,
        `${workspace.root}/input-link:/input:ro`,
        `${workspace.root}/shared-link:/rendezvous`,
      ]);
    });

    it("tells the console the link's path and the link's name", () => {
      const { workspace, folders } = linkedFolders();

      const args = collectedConsoleArguments(
        workspace,
        folders,
        workspace.root,
      );

      expect(args).toContain(
        `JOB_DATA_ROOT_HOST_PATH=${workspace.root}/work-link`,
      );
      expect(args).toContain(
        `JOB_INPUT_DIR_HOST_PATH=${workspace.root}/input-link`,
      );
      expect(args).toContain(
        `JOB_RENDEZVOUS_DIR_HOST_PATH=${workspace.root}/shared-link`,
      );
      expect(args).toContain("JOB_RENDEZVOUS_NAME=shared-link");
    });

    it("prints the link in the folder lines", () => {
      const { workspace, folders } = linkedFolders();
      const assignments = Object.entries(folders)
        .map(([name, value]) => `${name}='${value}'`)
        .join("\n");

      const run = sourced(
        workspace,
        `${assignments}\nalcove_collect_directories`,
        {},
        workspace.root,
      );

      expect(run.status).toBe(0);
      expect(run.stdout).toContain(
        `Working folder:    ${workspace.root}/work-link`,
      );
      expect(run.stdout).toContain(
        `Input folder:      ${workspace.root}/input-link`,
      );
      expect(run.stdout).toContain(
        `Rendezvous folder: ${workspace.root}/shared-link`,
      );
      expect(run.stdout).not.toContain("-real");
    });

    it("keeps a link's own name when .. follows it", () => {
      const workspace = makeWorkspace();
      mkdirSync(join(workspace.root, "real/inner"), { recursive: true });
      symlinkSync("real", join(workspace.root, "link"));

      const args = collectedConsoleArguments(
        workspace,
        { ALCOVE_DATA_ROOT: "link/inner/.." },
        workspace.root,
      );

      expect(volumeSpecs(args)).toEqual([`${workspace.root}/link:/data`]);
    });

    it("accepts a folder that exists only beside the link, not beside its target", () => {
      const workspace = makeWorkspace();
      mkdirSync(join(workspace.root, "a/real"), { recursive: true });
      mkdirSync(join(workspace.root, "w/x"), { recursive: true });
      symlinkSync("../a/real", join(workspace.root, "w/link"));

      const args = collectedConsoleArguments(
        workspace,
        { ALCOVE_DATA_ROOT: "w/link/../x" },
        workspace.root,
      );

      expect(volumeSpecs(args)).toEqual([`${workspace.root}/w/x:/data`]);
    });
  });

  it("says what to do next for a folder that cannot be opened", () => {
    // A directory without search permission passes the existence check and
    // fails to open. Root opens it regardless, so there is nothing to see.
    if (process.getuid() === 0) return;
    const workspace = makeWorkspace();
    const locked = join(workspace.root, "locked");
    mkdirSync(locked);
    chmodSync(locked, 0o000);

    const run = sourced(
      workspace,
      `ALCOVE_DATA_ROOT='${locked}'\nalcove_collect_directories`,
    );
    chmodSync(locked, 0o700);

    expect(run.status).not.toBe(0);
    const text = printed(run);
    expect(text).toContain(
      `The folder at ${locked} (working folder) cannot be opened.`,
    );
    expect(text).toContain(
      "Check that the folder exists and that your user can open it, or give another folder.",
    );
  });

  it.each([
    [".", "shared", "shared"],
    ["./", "shared", "shared"],
    ["..", "shared/inner", "shared"],
  ])(
    "names a rendezvous folder given as %s by its real name",
    (spelling, workingFrom, name) => {
      const workspace = makeWorkspace();
      mkdirSync(join(workspace.root, workingFrom), { recursive: true });

      const args = collectedConsoleArguments(
        workspace,
        {
          ALCOVE_DATA_ROOT: workspace.dataDir,
          ALCOVE_RENDEZVOUS_DIR: spelling,
        },
        join(workspace.root, workingFrom),
      );

      expect(args).toContain(`JOB_RENDEZVOUS_NAME=${name}`);
    },
  );

  it.each([".", ".."])(
    "names a single working folder given as %s by its real name",
    (spelling) => {
      const workspace = makeWorkspace();
      mkdirSync(join(workspace.dataDir, "inner"));

      const args = collectedConsoleArguments(
        workspace,
        { ALCOVE_DATA_ROOT: spelling },
        spelling === "." ? workspace.dataDir : join(workspace.dataDir, "inner"),
      );

      expect(args).toContain("JOB_RENDEZVOUS_NAME=data");
    },
  );
});

describe("option validation", () => {
  it("refuses a port outside 1-65535, before touching the engine", () => {
    const workspace = makeWorkspace();
    installEngine(workspace, "docker");
    const launcher = stampedLauncher(workspace);

    for (const port of ["0", "65536", "999999999999999999999"]) {
      const run = runLauncher(workspace, launcher, [
        "--data-root",
        workspace.dataDir,
        "--port",
        port,
      ]);
      expect(run.status).not.toBe(0);
      expect(run.stdout).toMatch(/between 1 and 65535/);
    }
    expect(engineCalls(workspace)).toBe("");
  });
});

describe("container text", () => {
  it("drops a raw carriage return from container text", () => {
    const workspace = makeWorkspace();
    // Left alone, a raw CR rewrites the terminal line it lands on.
    const run = sourced(
      workspace,
      `alcove_say_from_container "$(printf 'before\\rafter')" | cat -v`,
    );

    expect(run.status).toBe(0);
    expect(run.stdout.trim()).toBe("beforeafter");
  });
});

describe("the doctor loop", () => {
  const doctorRuns = (workspace) =>
    engineCalls(workspace)
      .split("\n")
      .filter((line) => line.includes(" doctor "));

  /** A stamped launcher run over the working folder alone. */
  function runOverDataRoot(workspace, input = "") {
    return runLauncher(
      workspace,
      stampedLauncher(workspace),
      ["--data-root", workspace.dataDir, "--no-browser"],
      input,
    );
  }

  it("prints the checks' own lines and runs again after a finding", () => {
    const workspace = makeWorkspace();
    installEngine(workspace, "docker");
    stageVerdict(workspace, 1, 78, NOT_READY);

    // Accept the first run again, decline the second: the checks run twice,
    // and the console is never reached.
    const run = runOverDataRoot(workspace, "y\nn\n");

    // Verbatim, as the container wrote them: the image owns the words.
    expect(printed(run)).toContain(
      "      MEANING: the folder cannot be written to, {even} as this account.",
    );
    expect(printed(run)).toContain(
      '      ACTION:  ask for write permission on "the folder".',
    );
    expect(run.stdout).toMatch(/troubleshooting\.md/);
    expect(doctorRuns(workspace)).toHaveLength(2);
    expect(engineCalls(workspace)).not.toMatch(/serve/);
  });

  it("stops on a declined run again without starting the console", () => {
    const workspace = makeWorkspace();
    installEngine(workspace, "docker");
    stageVerdict(workspace, 1, 78, NOT_READY);

    const run = runOverDataRoot(workspace, "n\n");

    expect(run.status).not.toBe(0);
    expect(run.stdout).toMatch(/Stopping without starting the console/);
    expect(engineCalls(workspace)).not.toMatch(/serve/);
  });

  it("stops rather than loops when stdin closes during the run-again prompt", () => {
    const workspace = makeWorkspace();
    installEngine(workspace, "docker");
    stageVerdict(workspace, 1, 78, NOT_READY);

    // No input at all: a run without a TTY whose checks keep finding something
    // must stop after one doctor run, not spin the engine on a prompt nobody
    // will answer.
    const run = runOverDataRoot(workspace);

    expect(run.status).not.toBe(0);
    expect(doctorRuns(workspace)).toHaveLength(1);
    expect(engineCalls(workspace)).not.toMatch(/serve/);
  });

  it("stops on checks that could not run, pointing at their ACTION line", () => {
    const workspace = makeWorkspace();
    installEngine(workspace, "docker");
    stageVerdict(workspace, 1, 69, COULD_NOT_RUN);

    const run = runOverDataRoot(workspace, "y\n");

    expect(run.status).not.toBe(0);
    expect(printed(run)).toContain(
      "COULD NOT RUN THE CHECKS - fix the failure above and run this again.",
    );
    expect(run.stdout).toMatch(/Follow the ACTION line above/);
    // Not offered again: a run that established nothing has no finding to fix.
    expect(run.stdout).not.toMatch(/Run the checks again/);
    expect(doctorRuns(workspace)).toHaveLength(1);
    expect(engineCalls(workspace)).not.toMatch(/serve/);
  });

  it.each([
    [125, /The container could not be started \(exit 125\)/],
    [64, /The checks refused a value they were given/],
    [3, /exit 3, which this launcher does not know/],
  ])("stops on exit %i and says what that code means", (exitCode, message) => {
    const workspace = makeWorkspace();
    installEngine(workspace, "docker");
    stageVerdict(workspace, 1, exitCode, "");

    const run = runOverDataRoot(workspace, "y\n");

    expect(run.status).not.toBe(0);
    expect(run.stdout).toMatch(message);
    expect(doctorRuns(workspace)).toHaveLength(1);
    expect(engineCalls(workspace)).not.toMatch(/serve/);
  });

  describe("when the engine cannot start a container over a linked folder", () => {
    function linkedWorkingFolder(workspace) {
      const link = join(workspace.root, "work-link");
      symlinkSync(workspace.dataDir, link);
      return link;
    }

    it("names the link, where it leads and the fix, after the engine's message", () => {
      const workspace = makeWorkspace();
      installEngine(workspace, "docker");
      const link = linkedWorkingFolder(workspace);
      stageVerdict(
        workspace,
        1,
        125,
        `docker: Error response from daemon: mkdir ${link}: file exists`,
      );

      const run = runLauncher(
        workspace,
        stampedLauncher(workspace),
        ["--data-root", link, "--no-browser"],
        "y\n",
      );

      expect(run.status).toBe(1);
      const output = printed(run);
      expect(output).toMatch(/could not be started \(exit 125\)/);
      expect(output).toContain(`The working folder is given as ${link},`);
      expect(output).toContain(`a link to ${workspace.dataDir}.`);
      expect(output).toMatch(
        /Docker Desktop: Settings, Resources, File sharing/,
      );
      expect(output).toMatch(
        /a Podman machine: the folders the machine mounts/,
      );
      expect(output).toContain(
        `launcher with ${workspace.dataDir} as the folder.`,
      );
    });

    it("names each linked folder and leaves a plain one out", () => {
      const workspace = makeWorkspace();
      installEngine(workspace, "docker");
      const link = linkedWorkingFolder(workspace);
      const { inputDir, shared } = runModeLayout(workspace);
      const sharedLink = join(workspace.root, "shared-link");
      symlinkSync(shared, sharedLink);
      stageVerdict(workspace, 1, 0, ALL_PASSED);
      writeFileSync(join(workspace.stubDir, "exchange-exit"), "125");

      const run = runLauncher(workspace, stampedLauncher(workspace), [
        "--data-root",
        link,
        "--input-dir",
        inputDir,
        "--rendezvous-dir",
        sharedLink,
        "--exchange",
        "clients.csv",
      ]);

      expect(run.status).toBe(125);
      const output = printed(run);
      expect(output).toContain(`The working folder is given as ${link},`);
      expect(output).toContain(
        `The rendezvous folder is given as ${sharedLink},`,
      );
      expect(output).toContain(`a link to ${shared}.`);
      expect(output).not.toContain("The input folder is given as");
      expect(exchangeRuns(workspace)).toHaveLength(1);
    });

    it("adds nothing when no folder is a link", () => {
      const workspace = makeWorkspace();
      installEngine(workspace, "docker");
      stageVerdict(workspace, 1, 125, "docker: Error response from daemon.");

      const run = runOverDataRoot(workspace, "y\n");

      expect(run.status).not.toBe(0);
      expect(printed(run)).toMatch(/could not be started \(exit 125\)/);
      expect(printed(run)).not.toContain("is given as");
      expect(printed(run)).not.toContain("File sharing");
    });

    it("adds nothing when the checks run and a linked folder fails them", () => {
      const workspace = makeWorkspace();
      installEngine(workspace, "docker");
      const link = linkedWorkingFolder(workspace);
      stageVerdict(workspace, 1, 78, NOT_READY);

      const run = runLauncher(
        workspace,
        stampedLauncher(workspace),
        ["--data-root", link, "--no-browser"],
        "n\n",
      );

      expect(run.status).not.toBe(0);
      expect(printed(run)).not.toContain("is given as");
    });
  });

  it("runs the mount checks against every folder the console is given", () => {
    // A fault in any one of them is a reason not to start. Checking the shared
    // folder alone leaves the other two to fail as an EACCES after the browser
    // has opened.
    const workspace = makeWorkspace();
    installEngine(workspace, "docker");
    const inputDir = join(workspace.root, "input");
    const rendezvous = join(workspace.root, "shared");
    mkdirSync(inputDir);
    mkdirSync(rendezvous);
    stageVerdict(workspace, 1, 0, ALL_PASSED);
    stageVerdict(workspace, 2, 0, ALL_PASSED);
    stageVerdict(workspace, 3, 78, NOT_READY);
    const launcher = stampedLauncher(workspace);

    runLauncher(
      workspace,
      launcher,
      [
        "--data-root",
        workspace.dataDir,
        "--input-dir",
        inputDir,
        "--rendezvous-dir",
        rendezvous,
        "--no-browser",
      ],
      "n\n",
    );

    const runs = doctorRuns(workspace);
    expect(runs).toHaveLength(3);
    expect(runs[0]).toContain(`--volume ${workspace.dataDir}:/rz `);
    expect(runs[1]).toContain(`--volume ${inputDir}:/rz:ro `);
    expect(runs[2]).toContain(`--volume ${rendezvous}:/rz `);
    expect(runs[0]).toMatch(/ doctor mount \/rz$/);
    expect(runs[0]).toContain(`docker.io/gumdi/alcove@${TEST_DIGEST}`);
    expect(engineCalls(workspace)).not.toMatch(/serve/);
  });

  it("checks a folder given by a bare name at its absolute path", () => {
    // A bare name passed to --volume as given is a named volume: empty, and
    // not the folder the launcher has just found on disk.
    const workspace = makeWorkspace();
    installEngine(workspace, "docker");
    mkdirSync(join(workspace.root, "input"));
    mkdirSync(join(workspace.root, "shared"));
    stageVerdict(workspace, 1, 0, ALL_PASSED);
    stageVerdict(workspace, 2, 0, ALL_PASSED);
    stageVerdict(workspace, 3, 78, NOT_READY);
    runLauncher(
      workspace,
      stampedLauncher(workspace),
      [
        "--data-root",
        "data",
        "--input-dir",
        "input",
        "--rendezvous-dir",
        "./shared",
        "--no-browser",
      ],
      "n\n",
      {},
      workspace.root,
    );

    const runs = doctorRuns(workspace);
    expect(runs).toHaveLength(3);
    expect(runs[0]).toContain(`--volume ${workspace.root}/data:/rz `);
    expect(runs[1]).toContain(`--volume ${workspace.root}/input:/rz:ro `);
    expect(runs[2]).toContain(`--volume ${workspace.root}/shared:/rz `);
  });

  it("runs the checks once for a folder given under two spellings", () => {
    const workspace = makeWorkspace();
    installEngine(workspace, "docker");
    stageVerdict(workspace, 1, 0, ALL_PASSED);

    const run = sourced(
      workspace,
      "ALCOVE_ENGINE=docker ALCOVE_IMAGE_DIGEST='" +
        TEST_DIGEST +
        "'\nALCOVE_DATA_ROOT=data\nALCOVE_INPUT_DIR=./data\n" +
        "alcove_collect_directories >/dev/null && alcove_check_console_directories",
      {},
      workspace.root,
    );

    expect(run.status).toBe(0);
    const runs = doctorRuns(workspace);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toContain(`--volume ${workspace.dataDir}:/rz `);
  });

  it("runs the checks once when the same folder was given for everything", () => {
    const workspace = makeWorkspace();
    installEngine(workspace, "docker");
    stageVerdict(workspace, 1, 78, NOT_READY);
    const launcher = stampedLauncher(workspace);

    runLauncher(
      workspace,
      launcher,
      [
        "--data-root",
        workspace.dataDir,
        "--input-dir",
        workspace.dataDir,
        "--rendezvous-dir",
        workspace.dataDir,
        "--no-browser",
      ],
      "n\n",
    );

    expect(doctorRuns(workspace)).toHaveLength(1);
  });
});

describe("what each folder has to answer", () => {
  // The console writes in the working and rendezvous folders and only reads the
  // input folder: it lists the CSVs there, and the exchange reads the selected
  // one in place. Mounting that folder read-only is a documented setup, so the
  // checks' write findings must not decide whether the console starts.
  const WRITE_ACTION =
    "ACTION:  see 'The folder cannot be written to' on the troubleshooting page,";

  const doctorRuns = (workspace) =>
    engineCalls(workspace)
      .split("\n")
      .filter((line) => line.includes(" doctor "));

  /** A workspace with an engine installed and a folder made per name. */
  function withFolders(names) {
    const workspace = makeWorkspace();
    installEngine(workspace, "docker");
    const folders = {};
    for (const name of names) {
      folders[name] = join(workspace.root, name);
      mkdirSync(folders[name]);
    }
    return { workspace, folders };
  }

  /** A stamped launcher run over the working folder and the folders named. */
  function runWith(workspace, folders, input = "") {
    const args = ["--data-root", workspace.dataDir];
    if (folders.input) args.push("--input-dir", folders.input);
    if (folders.shared) args.push("--rendezvous-dir", folders.shared);
    return runLauncher(
      workspace,
      stampedLauncher(workspace),
      [...args, "--no-browser"],
      input,
    );
  }

  it("starts past an input folder it can read and cannot write", () => {
    const { workspace, folders } = withFolders(["input", "shared"]);
    stageVerdict(workspace, 1, 0, ALL_PASSED);
    stageVerdict(workspace, 2, 78, READ_ONLY);
    // The rendezvous folder is what stops this run, so the flow is observed
    // past the input folder without the console being started.
    stageVerdict(workspace, 3, 78, NOT_READY);

    const run = runWith(workspace, folders, "n\n");

    const runs = doctorRuns(workspace);
    expect(runs).toHaveLength(3);
    // Mounted read-only, as the console mounts it.
    expect(runs[1]).toContain(`--volume ${folders.input}:/rz:ro `);
    expect(run.stdout).toMatch(/The console can read this folder/);
    // The refused write is not put to the operator as something to fix: it is
    // the folder they mounted read-only, doing what they asked of it.
    expect(printed(run)).not.toContain(WRITE_ACTION);
    // The rendezvous folder is held to the whole set of checks, and this run
    // stopped there rather than at the input folder.
    expect(printed(run)).toContain(
      'ACTION:  ask for write permission on "the folder".',
    );
  });

  it("stops on an input folder it cannot read, showing why", () => {
    // A folder the doctor cannot read ends its run with 69 before any write,
    // which is what tells it apart from a read-only one.
    const { workspace, folders } = withFolders(["input"]);
    stageVerdict(workspace, 1, 0, ALL_PASSED);
    stageVerdict(workspace, 2, 69, COULD_NOT_RUN);

    const run = runWith(workspace, folders);

    expect(run.status).not.toBe(0);
    expect(doctorRuns(workspace)).toHaveLength(2);
    expect(run.stdout).toMatch(/is not there, or is not a directory/);
    expect(run.stdout).toMatch(/Follow the ACTION line above/);
    expect(run.stdout).not.toMatch(/The console can read this folder/);
    expect(engineCalls(workspace)).not.toMatch(/serve/);
  });

  it("stops on an input folder whose check could not start a container", () => {
    const { workspace, folders } = withFolders(["input"]);
    stageVerdict(workspace, 1, 0, ALL_PASSED);
    stageVerdict(workspace, 2, 125, "docker: Error response from daemon.");

    const run = runWith(workspace, folders);

    expect(run.status).not.toBe(0);
    expect(run.stdout).toContain("docker: Error response from daemon.");
    expect(run.stdout).toMatch(/could not be started \(exit 125\)/);
    expect(run.stdout).not.toMatch(/The console can read this folder/);
    expect(engineCalls(workspace)).not.toMatch(/serve/);
  });

  it("holds a folder given as input and rendezvous to the writes", () => {
    // The same folder for both is the partner's rendezvous as well, and that
    // one is written: the stricter requirement is the one that applies, and it
    // is checked once rather than twice.
    const { workspace, folders } = withFolders(["shared"]);
    stageVerdict(workspace, 1, 0, ALL_PASSED);
    stageVerdict(workspace, 2, 78, READ_ONLY);

    const run = runWith(
      workspace,
      { input: folders.shared, shared: folders.shared },
      "n\n",
    );

    expect(run.status).not.toBe(0);
    const runs = doctorRuns(workspace);
    expect(runs).toHaveLength(2);
    expect(runs[1]).toContain(`--volume ${folders.shared}:/rz `);
    expect(printed(run)).toContain(WRITE_ACTION);
    expect(run.stdout).not.toMatch(/The console can read this folder/);
    expect(engineCalls(workspace)).not.toMatch(/serve/);
  });

  describe("a folder reached through a link to another folder", () => {
    /** The launcher's own folder checks over the working folder and the other
     * folders named, each given as a path; returns the doctor's mount runs. */
    function runOver(workspace, folders) {
      installEngine(workspace, "docker");
      stageVerdict(workspace, 1, 0, ALL_PASSED);
      const assignments = [
        `ALCOVE_DATA_ROOT='${folders.data}'`,
        `ALCOVE_INPUT_DIR='${folders.input ?? ""}'`,
        `ALCOVE_RENDEZVOUS_DIR='${folders.shared ?? ""}'`,
      ].join("\n");
      const run = spawnSync(
        BASH,
        [
          "-c",
          `. '${stampedLauncher(workspace)}'\nALCOVE_ENGINE=docker\n${assignments}\n` +
            "alcove_collect_directories >/dev/null && alcove_check_console_directories",
        ],
        {
          encoding: "utf8",
          timeout: 30_000,
          env: launcherEnvironment(workspace),
        },
      );
      expect(run.status).toBe(0);
      return doctorRuns(workspace);
    }

    it("checks a rendezvous folder that links to the working folder once", () => {
      const workspace = makeWorkspace();
      symlinkSync(workspace.dataDir, join(workspace.root, "shared-link"));

      const runs = runOver(workspace, {
        data: workspace.dataDir,
        shared: join(workspace.root, "shared-link"),
      });

      expect(runs).toHaveLength(1);
      expect(runs[0]).toContain(`--volume ${workspace.dataDir}:/rz `);
    });

    it("checks a working folder that is a link to the folder it shares once", () => {
      const workspace = makeWorkspace();
      const shared = join(workspace.root, "shared");
      mkdirSync(shared);
      symlinkSync(shared, join(workspace.root, "work-link"));

      const runs = runOver(workspace, {
        data: join(workspace.root, "work-link"),
        shared,
      });

      expect(runs).toHaveLength(1);
      expect(runs[0]).toContain(`--volume ${workspace.root}/work-link:/rz `);
    });

    it("holds an input link to the rendezvous folder to the writes, once", () => {
      const workspace = makeWorkspace();
      const shared = join(workspace.root, "shared");
      mkdirSync(shared);
      symlinkSync(shared, join(workspace.root, "input-link"));

      const runs = runOver(workspace, {
        data: workspace.dataDir,
        input: join(workspace.root, "input-link"),
        shared,
      });

      expect(runs).toHaveLength(2);
      expect(runs[1]).toContain(`--volume ${workspace.root}/input-link:/rz `);
      expect(runs[1]).not.toContain(":ro");
    });
  });
});

describe("engine detection", () => {
  it("prefers docker", () => {
    const workspace = makeWorkspace();
    installEngine(workspace, "docker");
    installEngine(workspace, "podman");
    stageVerdict(workspace, 1, 78, NOT_READY);
    const launcher = stampedLauncher(workspace);

    const run = runLauncher(
      workspace,
      launcher,
      ["--data-root", workspace.dataDir, "--no-browser"],
      "n\n",
    );

    expect(run.stdout).toMatch(/Using docker\./);
  });

  it("falls back to podman when docker does not answer", () => {
    const workspace = makeWorkspace();
    installEngine(workspace, "docker");
    installEngine(workspace, "podman");
    breakEngine(workspace, "docker");
    stageVerdict(workspace, 1, 78, NOT_READY);
    const launcher = stampedLauncher(workspace);

    const run = runLauncher(
      workspace,
      launcher,
      ["--data-root", workspace.dataDir, "--no-browser"],
      "n\n",
    );

    expect(run.stdout).toMatch(/Using podman\./);
  });

  it("says so when neither answers", () => {
    const workspace = makeWorkspace();
    const launcher = stampedLauncher(workspace);

    const run = spawnSync(BASH, [launcher, "--data-root", workspace.dataDir], {
      encoding: "utf8",
      timeout: 60_000,
      input: "",
      // Only the stub directory and node's own: no engine of any kind.
      env: { ...process.env, PATH: workspace.binDir },
    });

    expect(run.status).not.toBe(0);
    expect(run.stdout).toMatch(/Neither docker nor podman answered/);
  });
});

describe("starting the console", () => {
  async function freePort() {
    return await new Promise((settle) => {
      const probe = createServer();
      probe.listen(0, "127.0.0.1", () => {
        const { port } = probe.address();
        probe.close(() => settle(port));
      });
    });
  }

  it("publishes to host loopback and opens on the port it published", async () => {
    const workspace = makeWorkspace();
    stubUname(workspace, "Linux");
    installEngine(workspace, "docker");
    stageVerdict(workspace, 1, 0, ALL_PASSED);
    const launcher = stampedLauncher(workspace);
    const port = await freePort();

    const child = spawn(
      BASH,
      [
        launcher,
        "--data-root",
        workspace.dataDir,
        "--port",
        String(port),
        "--no-browser",
      ],
      { env: launcherEnvironment(workspace), detached: true },
    );

    let output = "";
    const ready = new Promise((settle, fail) => {
      const giveUp = setTimeout(() => fail(new Error(output)), 30_000);
      child.stdout.on("data", (chunk) => {
        output += chunk;
        if (output.includes("The console is at")) {
          clearTimeout(giveUp);
          settle();
        }
      });
      child.on("exit", () => {
        clearTimeout(giveUp);
        fail(new Error(`the launcher exited early:\n${output}`));
      });
    });

    try {
      await ready;
    } finally {
      // The whole group: the stub holding the port is the launcher's own child.
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    }

    expect(output).toContain(`The console is at http://127.0.0.1:${port}`);

    const serveRun = engineCalls(workspace)
      .split("\n")
      .find((line) => line.includes("serve"));
    // The publish binding is the console's whole reachability control, and --rm
    // is what makes "nothing persists between runs" true.
    expect(serveRun).toContain(`--publish 127.0.0.1:${port}:3000`);
    expect(serveRun).toContain("run --rm");
    expect(serveRun).toContain("--env JOB_DATA_ROOT=/data");
    expect(serveRun).toContain(`--volume ${workspace.dataDir}:/data`);
    // Running as the operator is what makes the mounted folder writable, and
    // the override is what gives the console somewhere it can still put a
    // pasted SFTP credential once it is no longer the image's own account.
    expect(serveRun).toContain(`--user ${OPERATOR_IDENTITY}`);
    expect(serveRun).toContain(
      "--env JOB_SFTP_CREDENTIAL_DIR=/tmp/alcove-sftp-credentials",
    );
    // With one folder for everything, the input and rendezvous directories are
    // left to fall back to JOB_DATA_ROOT rather than mounted a second time.
    expect(serveRun).not.toContain("JOB_INPUT_DIR");
    expect(serveRun).not.toContain("JOB_RENDEZVOUS_DIR");
    // The folder's own name still travels: the container sees only /data, which
    // is this launcher's name for it rather than the operator's.
    expect(serveRun).toContain(
      `--env JOB_RENDEZVOUS_NAME=${basename(workspace.dataDir)}`,
    );
  }, 45_000);
});

/** A working folder holding alcove.yaml, with an input folder and a shared
 * folder beside it. */
function runModeLayout(workspace) {
  const inputDir = join(workspace.root, "input");
  const shared = join(workspace.root, "shared");
  mkdirSync(inputDir);
  mkdirSync(shared);
  writeFileSync(join(workspace.dataDir, "alcove.yaml"), "channel: filedrop\n");
  return { inputDir, shared };
}

const exchangeRuns = (workspace) =>
  engineCalls(workspace)
    .split("\n")
    .filter((line) => line.split(" ").includes("exchange"));

const doctorCalls = (workspace) =>
  engineCalls(workspace)
    .split("\n")
    .filter((line) => line.includes(" doctor "));

/** Shell assignments for the launcher's folder variables. */
function folderAssignments(folders) {
  return Object.entries(folders)
    .map(([name, value]) => `${name}='${value}'`)
    .join("\n");
}

describe("telling the console where the launcher and its folders are", () => {
  it("passes the launcher and every folder it was started with", () => {
    const workspace = makeWorkspace();
    const args = consoleArguments(workspace, {
      ALCOVE_DATA_ROOT: "/home/dana/work",
      ALCOVE_INPUT_DIR: "/home/dana/input",
      ALCOVE_RENDEZVOUS_DIR: "/home/dana/shared",
    });
    expect(args).toContain(`JOB_LAUNCHER_PATH=${realpathSync(LAUNCHER)}`);
    expect(args).toContain("JOB_DATA_ROOT_HOST_PATH=/home/dana/work");
    expect(args).toContain("JOB_INPUT_DIR_HOST_PATH=/home/dana/input");
    expect(args).toContain("JOB_RENDEZVOUS_DIR_HOST_PATH=/home/dana/shared");
  });

  it("passes no folder the launcher was not started with", () => {
    const workspace = makeWorkspace();
    const args = consoleArguments(workspace, {
      ALCOVE_DATA_ROOT: "/home/dana/work",
    }).join(" ");
    expect(args).toContain("JOB_DATA_ROOT_HOST_PATH=/home/dana/work");
    expect(args).not.toContain("JOB_INPUT_DIR_HOST_PATH");
    expect(args).not.toContain("JOB_RENDEZVOUS_DIR_HOST_PATH");
  });
});

describe("the run mode", () => {
  it("runs the exchange over the console's own mounts and account", () => {
    for (const withInput of [true, false]) {
      const workspace = makeWorkspace();
      stubUname(workspace, "Linux");
      const { inputDir, shared } = runModeLayout(workspace);
      const folders = {
        ALCOVE_DATA_ROOT: workspace.dataDir,
        ALCOVE_RENDEZVOUS_DIR: shared,
        ...(withInput ? { ALCOVE_INPUT_DIR: inputDir } : {}),
        ALCOVE_CONTAINER_NAME: "alcove-console-1",
        ALCOVE_EXCHANGE_INPUT: "clients.csv",
      };

      const run = sourced(
        workspace,
        `${folderAssignments(folders)}\n` +
          'alcove_build_console_arguments\nprintf "console %s\\n" "${ALCOVE_CONSOLE_ARGUMENTS[@]}"\n' +
          'alcove_build_exchange_arguments\nprintf "exchange %s\\n" "${ALCOVE_EXCHANGE_ARGUMENTS[@]}"',
      );
      expect(run.status).toBe(0);
      const lines = run.stdout.trim().split("\n");
      const vector = (prefix) =>
        lines
          .filter((line) => line.startsWith(`${prefix} `))
          .map((line) => line.slice(prefix.length + 1));
      const consoleVector = vector("console");
      const exchange = vector("exchange");

      expect(volumeSpecs(exchange)).toEqual(volumeSpecs(consoleVector));
      expect(exchange).toContain(OPERATOR_IDENTITY);
      expect(consoleVector).toContain(OPERATOR_IDENTITY);
      expect(exchange.slice(-7)).toEqual([
        "docker.io/gumdi/alcove@@@ALCOVE_IMAGE_DIGEST@@",
        "exchange",
        "--config-file",
        "/data/alcove.yaml",
        "--log-file=exchange.log",
        withInput ? "/input/clients.csv" : "/data/clients.csv",
        "./",
      ]);
      expect(exchange[exchange.indexOf("--workdir") + 1]).toBe("/data");
      expect(exchange.join(" ")).not.toMatch(/--publish|--name|serve/);
    }
  });

  it("mounts the folders it is given, checks each, and runs the exchange once", () => {
    const workspace = makeWorkspace();
    stubUname(workspace, "Linux");
    installEngine(workspace, "docker");
    const { inputDir, shared } = runModeLayout(workspace);
    stageVerdict(workspace, 1, 0, ALL_PASSED);

    const run = runLauncher(workspace, stampedLauncher(workspace), [
      "--data-root",
      workspace.dataDir,
      "--input-dir",
      inputDir,
      "--rendezvous-dir",
      shared,
      "--exchange",
      "clients.csv",
    ]);

    expect(run.status).toBe(0);
    expect(doctorCalls(workspace)).toHaveLength(3);
    const runs = exchangeRuns(workspace);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toContain(
      `--volume ${workspace.dataDir}:/data --volume ${inputDir}:/input:ro ` +
        `--volume ${shared}:/rendezvous --workdir /data ` +
        `docker.io/gumdi/alcove@${TEST_DIGEST} exchange --config-file ` +
        "/data/alcove.yaml --log-file=exchange.log /input/clients.csv ./",
    );
    expect(engineCalls(workspace)).not.toMatch(/serve/);
  });

  it("refuses --exchange without --data-root, or with a path, before touching the engine", () => {
    const workspace = makeWorkspace();
    installEngine(workspace, "docker");
    const launcher = stampedLauncher(workspace);

    const noRoot = runLauncher(workspace, launcher, ["--exchange", "a.csv"]);
    expect(noRoot.status).toBe(64);
    expect(noRoot.stdout).toMatch(/--exchange needs --data-root/);

    const withPath = runLauncher(workspace, launcher, [
      "--data-root",
      workspace.dataDir,
      "--exchange",
      "../a.csv",
    ]);
    expect(withPath.status).toBe(64);
    expect(withPath.stdout).toMatch(/the name of a file in the input folder/);
    expect(engineCalls(workspace)).toBe("");
  });

  it("stops on a finding without asking to run the checks again", () => {
    const workspace = makeWorkspace();
    installEngine(workspace, "docker");
    runModeLayout(workspace);
    stageVerdict(workspace, 1, 78, NOT_READY);

    const run = runLauncher(
      workspace,
      stampedLauncher(workspace),
      ["--data-root", workspace.dataDir, "--exchange", "clients.csv"],
      "y\ny\n",
    );

    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(/Stopping without running the exchange/);
    expect(run.stdout).not.toMatch(/Run the checks again/);
    expect(doctorCalls(workspace)).toHaveLength(1);
    expect(exchangeRuns(workspace)).toHaveLength(0);
  });

  it("ends with the exchange's own exit code", () => {
    const workspace = makeWorkspace();
    installEngine(workspace, "docker");
    runModeLayout(workspace);
    stageVerdict(workspace, 1, 0, ALL_PASSED);
    writeFileSync(join(workspace.stubDir, "exchange-exit"), "3");

    const run = runLauncher(workspace, stampedLauncher(workspace), [
      "--data-root",
      workspace.dataDir,
      "--exchange",
      "clients.csv",
    ]);

    expect(run.status).toBe(3);
    expect(exchangeRuns(workspace)).toHaveLength(1);
  });
});
