import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  MANIFEST_NAME,
  SERVICES,
  TRACKED_PATHS,
  trackedFiles,
} from "./lib/relayHostTree.mjs";
import { startUnitService } from "./lib/unitService.mjs";
import { archiveHostTree } from "./pack-relay-host.mjs";

// The relay host's archive, packed by the command broker_core_build.yaml runs:
// what it holds, the modes its files have, both services run from it, and the
// check the signing job holds it to. The command reads packages/core/dist.
// host-pull.test.mjs takes the same archive through pull.sh.

const here = dirname(fileURLToPath(import.meta.url));
const PACK = join(here, "pack-relay-host.mjs");

const created = [];
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "pack-relay-host-"));
  created.push(dir);
  return dir;
}

/** Packs under `umask`, as the workflow's step does. */
function pack(umask) {
  const dir = scratch();
  const archive = join(dir, "relay-host.tar.gz");
  const result = spawnSync(
    "sh",
    [
      "-c",
      `umask ${umask} && exec "$0" "$@"`,
      process.execPath,
      PACK,
      join(dir, "tree"),
      archive,
    ],
    { encoding: "utf8" },
  );
  expect(result.status, result.stderr).toBe(0);
  return { archive, printed: result.stdout.split("\n").filter(Boolean) };
}

/** The archive's members, each name to its permissions as tar prints them. */
const memberModes = (archive) =>
  Object.fromEntries(
    execFileSync("tar", ["-tzvf", archive], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split(/\s+/))
      .map((fields) => [fields.at(-1), fields[0]]),
  );

