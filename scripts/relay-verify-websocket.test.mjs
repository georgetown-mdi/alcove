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
  HEX64,
  KEY_LISTED,
  fixtureHost,
  listed,
  removeFixtureHosts,
  runningAsRoot,
} from "./lib/relayFixture.mjs";

// verify.sh's WebSocket relay probe, run on a fixture host
// (lib/relayFixture.mjs).

afterEach(removeFixtureHosts);

// websocket-pair.py itself is driven against the relay in
// scripts/relay-websocket.test.mjs; no front answers on 443 here.
describe.skipIf(runningAsRoot)(
  "verify.sh WebSocket relay probe",
  { timeout: 60000 },
  () => {
    it("says it skipped the WebSocket relay on a host that names none", () => {
      const result = fixtureHost().verify();
      expect(result.stdout).toContain(
        "SKIP     the WebSocket relay is not configured on this host (no ALCOVE_RELAY_WEBSOCKET_NAME)",
      );
      expect(result.stdout).not.toContain("websocket-pair.py");
    });

    it("asks through the front on 443 under the relay's name, key on stdin, and revokes the run's key", () => {
      const host = fixtureHost();
      const result = host.verify({
        ALCOVE_RELAY_WEBSOCKET_NAME: "wsrelay.example.",
      });
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(
        "UNCLEAR  could not ask the WebSocket relay through the front",
      );
      expect(result.stdout).toContain("could not connect to 127.0.0.1:443");
      expect(result.stdout).not.toContain("SKIP     the WebSocket relay");
      const probeRuns = host
        .pythonArgv()
        .split("\n")
        .filter((line) => line.includes("websocket-pair.py"));
      expect(probeRuns).toHaveLength(1);
      expect(probeRuns[0]).toMatch(
        /websocket-pair\.py 127\.0\.0\.1 443 wsrelay\.example alcove-verify-websocket$/,
      );
      for (const stream of [result.stdout, result.stderr, probeRuns[0]]) {
        expect(stream).not.toMatch(HEX64);
      }
      expect(result.stdout).toContain(
        "UNCLEAR  the front's bound on WebSocket relay sockets for each client address was not probed, since the relay did not pair two sockets",
      );
      expect(host.pythonArgv()).not.toContain("websocket-address-limit.py");
      expect(result.stderr).not.toContain("WARNING");
      expect(host.mapping()).toEqual([]);
      expect(host.rows()).toEqual([listed(KEY_LISTED)]);
    });

    // websocket-address-limit.py is driven in scripts/relay-websocket.test.mjs;
    // here a python3 answers for both WebSocket probes, websocket-pair.py
    // passing, and runs every other script on the real python3. A journalctl
    // stands in for the front's journal, printing `journal` and exiting
    // `journalStatus`.
    const PROBE_PASSED =
      "the front upgraded 8 sockets from 10.0.0.5 and one from 127.0.0.1 at wss://wsrelay.example/relay, and closed a ninth from 10.0.0.5 unanswered";
    // The shape nginx's stream module writes: the message, then the client
    // and the listening address.
    const refusalLine = (address) =>
      `2026/10/25 03:00:00 [warn] 22#22: *41 limiting connections by zone "alcove_websocket_relay", client: ${address}, server: 127.0.0.1:5351`;
    const verifyWithLimitProbe = (
      line,
      status,
      { journal = refusalLine("10.0.0.5"), journalStatus = 0 } = {},
    ) => {
      const host = fixtureHost();
      const stubDir = join(host.root, "probe-stub");
      mkdirSync(stubDir);
      const argv = join(host.root, "limit-argv.log");
      writeFileSync(argv, "");
      const journalArgv = join(host.root, "journalctl-argv.log");
      writeFileSync(journalArgv, "");
      const journalText = join(host.root, "journal.txt");
      writeFileSync(journalText, `${journal}\n`);
      writeFileSync(
        join(stubDir, "journalctl"),
        [
          "#!/bin/bash",
          `printf '%s\\n' "$*" >> '${journalArgv}'`,
          `cat '${journalText}'`,
          `exit ${journalStatus}`,
          "",
        ].join("\n"),
      );
      chmodSync(join(stubDir, "journalctl"), 0o755);
      const realPython = process.env.PATH.split(":")
        .map((dir) => join(dir, "python3"))
        .find(existsSync);
      writeFileSync(
        join(stubDir, "python3"),
        [
          "#!/bin/bash",
          'case "${2:-}" in',
          "  */websocket-pair.py) cat >/dev/null; echo paired; exit 0 ;;",
          "  */websocket-address-limit.py)",
          `    printf '%s\\n' "$*" >> '${argv}'`,
          `    printf '%s\\n' '${line}'`,
          `    exit ${status} ;;`,
          "esac",
          `exec ${realPython} "$@"`,
          "",
        ].join("\n"),
      );
      chmodSync(join(stubDir, "python3"), 0o755);
      const result = host.verify({
        PATH: `${stubDir}:${host.env.PATH}`,
        ALCOVE_RELAY_VERIFY_CONNECT: "localhost",
        ALCOVE_RELAY_WEBSOCKET_NAME: "wsrelay.example.",
      });
      return {
        result,
        runs: readFileSync(argv, "utf8").split("\n").filter(Boolean),
        journalRuns: readFileSync(journalArgv, "utf8")
          .split("\n")
          .filter(Boolean),
      };
    };

    it("asks the front's bound for each client address from the connect target and from 127.0.0.1 once two sockets pair", () => {
      const { result, runs, journalRuns } = verifyWithLimitProbe(
        PROBE_PASSED,
        0,
      );
      expect(result.stdout).toContain(
        "PASS     two sockets paired at the WebSocket relay through the front",
      );
      expect(runs).toEqual([
        expect.stringMatching(
          /^-B \S+\/websocket-address-limit\.py localhost 443 wsrelay\.example 127\.0\.0\.1$/,
        ),
      ]);
      expect(result.stdout).toContain(
        "PASS     the front admitted 8 WebSocket relay sockets from one client address and one from another, and closed a ninth from the first",
      );
      expect(result.stdout).toContain(
        "PASS     the front logged its refusal of the ninth WebSocket relay socket, naming 10.0.0.5",
      );
      expect(journalRuns).toEqual([
        expect.stringMatching(
          /^-q -u alcove-relay-front\.service --since \d{4}-\d\d-\d\d \d\d:\d\d:\d\d --no-pager -o cat$/,
        ),
      ]);
    });

    it("passes on a refusal line from another address, naming it and the probe's own", () => {
      const { result, journalRuns } = verifyWithLimitProbe(PROBE_PASSED, 0, {
        journal: refusalLine("198.51.100.9"),
      });
      expect(result.stdout).toContain(
        "PASS     the front logged its refusal of the ninth WebSocket relay socket, naming 198.51.100.9",
      );
      expect(result.stdout).toContain(
        "the probe's own address was 10.0.0.5; the front counts the address its PROXY header names",
      );
      expect(journalRuns).toHaveLength(1);
    });

    // One run, since each reads the journal ten times.
    it("fails when the front's journal holds a reset line, or a refusal line for another zone or with no client, but no refusal for the WebSocket zone", () => {
      const journal = [
        "recv() failed (104: Connection reset by peer), client: 10.0.0.5, server: 0.0.0.0:443",
        refusalLine("10.0.0.5").replace("alcove_websocket_relay", "other"),
        refusalLine(""),
      ].join("\n");
      const { result, journalRuns } = verifyWithLimitProbe(PROBE_PASSED, 0, {
        journal,
      });
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(
        "FAIL     the front closed the ninth WebSocket relay socket from 10.0.0.5 but logged no refusal",
      );
      expect(journalRuns).toHaveLength(10);
    });

    it("is unclear when the front's journal cannot be read", () => {
      const { result } = verifyWithLimitProbe(PROBE_PASSED, 0, {
        journal: "Failed to open journal",
        journalStatus: 1,
      });
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(
        "UNCLEAR  could not read the front's journal for its refusal of the ninth WebSocket relay socket",
      );
    });

    it("passes on the journal's refusal line when the probe's line names no address of its own", () => {
      const { result, journalRuns } = verifyWithLimitProbe("upgraded", 0);
      expect(result.stdout).toContain(
        "PASS     the front logged its refusal of the ninth WebSocket relay socket, naming 10.0.0.5",
      );
      expect(result.stdout).not.toContain("the probe's own address");
      expect(journalRuns).toHaveLength(1);
    });

    it.each([
      [
        6,
        "FAIL     the front closed a WebSocket relay socket it should have admitted",
      ],
      [
        7,
        "FAIL     the front did not close a ninth WebSocket relay socket from one client address",
      ],
      [
        4,
        "FAIL     the front's WebSocket relay server did not upgrade the per-address probe's sockets",
      ],
      [
        8,
        "UNCLEAR  could not ask the front's bound on WebSocket relay sockets for each client address",
      ],
      [
        2,
        "UNCLEAR  could not ask the front's bound on WebSocket relay sockets for each client address",
      ],
    ])("reports the per-address probe's exit %i", (status, line) => {
      const { result } = verifyWithLimitProbe("detail", status);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(line);
    });
  },
);
