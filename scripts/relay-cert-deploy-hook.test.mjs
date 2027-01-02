import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// The relay's certificate deploy hook, driven against a fixture host.
//
// What it stands in for: renew.sh handing the hook the ACME client's
// certificate and key every day, renewed or not. The hook runs from a directory
// filled by install.sh's own lines. `systemctl`, `chown` and `stat` are stubs on
// PATH, so the test needs no root and no systemd; everything else the hook runs
// is the real tool.
//
// What it cannot reach: a real lego or acme.sh run. The hook decides from the
// files it is handed, so a fixture file standing in for the client's output
// exercises the same decision.

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const BASH = existsSync("/bin/bash") ? "/bin/bash" : "bash";
const RELAY = resolve(repoRoot, "infra/relay");

// install.sh's lines that fill the directory the hook runs from.
const INSTALL_LINES = readFileSync(join(RELAY, "install.sh"), "utf8")
  .split("\n")
  .filter((line) => /^install .* "\$LIBEXEC\/certs\/"$/.test(line));

const OWN_UID = execFileSync("id", ["-u"], { encoding: "utf8" }).trim();
const OWN_GID = execFileSync("id", ["-g"], { encoding: "utf8" }).trim();

const tmpDirs = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop(), { recursive: true, force: true });
  }
});

const writeStub = (path, body) => {
  writeFileSync(path, `#!/bin/bash\n${body}\n`);
  chmodSync(path, 0o755);
};

const FRONT = "alcove-relay-front.service";
const REGISTRAR = "alcove-relay-registrar.service";

// systemd as the hook sees it: a file for each active unit in $S/active, holding
// its start in microseconds. `fail` names a unit whose next restart systemd
// refuses, leaving it up, and
// `stop-at` one whose next restart ends the hook's run first.
const SYSTEMCTL_STUB = String.raw`
for unit; do :; done
once() { [ "$(cat "$S/$1" 2>/dev/null)" = "$unit" ] && : > "$S/$1"; }
case "$1" in
  is-active) [ -f "$S/active/$unit" ]; exit ;;
  show)
    [ "$3" = ActiveEnterTimestamp ] || exit 1
    [ -f "$S/active/$unit" ] || { echo; exit 0; }
    at="$(sed 's/\(......\)$/.\1/' "$S/active/$unit")"
    date -u -d "@$at" "+%a %Y-%m-%d %H:%M:%S.$(printf '%s' "$at" | sed 's/.*\.//') UTC"
    exit ;;
esac
printf 'systemctl %s\n' "$*" >> "$CALLS"
case "$1" in
  restart | try-restart)
    if once stop-at; then kill -TERM "$PPID"; exit 1; fi
    ! once fail || exit 1
    [ "$1" = restart ] || [ -f "$S/active/$unit" ] || exit 0
    date +%s%N | sed 's/...$//' > "$S/active/$unit" ;;
esac
`;