// The packer takes GNU tar's options, which macOS's tar has not.
describe.skipIf(process.platform !== "linux")(
  "the packed archive",
  { timeout: 60_000 },
  () => {
    let packed;
    let tree;
    beforeAll(() => {
      packed = pack("022");
      tree = scratch();
      execFileSync("tar", ["-xzf", packed.archive, "-C", tree]);
    }, 60_000);

    const services = [];
    afterEach(async () => {
      for (const service of services.splice(0)) await service.stop();
    });
    const start = async (unit, options) => {
      const service = await startUnitService(
        readFileSync(join(tree, unit), "utf8"),
        tree,
        options,
      );
      services.push(service);
      return service;
    };

    it("holds the two services, the tracked files and the manifest, which it prints", () => {
      const expected = [
        ...Object.values(SERVICES),
        ...trackedFiles(resolve(here, "..")).map(({ path }) => path),
      ].sort();
      expect(packed.printed).toEqual([...expected, MANIFEST_NAME]);
      expect(Object.keys(memberModes(packed.archive))).toEqual(packed.printed);
      for (const path of TRACKED_PATHS) {
        expect(
          expected.some((name) => name === path || name.startsWith(`${path}/`)),
          path,
        ).toBe(true);
      }
    });

    it("has a manifest sha256sum accepts, with a line for every other file", () => {
      expect(
        execFileSync("sha256sum", ["-c", MANIFEST_NAME], {
          cwd: tree,
          encoding: "utf8",
        }),
      ).toBe(
        packed.printed
          .slice(0, -1)
          .map((name) => `${name}: OK\n`)
          .join(""),
      );
    });

    it("keeps git's execute permission and gives every other file 644", () => {
      const modes = memberModes(packed.archive);
      const executable = trackedFiles(resolve(here, ".."))
        .filter(({ mode }) => mode === 0o755)
        .map(({ path }) => path);
      for (const script of [
        "infra/broker/install.sh",
        "infra/host-pull/install.sh",
        "infra/relay/install.sh",
        "infra/relay/verify.sh",
      ]) {
        expect(executable).toContain(script);
      }
      for (const [name, mode] of Object.entries(modes)) {
        expect(mode, name).toBe(
          executable.includes(name) ? "-rwxr-xr-x" : "-rw-r--r--",
        );
      }
    });

    it.each(["077", "000"])("is the same bytes under umask %s", (umask) => {
      expect(
        readFileSync(pack(umask).archive).equals(readFileSync(packed.archive)),
      ).toBe(true);
    });

    it("is unpacked here with no node_modules above it", () => {
      for (let dir = tree; ; dir = dirname(dir)) {
        expect(existsSync(join(dir, "node_modules")), dir).toBe(false);
        if (dir === dirname(dir)) break;
      }
    });

    it("runs the broker as its unit does, answering the health check and an upgrade", async () => {
      const broker = await start("infra/broker/alcove-broker.service", {
        env: { ALCOVE_BROKER_PORT: "0" },
      });
      const health = await fetch(`http://127.0.0.1:${broker.port}/api/health`);
      expect(health.status).toBe(200);
      expect(await health.text()).toBe("ready\n");

      const socket = new WebSocket(
        `ws://127.0.0.1:${broker.port}/api/peerjs?key=peerjs&id=packed-peer&token=t`,
      );
      const message = await new Promise((done, fail) => {
        socket.addEventListener("message", ({ data }) => done(data));
        socket.addEventListener("error", () => fail(new Error("no upgrade")));
      });
      expect(JSON.parse(message)).toMatchObject({ type: "OPEN" });
      socket.close();
      expect(await broker.stop()).toBe(0);
      expect(broker.stderr()).toBe("");
    });

    it("runs the WebSocket relay as its unit does, answering on its path", async () => {
      const state = scratch();
      const relay = await start("infra/relay/alcove-relay-websocket.service", {
        replace: {
          __ALCOVE_RELAY_WEBSOCKET_PORT__: "0",
          "/var/lib/alcove-relay/turndb": join(state, "turndb"),
          "/var/lib/alcove-relay-websocket/counters": join(state, "counters"),
        },
      });
      // No plain request is served there; install.sh waits for this answer.
      const answer = await fetch(`http://127.0.0.1:${relay.port}/relay`);
      expect(answer.status).toBe(404);
      expect(await relay.stop()).toBe(0);
      expect(existsSync(join(state, "counters"))).toBe(true);
    });

    describe("checked before it is signed", () => {
      // As the signing job has it: a checkout of what was packed, and no
      // node_modules. Committed here from the files, so that an uncommitted
      // edit is compared with itself.
      let checkout;
      beforeAll(() => {
        const root = resolve(here, "..");
        checkout = scratch();
        const git = (...args) =>
          execFileSync("git", ["-C", checkout, ...args], {
            env: {
              ...process.env,
              GIT_CONFIG_GLOBAL: "/dev/null",
              GIT_CONFIG_NOSYSTEM: "1",
              GIT_AUTHOR_NAME: "Fixture",
              GIT_AUTHOR_EMAIL: "fixture@example.com",
              GIT_COMMITTER_NAME: "Fixture",
              GIT_COMMITTER_EMAIL: "fixture@example.com",
            },
          });
        const place = (name) => {
          mkdirSync(dirname(join(checkout, name)), { recursive: true });
          copyFileSync(join(root, name), join(checkout, name));
        };
        git("init", "-q");
        const tracked = trackedFiles(root);
        for (const { path } of tracked) place(path);
        git("add", "-f", "--", ...TRACKED_PATHS);
        for (const { path, mode } of tracked) {
          const chmod = mode === 0o755 ? "+x" : "-x";
          git("update-index", `--chmod=${chmod}`, "--", path);
        }
        git("commit", "-q", "-m", "packed");
        place("scripts/check-relay-host-archive.mjs");
        place("scripts/lib/relayHostTree.mjs");
      }, 60_000);

      const check = (...args) =>
        spawnSync(
          process.execPath,
          [join(checkout, "scripts/check-relay-host-archive.mjs"), ...args],
          { encoding: "utf8" },
        );

      it("passes the archive the packer writes", () => {
        const result = check(packed.archive);
        expect(result.stderr).toBe("");
        expect(result.status).toBe(0);
      });

      it.each([
        [
          "one changed byte in an install script",
          (dir) => {
            const path = join(dir, "infra/relay/install.sh");
            const bytes = readFileSync(path);
            bytes[bytes.length - 2] ^= 1;
            writeFileSync(path, bytes);
          },
          "infra/relay/install.sh does not hold what git records at HEAD.",
        ],
        [
          "a changed mode",
          (dir) => chmodSync(join(dir, "infra/broker/install.sh"), 0o644),
          "infra/broker/install.sh is -rw-r--r--, and git records -rwxr-xr-x at HEAD.",
        ],
        [
          "an extra file",
          (dir, names) => {
            writeFileSync(join(dir, "infra/relay/extra.sh"), "true\n");
            return [...names, "infra/relay/extra.sh"];
          },
          "infra/relay/extra.sh is not a file the archive may hold.",
        ],
        [
          "a missing file",
          (dir, names) => names.filter((name) => name !== "NOTICE"),
          "NOTICE is missing from the archive.",
        ],
        [
          "a link",
          (dir) => {
            rmSync(join(dir, "NOTICE"));
            symlinkSync("LICENSE.md", join(dir, "NOTICE"));
          },
          "NOTICE is not a regular file.",
        ],
      ])("refuses %s", (_label, change, fault) => {
        const dir = scratch();
        execFileSync("tar", ["-xzpf", packed.archive, "-C", dir]);
        const names = change(dir, packed.printed) ?? packed.printed;
        const archive = join(scratch(), "changed.tar.gz");
        archiveHostTree(dir, names, archive);
        const result = check(archive);
        expect(result.stderr).toBe(`check-relay-host-archive: ${fault}\n`);
        expect(result.status).toBe(1);
      });

      it("exits 1 on an archive it cannot read", () => {
        const result = check(join(checkout, "gone.tar.gz"));
        expect(result.status).toBe(1);
        expect(result.stderr).toContain("check-relay-host-archive: ");
      });

      it("exits 1 with its usage given no archive", () => {
        const result = check();
        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(/^Usage: /);
      });
    });
  },
);

