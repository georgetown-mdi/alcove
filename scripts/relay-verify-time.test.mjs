import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  REALM,
  fixtureHost,
  registrarEnv,
  relay,
  removeFixtureHosts,
  runningAsRoot,
} from "./lib/relayFixture.mjs";

// Holds verify.sh's time limits, with every option on and two names for each
// service, inside the time alcove-relay-verify.service gives it: a run the unit
// stopped would not say which probe failed.

afterEach(removeFixtureHosts);

const secondsIn = (file, pattern) => {
  const match = readFileSync(join(relay, file), "utf8").match(pattern);
  expect(match, `${pattern} in ${file}`).not.toBeNull();
  return Number(match[1]);
};

const sum = (values) => values.reduce((total, value) => total + value, 0);

describe.skipIf(runningAsRoot)(
  "verify.sh's time limits",
  { timeout: 60000 },
  () => {
    // Runs verify.sh with every probe reached, on stubs that answer at once.
    // `timeout` and `sleep` record the seconds they are given. The realm's
    // certificate fails to verify, which adds a second handshake, and the
    // journal never holds the refusal, which is read ten times.
    const longestRun = () => {
      const host = fixtureHost();
      host.budget({ sent: 2, paused: false });
      const stubDir = join(host.root, "time-stub");
      mkdirSync(stubDir);
      const limits = join(host.root, "limits.log");
      const sleeps = join(host.root, "sleeps.log");
      writeFileSync(limits, "");
      writeFileSync(sleeps, "");
      const realOpenssl = process.env.PATH.split(":")
        .map((dir) => join(dir, "openssl"))
        .find(existsSync);
      const stubs = {
        timeout: [`echo "$1" >> '${limits}'`, "shift", 'exec "$@"'],
        sleep: [`echo "$1" >> '${sleeps}'`],
        openssl: [
          `[ "$1" = s_client ] || exec ${realOpenssl} "$@"`,
          "cat >/dev/null",
          `case "$*" in *' -verify_hostname ${REALM} '*) exit 1 ;; esac`,
        ],
        journalctl: [],
        python3: [
          'case "${2:-}" in',
          "  */stun-binding.py) exit 0 ;;",
          "  */websocket-pair.py) cat >/dev/null; exit 0 ;;",
          "  */websocket-address-limit.py) exit 0 ;;",
          "esac",
          `exec '${join(host.root, "python3")}' "$@"`,
        ],
        // A registration or a revocation with the token changes the table, as
        // the registrar's would, so that every later call is made. It runs on
        // the real python3: the wait it stands for is inside curl's limit.
        curl: [
          'config="$(cat)"',
          "id=alcove-verify-registrar",
          'case "$config" in',
          "  *Bearer*'data = '*)",
          `    printf '%s\\n' "$config" | sed -n 's/^data = .*key[^0-9a-f]*\\([0-9a-f]\\{64\\}\\).*/\\1/p' |`,
          `      PATH='${process.env.PATH}' ALCOVE_RELAY_VERIFY_RUN=1 '${join(relay, "register-exchange.sh")}' "$id" none >/dev/null ;;`,
          `  *DELETE*Bearer*) PATH='${process.env.PATH}' '${join(relay, "revoke-exchange.sh")}' "$id" >/dev/null ;;`,
          "esac",
          "printf 200",
        ],
      };
      for (const [tool, lines] of Object.entries(stubs)) {
        writeFileSync(
          join(stubDir, tool),
          ["#!/bin/bash", ...lines, ""].join("\n"),
        );
        chmodSync(join(stubDir, tool), 0o755);
      }
      const { stdout } = host.verify({
        ALCOVE_RELAY_DAILY_BUDGET_GB: "10",
        ALCOVE_RELAY_TURN_NAMES: "turn.example.net",
        ALCOVE_RELAY_FRONT_ROUTES: "signal.example,signal.example.net=8443",
        ALCOVE_RELAY_REGISTRAR_NAME: "registrar.example registrar.example.net",
        ALCOVE_RELAY_REGISTRAR_TOKENLESS_ENROLLMENT: "on",
        ALCOVE_RELAY_WEBSOCKET_NAME: "wsrelay.example wsrelay.example.net",
        ALCOVE_RELAY_REGISTRAR_TOKEN_FILE:
          registrarEnv(host).ALCOVE_RELAY_REGISTRAR_TOKEN_FILE,
        PATH: `${stubDir}:${host.env.PATH}`,
      });
      const numbers = (path) =>
        readFileSync(path, "utf8").trimEnd().split("\n").map(Number);
      return {
        stdout,
        limits: numbers(limits),
        sleeps: numbers(sleeps),
        tableCalls: host
          .pythonArgv()
          .split("\n")
          .filter((line) => line.includes("relay_table.py")).length,
      };
    };

    it("sum, were each reached, to less than its unit allows", () => {
      const { stdout, limits, sleeps, tableCalls } = longestRun();
      expect(stdout).not.toMatch(/SKIP|not probed/);
      expect(stdout).toContain("a revocation with the token was answered 200");
      expect(stdout).toContain("but logged no refusal");

      const total =
        sum(limits) +
        sum(sleeps) +
        secondsIn("verify.sh", /ALCOVE_RELAY_VERIFY_WAIT:-(\d+)\}/) +
        tableCalls *
          secondsIn("relay_table.py", /^BUSY_TIMEOUT_SECONDS = (\d+)$/m);
      expect(total).toBeLessThanOrEqual(
        secondsIn(
          "alcove-relay-verify.service",
          /^ExecStart=.*\/usr\/bin\/timeout -k \d+ (\d+) /m,
        ),
      );
    });
  },
);