const fixtureHost = () => {
  const root = mkdtempSync(join(tmpdir(), "relay-cert-hook-"));
  tmpDirs.push(root);
  const bin = join(root, "bin");
  const acme = join(root, "acme");
  const state = join(root, "systemd");
  const libexec = join(root, "libexec");
  for (const dir of [
    bin,
    acme,
    join(state, "active"),
    join(libexec, "certs"),
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  const installed = spawnSync(
    BASH,
    ["-c", ["set -eu", ...INSTALL_LINES].join("\n")],
    {
      encoding: "utf8",
      env: { ...process.env, HERE: RELAY, LIBEXEC: libexec },
    },
  );
  expect(installed.status, installed.stderr).toBe(0);
  const calls = join(root, "calls.log");
  writeFileSync(calls, "");
  writeStub(
    join(bin, "systemctl"),
    `S='${state}' CALLS='${calls}'\n${SYSTEMCTL_STUB}`,
  );
  writeStub(join(bin, "chown"), `printf 'chown %s\\n' "$*" >> '${calls}'`);
  const deployedOwner = join(root, "deployed-owner");
  writeFileSync(deployedOwner, OWN_UID);
  writeStub(
    join(bin, "stat"),
    `[ "$1 $2" = '-c %u' ] || exit 1\ncat '${deployedOwner}'`,
  );
  const envFile = join(root, "relay.env");
  writeFileSync(envFile, "ALCOVE_RELAY_REALM=relay.example\n");
  const crt = join(acme, "relay.example.crt");
  const key = join(acme, "relay.example.key");
  const dest = join(root, "certs");
  for (const unit of [FRONT, REGISTRAR]) {
    writeFileSync(join(state, "active", unit), `${Date.now() - 1000}000\n`);
  }
  return {
    dest,
    key,
    issue: (serial) => {
      writeFileSync(crt, `certificate ${serial}\n`);
      writeFileSync(key, `key ${serial}\n`);
    },
    stop: (unit) => rmSync(join(state, "active", unit)),
    failNextRestart: (unit) => writeFileSync(join(state, "fail"), unit),
    endRunAtRestart: (unit) => writeFileSync(join(state, "stop-at"), unit),
    setOwner: (uid) => writeFileSync(deployedOwner, uid),
    written: () =>
      ["fullchain.pem", "privkey.pem"].map(
        (name) => statSync(join(dest, name), { bigint: true }).mtimeNs,
      ),
    run: ({ status = 0, signal = null } = {}) => {
      writeFileSync(calls, "");
      const result = spawnSync(BASH, [join(libexec, "certs/deploy-hook.sh")], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          ALCOVE_RELAY_ENV_FILE: envFile,
          ALCOVE_RELAY_CERT_DIR: dest,
          ALCOVE_RELAY_CERT_SOURCE: crt,
          ALCOVE_RELAY_KEY_SOURCE: key,
        },
      });
      expect(
        { status: result.status, signal: result.signal },
        `the hook printed:\n${result.stderr}`,
      ).toEqual({ status: signal === null ? status : null, signal });
      const lines = readFileSync(calls, "utf8").split("\n").filter(Boolean);
      return {
        // The units whose restart was asked for, in order.
        restarts: lines
          .map((line) => /^systemctl (?:try-)?restart (.*)$/.exec(line)?.[1])
          .filter(Boolean),
        calls: lines,
        stderr: result.stderr,
      };
    },
  };
};