describe("trackedFiles", () => {
  /** A checkout with `files` in git's index, each name to its text. */
  function checkout(files) {
    const root = scratch();
    execFileSync("git", ["init", "-q", root]);
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    }
    return {
      root,
      git: (...args) => execFileSync("git", ["-C", root, ...args]),
    };
  }

  it("takes the files git tracks with the mode it records, not the checkout's", () => {
    const { root, git } = checkout({ "infra/a.sh": "a\n", "infra/b": "b\n" });
    git("add", "infra");
    git("update-index", "--chmod=+x", "infra/a.sh");
    chmodSync(join(root, "infra/a.sh"), 0o600);
    chmodSync(join(root, "infra/b"), 0o777);
    writeFileSync(join(root, "infra/untracked.env"), "SECRET=not-a-secret\n");
    expect(trackedFiles(root, ["infra"])).toEqual([
      { path: "infra/a.sh", mode: 0o755 },
      { path: "infra/b", mode: 0o644 },
    ]);
  });

  it("refuses a link, which pull.sh would refuse on the host", () => {
    const { root, git } = checkout({ "infra/a": "a\n" });
    symlinkSync("a", join(root, "infra/link"));
    git("add", "infra");
    expect(() => trackedFiles(root, ["infra"])).toThrow(
      "infra/link is not a regular file",
    );
  });

  it("refuses a path that matches no tracked file", () => {
    const { root, git } = checkout({ "infra/a": "a\n" });
    git("add", "infra");
    expect(() => trackedFiles(root, ["infra", "gone"])).toThrow(/gone/);
  });
});

describe("the command", () => {
  const run = (...args) =>
    spawnSync(process.execPath, [PACK, ...args], { encoding: "utf8" });

  it("exits 1 on a tree directory that exists, and leaves no archive", () => {
    const dir = scratch();
    const result = run(dir, join(dir, "a.tar.gz"));
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^pack-relay-host: EEXIST/);
    expect(existsSync(join(dir, "a.tar.gz"))).toBe(false);
  });

  it.each([[["one"]], [["one", "two", "three"]]])(
    "exits 1 with its usage given %j",
    (args) => {
      const result = run(...args);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/^Usage: /);
    },
  );
});