// The hook takes GNU touch, date and stat, which macOS has not.
describe.skipIf(process.platform !== "linux")(
  "the relay certificate deploy hook",
  () => {
    it("restarts the running front and registrar, and nothing else, onto a first certificate", () => {
      const host = fixtureHost();
      host.issue(1);
      expect(host.run().restarts).toEqual([FRONT, REGISTRAR]);
      expect(readFileSync(join(host.dest, "fullchain.pem"), "utf8")).toBe(
        "certificate 1\n",
      );
      expect(readFileSync(join(host.dest, "privkey.pem"), "utf8")).toBe(
        "key 1\n",
      );
    });

    // The front's nginx master reads the key as root with every capability
    // dropped, so the files are owned by the account running the hook, root on
    // the relay host.
    it("gives the files to the account that runs it", () => {
      const host = fixtureHost();
      host.issue(1);
      expect(
        host.run().calls.filter((line) => line.startsWith("chown ")),
      ).toEqual([
        `chown ${OWN_UID}:${OWN_GID} ${join(host.dest, "privkey.pem")} ${join(host.dest, "fullchain.pem")}`,
      ]);
    });

    it("leaves the two files alone in their directory, the key readable by its owner only", () => {
      const host = fixtureHost();
      host.issue(1);
      const modes = () =>
        readdirSync(host.dest)
          .sort()
          .map((name) => [name, statSync(join(host.dest, name)).mode & 0o777]);
      const expected = [
        ["fullchain.pem", 0o644],
        ["privkey.pem", 0o600],
      ];
      host.run();
      expect(modes()).toEqual(expected);
      chmodSync(join(host.dest, "privkey.pem"), 0o644);
      host.run();
      expect(modes()).toEqual(expected);
    });

    it("restarts nothing and keeps the files' times on a day the client renewed nothing", () => {
      const host = fixtureHost();
      host.issue(1);
      host.run();
      const written = host.written();
      const noop = host.run();
      expect(noop.restarts).toEqual([]);
      expect(noop.stderr).toContain("unchanged");
      expect(noop.stderr).toContain("left running");
      expect(host.written()).toEqual(written);
    });

    it("says the front is not running on a no-op day while it is stopped", () => {
      const host = fixtureHost();
      host.issue(1);
      host.run();
      host.stop(FRONT);
      const noop = host.run();
      expect(noop.restarts).toEqual([]);
      expect(noop.stderr).toContain("not running");
    });

    it("restarts both once the client renews the certificate", () => {
      const host = fixtureHost();
      host.issue(1);
      host.run();
      host.issue(2);
      expect(host.run().restarts).toEqual([FRONT, REGISTRAR]);
      expect(host.run().restarts).toEqual([]);
    });

    it("restarts both when only the key changed", () => {
      const host = fixtureHost();
      host.issue(1);
      host.run();
      writeFileSync(host.key, "key 2\n");
      expect(host.run().restarts).toEqual([FRONT, REGISTRAR]);
    });

    it("restarts both when a deployed file has another owner", () => {
      const host = fixtureHost();
      host.issue(1);
      host.run();
      host.setOwner("4242");
      expect(host.run().restarts).toEqual([FRONT, REGISTRAR]);
      host.setOwner(OWN_UID);
      expect(host.run().restarts).toEqual([]);
    });

    it("starts nothing on a first install, before either is running", () => {
      const host = fixtureHost();
      host.stop(FRONT);
      host.stop(REGISTRAR);
      host.issue(1);
      expect(host.run().restarts).toEqual([]);
    });

    it("restarts the registrar where the front's restart is refused, and the front, still up, on the next run", () => {
      const host = fixtureHost();
      host.issue(1);
      host.failNextRestart(FRONT);
      const failed = host.run({ status: 1 });
      expect(failed.restarts).toEqual([FRONT, REGISTRAR]);
      expect(failed.stderr).toContain(`${FRONT} did not restart`);
      expect(host.run().restarts).toEqual([FRONT]);
      expect(host.run().restarts).toEqual([]);
    });

    it("restarts on the next run a registrar still up after its restart was refused", () => {
      const host = fixtureHost();
      host.issue(1);
      host.failNextRestart(REGISTRAR);
      const failed = host.run();
      expect(failed.restarts).toEqual([FRONT, REGISTRAR]);
      expect(failed.stderr).toContain(`${REGISTRAR} did not restart`);
      expect(host.run().restarts).toEqual([REGISTRAR]);
      expect(host.run().restarts).toEqual([]);
    });

    it("restarts both on the next run after one stopped during the front's restart", () => {
      const host = fixtureHost();
      host.issue(1);
      host.endRunAtRestart(FRONT);
      expect(host.run({ signal: "SIGTERM" }).restarts).toEqual([FRONT]);
      const written = host.written();
      expect(host.run().restarts).toEqual([FRONT, REGISTRAR]);
      expect(host.written()).toEqual(written);
      expect(host.run().restarts).toEqual([]);
    });

    it("leaves a service stopped since a run that did not restart it", () => {
      const host = fixtureHost();
      host.issue(1);
      host.endRunAtRestart(FRONT);
      host.run({ signal: "SIGTERM" });
      host.stop(FRONT);
      expect(host.run().restarts).toEqual([REGISTRAR]);
    });
  },
);
