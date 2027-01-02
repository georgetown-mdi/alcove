import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import tls from "node:tls";
import { afterEach, describe, expect, it } from "vitest";

import {
  BASH,
  HEX64,
  KEY_A,
  KEY_LISTED,
  REALM,
  REGISTRAR_TOKEN,
  certDir,
  fixtureHost,
  listed,
  registrarEnv,
  relay,
  removeFixtureHosts,
  runningAsRoot,
  startOpenRegistrar,
  startRegistrar,
  useRegistrarFixtures,
} from "./lib/relayFixture.mjs";

// verify.sh run on a fixture host (lib/relayFixture.mjs): the registrar probe,
// the wait for the relay, the probes through the front on 443, on UDP 3478 and
// with the TURNS client, and the cleanup. relay-verify-websocket.test.mjs drives the WebSocket
// relay probe.

afterEach(removeFixtureHosts);
useRegistrarFixtures();

// Runs on first call; the tests that read the same verify.sh run share it.
const once = (run) => {
  let result;
  return () => (result ??= run());
};

const plainRun = once(() => {
  const host = fixtureHost();
  const result = host.verify();
  return {
    result,
    rows: host.rows(),
    mapping: host.mapping(),
    runtimeRuns: host.runtimeRuns(),
  };
});

describe.skipIf(runningAsRoot)(
  "verify.sh registrar probe",
  { timeout: 60000 },
  () => {
    it("says it skipped the registrar on a host with no token", () => {
      const { result } = plainRun();
      expect(result.stdout).toContain(
        "SKIP     the registrar is not configured on this host",
      );
    });

    it("passes against a registrar that refuses without the token and writes with it", async () => {
      const host = fixtureHost();
      const { port } = await startRegistrar(host);
      const result = spawnSync(BASH, [join(relay, "verify.sh")], {
        encoding: "utf8",
        env: {
          ...registrarEnv(host),
          https_proxy: "http://127.0.0.1:1",
          HTTPS_PROXY: "http://127.0.0.1:1",
          no_proxy: "",
          NO_PROXY: "",
          ALCOVE_RELAY_REGISTRAR_PORT: String(port),
          ALCOVE_RELAY_VERIFY_CONNECT: "127.0.0.1",
          ALCOVE_RELAY_VERIFY_WAIT: "0",
          CURL_CA_BUNDLE: join(certDir, "fullchain.pem"),
        },
      });
      const registrarLines = result.stdout.slice(
        result.stdout.lastIndexOf(
          "\n",
          result.stdout.indexOf("a registration with the token"),
        ) + 1,
      );
      const expected = [
        "PASS     a registration with the token was answered 200",
        "PASS     the registration is in the mapping and the secrets table",
        "PASS     a registration with no token was answered 401",
        "PASS     a registration with a wrong token was answered 401",
        "PASS     a revocation with no token was answered 401",
        "PASS     the refused calls left the mapping and the secrets table unchanged",
        "PASS     a revocation with the token was answered 200",
        "PASS     the revocation removed the key from the mapping and the secrets table",
      ];
      expect(
        registrarLines
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => /^(PASS|FAIL|UNCLEAR)/.test(line)),
      ).toEqual(expected);
      expect(registrarLines).not.toMatch(/FAIL|UNCLEAR/);
      for (const stream of [result.stdout, result.stderr]) {
        expect(stream).not.toMatch(HEX64);
        expect(stream).not.toContain(REGISTRAR_TOKEN);
      }
      expect(host.mapping()).toEqual([]);
      expect(host.rows()).toEqual([listed(KEY_LISTED)]);
    });

    it("asks a registrar enrolling without a token to enroll the registered id under another key and under its own", async () => {
      const host = fixtureHost();
      const { port } = await startOpenRegistrar(host);
      const result = spawnSync(BASH, [join(relay, "verify.sh")], {
        encoding: "utf8",
        env: {
          ...registrarEnv(host),
          ALCOVE_RELAY_REGISTRAR_PORT: String(port),
          ALCOVE_RELAY_REGISTRAR_TOKENLESS_ENROLLMENT: "on",
          ALCOVE_RELAY_VERIFY_CONNECT: "127.0.0.1",
          ALCOVE_RELAY_VERIFY_WAIT: "0",
          CURL_CA_BUNDLE: join(certDir, "fullchain.pem"),
        },
      });
      const registrarLines = result.stdout.slice(
        result.stdout.lastIndexOf(
          "\n",
          result.stdout.indexOf("a registration with the token"),
        ) + 1,
      );
      expect(
        registrarLines
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => /^(PASS|FAIL|UNCLEAR)/.test(line)),
      ).toEqual([
        "PASS     a registration with the token was answered 200",
        "PASS     the registration is in the mapping and the secrets table",
        "PASS     a registration with no token was answered 401",
        "PASS     a registration with a wrong token was answered 401",
        "PASS     a revocation with no token was answered 401",
        "PASS     an enrollment without a token naming another key was answered 409",
        "PASS     an enrollment without a token naming the registered key was answered 200",
        "PASS     the refused calls left the mapping and the secrets table unchanged",
        "PASS     a revocation with the token was answered 200",
        "PASS     the revocation removed the key from the mapping and the secrets table",
      ]);
      expect(registrarLines).not.toMatch(/FAIL|UNCLEAR/);
      for (const stream of [result.stdout, result.stderr]) {
        expect(stream).not.toMatch(HEX64);
      }
      expect(host.mapping()).toEqual([]);
      expect(host.rows()).toEqual([listed(KEY_LISTED)]);
    });

    it("reports a registrar that does not answer as unclear", () => {
      const host = fixtureHost();
      const result = spawnSync(BASH, [join(relay, "verify.sh")], {
        encoding: "utf8",
        env: {
          ...registrarEnv(host),
          ALCOVE_RELAY_REGISTRAR_PORT: "1",
          ALCOVE_RELAY_VERIFY_CONNECT: "127.0.0.1",
          ALCOVE_RELAY_VERIFY_WAIT: "0",
        },
      });
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(
        "UNCLEAR  a registration with the token got no answer",
      );
      expect(result.stdout).not.toContain("SKIP     the registrar");
    });

    // No front runs here, so nothing answers on 443: the probe's target is
    // what the line names.
    it("asks the registrar through the front on 443 where it has a name of its own", () => {
      const host = fixtureHost();
      const result = spawnSync(BASH, [join(relay, "verify.sh")], {
        encoding: "utf8",
        env: {
          ...registrarEnv(host),
          ALCOVE_RELAY_REGISTRAR_NAME: "registrar.example.org",
          ALCOVE_RELAY_REGISTRAR_PORT: "1",
          ALCOVE_RELAY_VERIFY_CONNECT: "127.0.0.1",
          ALCOVE_RELAY_VERIFY_WAIT: "0",
        },
      });
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(
        "UNCLEAR  a registration with the token got no answer from 127.0.0.1:443",
      );
    });
  },
);

describe.skipIf(runningAsRoot)("verify.sh cleanup", { timeout: 60000 }, () => {
  it("removes every key the run registered from the table", () => {
    const { result, rows, mapping } = plainRun();
    expect(result.status).toBe(1);
    expect(result.stderr).not.toContain("WARNING");
    expect(rows).toEqual([listed(KEY_LISTED)]);
    expect(mapping).toEqual([]);
  });

  it("replaces a key an earlier run left under its id, then removes it", () => {
    const host = fixtureHost();
    host.register("alcove-verify-a", KEY_A, "none", {
      ALCOVE_RELAY_VERIFY_RUN: "1",
    });
    const result = host.verify();
    expect(result.stderr).not.toContain("WARNING");
    expect(host.rows()).toEqual([listed(KEY_LISTED)]);
    expect(host.mapping()).toEqual([]);
  });

  it("warns naming the exchange id, not the key, when the table cannot be written", () => {
    const host = fixtureHost();
    host.register("alcove-verify-a", KEY_A, "none", {
      ALCOVE_RELAY_VERIFY_RUN: "1",
    });
    host.makeTableReadOnly();
    const result = host.verify();
    expect(result.stdout).toContain(
      "could not register alcove-verify-a for this run",
    );
    expect(result.stderr).toContain(
      "WARNING: could not revoke alcove-verify-a",
    );
    for (const stream of [result.stdout, result.stderr]) {
      expect(stream).not.toMatch(HEX64);
    }
  });
});

describe.skipIf(runningAsRoot)(
  "verify.sh waiting for the relay",
  { timeout: 60000 },
  () => {
    // An openssl whose s_client fails its first `failures` runs and then
    // completes, logging each run's arguments; every other subcommand is the
    // real openssl. Its s_client reads its input to the end, as the real one
    // does: verify.sh pipes `echo` into it under pipefail, so a stub that
    // exited unread could fail the pipeline on the writer's SIGPIPE.
    const verifyWithHandshakes = (failures, wait, { realSleep } = {}) => {
      const host = fixtureHost();
      const stubDir = join(host.root, "openssl-stub");
      mkdirSync(stubDir);
      const log = join(host.root, "s_client.log");
      writeFileSync(log, "");
      const realOpenssl = process.env.PATH.split(":")
        .map((dir) => join(dir, "openssl"))
        .find(existsSync);
      writeFileSync(
        join(stubDir, "openssl"),
        [
          "#!/bin/bash",
          'if [ "$1" = s_client ]; then',
          "  cat >/dev/null",
          `  printf '%s\\n' "$*" >> '${log}'`,
          `  [ "$(grep -c . '${log}')" -gt ${failures} ] && exit 0`,
          "  exit 1",
          "fi",
          `exec ${realOpenssl} "$@"`,
          "",
        ].join("\n"),
      );
      chmodSync(join(stubDir, "openssl"), 0o755);
      // Without the pause the retries would spin until the budget is spent.
      if (realSleep) symlinkSync("/bin/sleep", join(stubDir, "sleep"));
      const result = host.verify({
        PATH: `${stubDir}:${host.env.PATH}`,
        ALCOVE_RELAY_VERIFY_WAIT: String(wait),
      });
      return {
        result,
        runs: readFileSync(log, "utf8").split("\n").filter(Boolean),
      };
    };
    const waitRun = `s_client -connect 127.0.0.1:443 -servername ${REALM}`;
    const verifyingRun = `${waitRun} -verify_hostname ${REALM} -verify_return_error`;

    it("retries a TLS handshake for the realm through 443 until it completes, then probes", () => {
      const { result, runs } = verifyWithHandshakes(2, 20);
      expect(runs.slice(0, 3)).toEqual([waitRun, waitRun, waitRun]);
      expect(runs[3]).toBe(verifyingRun);
      expect(result.stdout).not.toContain("no TLS handshake through");
    });

    it("fails once the budget is spent and still runs the probes", () => {
      const { result, runs } = verifyWithHandshakes(1000, 2, {
        realSleep: true,
      });
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(
        "FAIL     no TLS handshake through 127.0.0.1:443 after 2s",
      );
      const waits = runs.indexOf(verifyingRun);
      expect(waits).toBeGreaterThanOrEqual(2);
      expect(runs.slice(0, waits).every((run) => run === waitRun)).toBe(true);
      expect(result.stdout).toContain(`FAIL     TLS handshake on ${REALM}:443`);
    });
  },
);

describe.skipIf(runningAsRoot)(
  "verify.sh client address",
  { timeout: 60000 },
  () => {
    // A python3 that answers for stun-binding.py as the test chooses, and
    // runs every other script on the real python3.
    // With `unanswered`, the first that many runs exit 3, as a Binding the
    // front closed while coturn was starting does.
    const verifyWithProbe = (
      line,
      status,
      { unanswered = 0, wait = 0 } = {},
    ) => {
      const host = fixtureHost();
      const stubDir = join(host.root, "probe-stub");
      mkdirSync(stubDir);
      const argv = join(host.root, "probe-argv.log");
      writeFileSync(argv, "");
      const realPython = process.env.PATH.split(":")
        .map((dir) => join(dir, "python3"))
        .find(existsSync);
      writeFileSync(
        join(stubDir, "python3"),
        [
          "#!/bin/bash",
          'case "${2:-} ${3:-}" in',
          "  */stun-binding.py\\ --udp) exit 3 ;;",
          "  */stun-binding.py\\ *)",
          `    printf '%s\\n' "$*" >> '${argv}'`,
          `    [ "$(grep -c . '${argv}')" -gt ${unanswered} ] || exit 3`,
          `    printf '%s\\n' '${line}'`,
          `    exit ${status} ;;`,
          "esac",
          `exec ${realPython} "$@"`,
          "",
        ].join("\n"),
      );
      chmodSync(join(stubDir, "python3"), 0o755);
      // A front whose TLS handshake completes, so the wait reaches the Binding;
      // it reads its input as the stub in the waiting tests above does.
      const realOpenssl = process.env.PATH.split(":")
        .map((dir) => join(dir, "openssl"))
        .find(existsSync);
      writeFileSync(
        join(stubDir, "openssl"),
        [
          "#!/bin/bash",
          'if [ "$1" = s_client ]; then cat >/dev/null; exit 0; fi',
          `exec ${realOpenssl} "$@"`,
          "",
        ].join("\n"),
      );
      chmodSync(join(stubDir, "openssl"), 0o755);
      const result = host.verify({
        PATH: `${stubDir}:${host.env.PATH}`,
        ALCOVE_RELAY_VERIFY_WAIT: String(wait),
      });
      return {
        result,
        runs: readFileSync(argv, "utf8").split("\n").filter(Boolean),
      };
    };

    it("retries a Binding the front closed unanswered until coturn answers it", () => {
      const { result, runs } = verifyWithProbe(
        "XOR-MAPPED-ADDRESS 10.0.0.5:40000",
        0,
        { unanswered: 2, wait: 20 },
      );
      expect(runs).toHaveLength(3);
      expect(result.stdout).toContain(
        "PASS     coturn answered a Binding through the front with this client's address",
      );
    });

    const ownAddressRun = once(() =>
      verifyWithProbe("XOR-MAPPED-ADDRESS 10.0.0.5:40000", 0),
    );

    it("asks through the front on 443 under the realm's name", () => {
      const { runs } = ownAddressRun();
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatch(
        new RegExp(`^-B \\S+/stun-binding\\.py 127\\.0\\.0\\.1 443 ${REALM}$`),
      );
    });

    it("passes on this client's own address", () => {
      const { result } = ownAddressRun();
      expect(result.stdout).toContain(
        "PASS     coturn answered a Binding through the front with this client's address",
      );
    });

    it("fails on a loopback address", () => {
      const { result } = verifyWithProbe(
        "XOR-MAPPED-ADDRESS 127.0.0.1:45732 (loopback)",
        5,
      );
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(
        "FAIL     coturn answered a Binding through the front with a loopback address",
      );
      expect(result.stdout).toContain("XOR-MAPPED-ADDRESS 127.0.0.1:45732");
    });

    it("is unclear when the Binding got no answer", () => {
      const { result } = verifyWithProbe("no answer within 15 s", 3);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(
        "UNCLEAR  could not ask coturn for this client's address through the front",
      );
    });
  },
);

describe.skipIf(runningAsRoot)(
  "verify.sh TURNS client runs",
  { timeout: 60000 },
  () => {
    const clientRuns = (runtimeRuns) =>
      runtimeRuns.filter((run) => run.includes("turnutils_uclient"));

    it("keep podman's event log off, so no credential reaches the journal", () => {
      const host = fixtureHost();
      host.useRuntime("podman");
      host.verify();
      const runs = clientRuns(host.runtimeRuns());
      expect(runs.length).toBeGreaterThan(0);
      for (const run of runs) {
        expect(run).toMatch(/^podman --events-backend=none run --rm /);
      }
    });

    it("pass docker no podman-only flag", () => {
      const runs = clientRuns(plainRun().runtimeRuns);
      expect(runs.length).toBeGreaterThan(0);
      for (const run of runs) {
        expect(run).toMatch(/^docker run --rm /);
      }
    });
  },
);

describe.skipIf(runningAsRoot)(
  "verify.sh internal peers",
  { timeout: 60000 },
  () => {
    const INTERNAL = ["169.254.169.254", "10.0.0.1"];
    // A docker whose TURNS client prints `output` for a run toward an internal
    // peer; every other run is the fixture host's recording stub.
    const verifyWithClient = (output) => {
      const host = fixtureHost();
      const stubDir = join(host.root, "client-stub");
      mkdirSync(stubDir);
      const printed = join(stubDir, "output");
      writeFileSync(printed, `${output.join("\n")}\n`);
      writeFileSync(
        join(stubDir, "docker"),
        [
          "#!/bin/bash",
          'case "$*" in',
          ...INTERNAL.map(
            (peer) =>
              `  *turnutils_uclient*" -e ${peer} "*) exec cat '${printed}' ;;`,
          ),
          "esac",
          `exec '${join(host.root, "docker")}' "$@"`,
          "",
        ].join("\n"),
      );
      chmodSync(join(stubDir, "docker"), 0o755);
      return host.verify({ PATH: `${stubDir}:${host.env.PATH}` });
    };

    it("reports a run that sent as not refused, with 403 in a port and a channel number", () => {
      const { status, stdout } = verifyWithClient([
        "0: : IPv4. Connected from: 172.17.0.2:40395",
        "0: : allocate response received: success",
        "0: : channel bind: success: 0x4030",
        "3: : Total transmit time is 3",
      ]);
      expect(status).toBe(1);
      for (const peer of INTERNAL) {
        expect(stdout).toContain(
          `FAIL     an allocation toward ${peer} was NOT refused`,
        );
      }
    });

    it("passes a run coturn refused", () => {
      const { stdout } = verifyWithClient([
        "0: : IPv4. Connected from: 172.17.0.2:51000",
        "0: : allocate response received: success",
        "0: : channel bind: error 403 ()",
      ]);
      for (const peer of INTERNAL) {
        expect(stdout).toContain(
          `PASS     an allocation toward ${peer} was refused`,
        );
      }
    });
  },
);

describe.skipIf(runningAsRoot)(
  "verify.sh TLS floor",
  { timeout: 60000 },
  () => {
    // A docker whose openssl runs print `transcript`, the lines the image's
    // openssl s_client printed against the front on 2026-11-10; every other
    // run is the fixture host's recording stub.
    const REFUSED =
      "error:0A00042E:SSL routines:ssl3_read_bytes:tlsv1 alert protocol version:../ssl/record/rec_layer_s3.c:918:SSL alert number 70\nNew, (NONE), Cipher is (NONE)";
    const COMPLETED =
      "New, TLSv1.0, Cipher is ECDHE-ECDSA-AES256-SHA\nSSL-Session:\n    Protocol  : TLSv1.1";
    const NOT_SENT =
      "error:0A0000BF:SSL routines:tls_setup_handshake:no protocols available:../ssl/statem/statem_lib.c:155:\nNew, (NONE), Cipher is (NONE)";
    const verifyWithFront = (transcript) => {
      const host = fixtureHost();
      const stubDir = join(host.root, "floor-stub");
      mkdirSync(stubDir);
      const log = join(host.root, "floor-argv.log");
      writeFileSync(log, "");
      const body = join(stubDir, "transcript");
      writeFileSync(body, `${transcript}\n`);
      writeFileSync(
        join(stubDir, "docker"),
        [
          "#!/bin/bash",
          'case " $* " in',
          "  *' --entrypoint openssl '*)",
          `    printf '%s\\n' "$*" >> '${log}'`,
          `    cat '${body}'`,
          "    exit 1 ;;",
          "esac",
          `exec '${join(host.root, "docker")}' "$@"`,
          "",
        ].join("\n"),
      );
      chmodSync(join(stubDir, "docker"), 0o755);
      const result = host.verify({ PATH: `${stubDir}:${host.env.PATH}` });
      return {
        result,
        runs: readFileSync(log, "utf8").split("\n").filter(Boolean),
      };
    };

    const refusedRun = once(() => verifyWithFront(REFUSED));

    it("asks for TLS 1.0 and 1.1 through 443 under the realm's name, with a client that offers them", () => {
      const { runs } = refusedRun();
      expect(runs).toEqual(
        ["-tls1", "-tls1_1"].map(
          (flag) =>
            `run --rm --network host --entrypoint openssl localhost/alcove-relay:installed s_client -connect 127.0.0.1:443 -servername ${REALM} ${flag} -cipher DEFAULT:@SECLEVEL=0`,
        ),
      );
    });

    it("passes on the front's protocol_version alert", () => {
      const { result } = refusedRun();
      expect(result.stdout).toContain(
        `PASS     the front refused a TLS 1.0 handshake on ${REALM}:443`,
      );
      expect(result.stdout).toContain(
        `PASS     the front refused a TLS 1.1 handshake on ${REALM}:443`,
      );
    });

    it("fails on a completed handshake, naming the protocol", () => {
      const { result } = verifyWithFront(COMPLETED);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(
        `FAIL     the front completed a TLS 1.1 handshake on ${REALM}:443`,
      );
      expect(result.stdout).toContain("Protocol  : TLSv1.1");
    });

    it("is unclear when the client sent no handshake", () => {
      const { result } = verifyWithFront(NOT_SENT);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(
        `UNCLEAR  could not ask the front for a TLS 1.0 handshake on ${REALM}:443`,
      );
      expect(result.stdout).not.toContain("PASS     the front refused");
    });
  },
);

describe.skipIf(runningAsRoot)(
  "verify.sh and the daily traffic budget",
  { timeout: 60000 },
  () => {
    const SET = {
      ALCOVE_RELAY_DAILY_BUDGET_GB: "10",
      ALCOVE_RELAY_WEBSOCKET_NAME: "wsrelay.example",
    };

    // A relay whose front, certificate and Binding all answer as they should,
    // so that only the probes a pause skips are left to fail.
    const answering = (host, { loopback = false } = {}) => {
      const stubDir = join(host.root, "answering-stub");
      mkdirSync(stubDir);
      const real = (tool) =>
        process.env.PATH.split(":")
          .map((dir) => join(dir, tool))
          .find(existsSync);
      const stubs = {
        openssl: [
          'case "$1" in',
          "  s_client) cat >/dev/null; printf 'subject=CN=relay\\nissuer=CN=authority\\n'; exit 0 ;;",
          "  x509) cat >/dev/null; exit 0 ;;",
          "esac",
          `exec ${real("openssl")} "$@"`,
        ],
        docker: [
          'case " $* " in',
          "  *' --entrypoint openssl '*) echo 'tlsv1 alert protocol version'; exit 1 ;;",
          "esac",
          `exec '${join(host.root, "docker")}' "$@"`,
        ],
        python3: [
          'case "${2:-}" in',
          "  */stun-binding.py)",
          `    printf '%s\\n' "$*" >> '${join(host.root, "python-argv.log")}'`,
          `    echo 'XOR-MAPPED-ADDRESS'; exit ${loopback ? 5 : 0} ;;`,
          "esac",
          `exec '${join(host.root, "python3")}' "$@"`,
        ],
      };
      for (const [tool, lines] of Object.entries(stubs)) {
        writeFileSync(
          join(stubDir, tool),
          ["#!/bin/bash", ...lines, ""].join("\n"),
        );
        chmodSync(join(stubDir, tool), 0o755);
      }
      return { ...SET, PATH: `${stubDir}:${host.env.PATH}` };
    };

    it("says a host has no budget where relay.env sets none", () => {
      const { result } = plainRun();
      expect(result.stdout).toContain(
        "SKIP     the relays have no daily traffic budget (no ALCOVE_RELAY_DAILY_BUDGET_GB)",
      );
      expect(result.stdout).not.toContain("not probed: the relays are paused");
    });

    it("passes while the relays may run, and still probes them", () => {
      const host = fixtureHost();
      host.budget({ sent: 2, paused: false });
      const { stdout } = host.verify(SET);
      expect(stdout).toContain(
        "PASS     the daily traffic budget is in force\n           2.00 GB sent in 24 hours, of a budget of 10.00 GB\n",
      );
      expect(stdout).toContain("no allocation success");
      expect(stdout).toContain("a credential under registered key A");
      expect(stdout).not.toContain("PAUSED");
    });

    it.each([
      ["the count is not kept", null, "the traffic count cannot be read"],
      [
        "the relays did not take the last change",
        { sent: 10, paused: true, applied: false },
        "systemctl has not restarted the relays",
      ],
    ])("fails where %s", (_, state, detail) => {
      const host = fixtureHost();
      if (state !== null) host.budget(state);
      const result = host.verify(SET);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(
        "FAIL     the daily traffic budget is not in force",
      );
      expect(result.stdout).toContain(detail);
    });

    it("succeeds in a pause where the rest answers, asking nothing of the relays", () => {
      const host = fixtureHost();
      host.budget({ sent: 10, paused: true });
      const result = host.verify(answering(host));
      expect(result.status, result.stdout).toBe(0);
      expect(result.stdout).toContain(
        "PAUSED   the relays are paused at the daily traffic budget, so exchanges that need them fail\n           10.00 GB sent",
      );
      expect(
        result.stdout
          .split("\n")
          .filter((line) => line.endsWith("the relays are paused")),
      ).toHaveLength(4);
      expect(result.stdout).toContain(
        "PASS     coturn answered a Binding through the front",
      );
      expect(result.stdout).toContain(
        "PASS     coturn answered a STUN Binding on UDP 3478",
      );
      expect(host.pythonArgv()).not.toContain("--allocate");
      expect(result.stdout).toMatch(/\n\d+ pass, 0 fail, 0 unclear\n$/);
      expect(host.runtimeRuns().join("\n")).not.toContain("turnutils_uclient");
      expect(host.pythonArgv()).not.toContain("websocket-pair.py");
      expect(result.stderr).toBe("");
      expect(host.rows()).toEqual([listed(KEY_LISTED)]);
    });

    it("fails in a pause where a probe it still runs fails", () => {
      const host = fixtureHost();
      host.budget({ sent: 10, paused: true });
      const result = host.verify(answering(host, { loopback: true }));
      expect(result.status).toBe(1);
      expect(result.stdout).toMatch(/ pass, 1 fail, 0 unclear\n$/);
    });
  },
);

describe.skipIf(runningAsRoot)("verify.sh UDP 3478", { timeout: 60000 }, () => {
  // A python3 that answers for stun-binding.py's two UDP runs with the exit
  // statuses given, and runs every other script on the fixture's python3.
  const verifyWithUdp = ({ binding = 0, allocate = 0 } = {}) => {
    const host = fixtureHost();
    const stubDir = join(host.root, "udp-stub");
    mkdirSync(stubDir);
    const argv = join(host.root, "udp-argv.log");
    writeFileSync(argv, "");
    writeFileSync(
      join(stubDir, "python3"),
      [
        "#!/bin/bash",
        'if [[ "${2:-}" == */stun-binding.py && "${3:-}" == --udp ]]; then',
        `  printf '%s\\n' "$*" >> '${argv}'`,
        "  echo 'what the probe printed'",
        `  [ "\${6:-}" != --allocate ] || exit ${allocate}`,
        `  exit ${binding}`,
        "fi",
        `exec '${join(host.root, "python3")}' "$@"`,
        "",
      ].join("\n"),
    );
    chmodSync(join(stubDir, "python3"), 0o755);
    const result = host.verify({ PATH: `${stubDir}:${host.env.PATH}` });
    return {
      result,
      runs: readFileSync(argv, "utf8").split("\n").filter(Boolean),
    };
  };

  const answeredRun = once(() => verifyWithUdp());

  it("sends a Binding and an Allocate to port 3478 of the connect target", () => {
    const { runs } = answeredRun();
    expect(runs).toEqual([
      expect.stringMatching(
        /^-B \S+\/stun-binding\.py --udp 127\.0\.0\.1 3478$/,
      ),
      expect.stringMatching(
        /^-B \S+\/stun-binding\.py --udp 127\.0\.0\.1 3478 --allocate$/,
      ),
    ]);
  });

  it("passes on an answered Binding and a refused Allocate", () => {
    const { result } = answeredRun();
    expect(result.stdout).toContain(
      "PASS     coturn answered a STUN Binding on UDP 3478",
    );
    expect(result.stdout).toContain(
      "PASS     an Allocate with no credential on UDP 3478 was refused, in an answer with no SOFTWARE attribute",
    );
  });

  it.each([
    [5, "PASS     coturn answered a STUN Binding on UDP 3478"],
    [3, "FAIL     coturn gave no usable answer to a STUN Binding on UDP 3478"],
    [4, "FAIL     coturn gave no usable answer to a STUN Binding on UDP 3478"],
    [2, "UNCLEAR  could not ask coturn for a STUN Binding answer on UDP 3478"],
  ])("reports a Binding probe exiting %i", (binding, line) => {
    const { result } = verifyWithUdp({ binding });
    expect(result.stdout).toContain(line);
  });

  it.each([
    [6, "FAIL     the answer to an Allocate on UDP 3478 has a SOFTWARE"],
    [7, "FAIL     an Allocate with no credential on UDP 3478 was NOT refused"],
    [3, "UNCLEAR  could not tell whether an Allocate with no credential"],
    [4, "UNCLEAR  could not tell whether an Allocate with no credential"],
  ])("reports an Allocate probe exiting %i", (allocate, line) => {
    const { result } = verifyWithUdp({ allocate });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(line);
  });
});

describe.skipIf(runningAsRoot)(
  "verify.sh realm handshake",
  { timeout: 60000 },
  () => {
    // A CA and a certificate it signs for `name`.
    const signedCertificate = (dir, name) => {
      const openssl = (...args) => {
        const made = spawnSync("openssl", args, {
          cwd: dir,
          encoding: "utf8",
        });
        expect(made.status, made.stderr).toBe(0);
      };
      const key = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256"];
      openssl(
        "req",
        "-x509",
        ...key,
        "-nodes",
        "-days",
        "30",
        "-subj",
        "/CN=test authority",
        "-keyout",
        "ca.key",
        "-out",
        "ca.pem",
      );
      openssl(
        "req",
        ...key,
        "-nodes",
        "-subj",
        `/CN=${name}`,
        "-keyout",
        "leaf.key",
        "-out",
        "leaf.csr",
      );
      writeFileSync(join(dir, "leaf.ext"), `subjectAltName=DNS:${name}\n`);
      openssl(
        "x509",
        "-req",
        "-in",
        "leaf.csr",
        "-CA",
        "ca.pem",
        "-CAkey",
        "ca.key",
        "-CAcreateserial",
        "-days",
        "30",
        "-extfile",
        "leaf.ext",
        "-out",
        "leaf.pem",
      );
    };

    // verify.sh's s_client runs, sent to a TLS server here in place of port
    // 443 and trusting the test authority; the real openssl judges the
    // certificate by the arguments verify.sh gave it.
    const verifyAgainstCertificate = async (name) => {
      const host = fixtureHost();
      const stubDir = join(host.root, "tls-stub");
      mkdirSync(stubDir);
      signedCertificate(stubDir, name);
      const server = tls.createServer(
        {
          key: readFileSync(join(stubDir, "leaf.key")),
          cert: readFileSync(join(stubDir, "leaf.pem")),
        },
        (socket) => {
          socket.on("error", () => {});
          socket.resume();
          socket.end();
        },
      );
      server.on("tlsClientError", () => {});
      await new Promise((done) => server.listen(0, "127.0.0.1", done));
      const realOpenssl = process.env.PATH.split(":")
        .map((dir) => join(dir, "openssl"))
        .find(existsSync);
      writeFileSync(
        join(stubDir, "openssl"),
        [
          "#!/bin/bash",
          `[ "$1" = s_client ] || exec ${realOpenssl} "$@"`,
          "args=()",
          'for argument in "$@"; do',
          `  [ "$argument" != 127.0.0.1:443 ] || argument=127.0.0.1:${server.address().port}`,
          '  args+=("$argument")',
          "done",
          `exec ${realOpenssl} "\${args[@]}" -CAfile '${join(stubDir, "ca.pem")}'`,
          "",
        ].join("\n"),
      );
      chmodSync(join(stubDir, "openssl"), 0o755);
      try {
        return await new Promise((done) => {
          const child = spawn(BASH, [join(relay, "verify.sh")], {
            env: {
              ...host.env,
              PATH: `${stubDir}:${host.env.PATH}`,
              ALCOVE_RELAY_VERIFY_CONNECT: "127.0.0.1",
              ALCOVE_RELAY_VERIFY_WAIT: "0",
            },
            stdio: ["ignore", "pipe", "ignore"],
          });
          let stdout = "";
          child.stdout.on("data", (data) => (stdout += data));
          child.on("close", () => done(stdout));
        });
      } finally {
        await new Promise((done) => server.close(done));
      }
    };

    it("passes a certificate issued for the realm", async () => {
      const stdout = await verifyAgainstCertificate(REALM);
      expect(stdout).toContain(`PASS     TLS handshake on ${REALM}:443`);
    });

    it("fails a certificate a trusted authority issued for another name", async () => {
      const stdout = await verifyAgainstCertificate("other.example");
      expect(stdout).toContain(`FAIL     TLS handshake on ${REALM}:443`);
      expect(stdout).toContain("hostname mismatch");
      expect(stdout).toContain("PASS     the certificate is issued by");
    });
  },
);

// Every client verify.sh connects with is a stub that records where it
// connected and the name it asked for, and fails for each name in `failing`.
describe.skipIf(runningAsRoot)(
  "verify.sh at each name of a service with several",
  { timeout: 60000 },
  () => {
    const NAMES = {
      ALCOVE_RELAY_TURN_NAMES: `${REALM} Relay.example.net.`,
      ALCOVE_RELAY_REGISTRAR_NAME: "registrar.example registrar.example.net",
      ALCOVE_RELAY_WEBSOCKET_NAME: "wsrelay.example wsrelay.example.net",
      ALCOVE_RELAY_FRONT_ROUTES: "signal.example,signal.example.net=8443",
    };
    const FURTHER = [
      "relay.example.net",
      "signal.example.net",
      "registrar.example.net",
      "wsrelay.example.net",
    ];

    const verifyNames = ({
      connect,
      failing = [],
      names = NAMES,
      websocketExit = 2,
    }) => {
      const host = fixtureHost();
      const stubDir = join(host.root, "names-stub");
      mkdirSync(stubDir);
      const dialed = join(host.root, "dialed.log");
      writeFileSync(dialed, "");
      const realOpenssl = process.env.PATH.split(":")
        .map((dir) => join(dir, "openssl"))
        .find(existsSync);
      // dial <client> <target> <name>
      const dial = (status) => [
        `dial() { printf '%s %s %s\\n' "$@" >> '${dialed}'; case " ${failing.join(" ")} " in *" $3 "*) return ${status} ;; esac; }`,
      ];
      const stubs = {
        openssl: [
          ...dial(1),
          `[ "$1" = s_client ] || exec ${realOpenssl} "$@"`,
          "cat >/dev/null",
          'dial openssl "$3" "$5"',
        ],
        python3: [
          ...dial(2),
          'case "${2:-} ${3:-}" in',
          "  */stun-binding.py' --udp') exit 0 ;;",
          '  */stun-binding.py\\ *) dial turn "$3:$4" "$5"; exit ;;',
          `  */websocket-pair.py\\ *) cat >/dev/null; dial websocket "$3:$4" "$5" || exit ${websocketExit}; exit 0 ;;`,
          "  */websocket-address-limit.py\\ *) exit 2 ;;",
          "esac",
          `exec '${join(host.root, "python3")}' "$@"`,
        ],
        // The configuration arrives on standard input, and a call with the
        // token is answered 200, one without it 401.
        curl: [
          ...dial(7),
          'config="$(cat)"',
          'to=; for arg; do case "$arg" in registrar.*:443:*) to="$arg" ;; esac; done',
          'name="${to%%:*}"; to="${to#*:*:}"',
          `if ! dial registrar "$to" "$name"; then printf 000; exit 7; fi`,
          'case "$config" in *Bearer*) printf 200 ;; *) printf 401 ;; esac',
        ],
      };
      for (const [tool, lines] of Object.entries(stubs)) {
        writeFileSync(
          join(stubDir, tool),
          ["#!/bin/bash", ...lines, ""].join("\n"),
        );
        chmodSync(join(stubDir, tool), 0o755);
      }
      const result = host.verify({
        ...names,
        ALCOVE_RELAY_REGISTRAR_TOKEN_FILE:
          registrarEnv(host).ALCOVE_RELAY_REGISTRAR_TOKEN_FILE,
        ALCOVE_RELAY_VERIFY_CONNECT: connect,
        PATH: `${stubDir}:${host.env.PATH}`,
      });
      return {
        stdout: result.stdout,
        dialed: new Set(readFileSync(dialed, "utf8").trimEnd().split("\n")),
      };
    };

    const linesNaming = (stdout, name) =>
      stdout
        .split("\n")
        .filter((line) => /^ +(PASS|FAIL|UNCLEAR) /.test(line))
        .filter((line) => line.includes(name));

    it("dials each further name itself, and the first of each service at the realm", () => {
      const { stdout, dialed } = verifyNames({ connect: "" });
      for (const line of [
        `turn ${REALM}:443 ${REALM}`,
        "turn relay.example.net:443 relay.example.net",
        `openssl ${REALM}:443 signal.example`,
        "openssl signal.example.net:443 signal.example.net",
        `registrar ${REALM}:443 registrar.example`,
        "registrar registrar.example.net:443 registrar.example.net",
        `websocket ${REALM}:443 wsrelay.example`,
        "websocket wsrelay.example.net:443 wsrelay.example.net",
      ]) {
        expect([...dialed]).toContain(line);
      }
      for (const name of FURTHER.slice(0, 3)) {
        expect(linesNaming(stdout, name), name).toEqual([
          expect.stringMatching(/^ +PASS /),
        ]);
      }
    });

    it("dials every name of lists written over several lines", () => {
      const names = {
        ...NAMES,
        ALCOVE_RELAY_FRONT_ROUTES: `${NAMES.ALCOVE_RELAY_FRONT_ROUTES} ws.example=9500`,
      };
      const oneLine = verifyNames({ connect: "", names });
      expect([...oneLine.dialed]).toContain(`openssl ${REALM}:443 ws.example`);
      const severalLines = verifyNames({
        connect: "",
        names: Object.fromEntries(
          Object.entries(names).map(([name, value]) => [
            name,
            value.replaceAll(" ", "\n"),
          ]),
        ),
      });
      expect(severalLines.dialed).toEqual(oneLine.dialed);
    });

    it("dials the address ALCOVE_RELAY_VERIFY_CONNECT gives for every name", () => {
      const { dialed } = verifyNames({ connect: "127.0.0.1" });
      const targets = [...dialed].map((line) => line.split(" ")[1]);
      expect(new Set(targets)).toEqual(new Set(["127.0.0.1:443"]));
      for (const name of FURTHER) {
        expect(
          [...dialed].some((line) => line.endsWith(` ${name}`)),
          name,
        ).toBe(true);
      }
    });

    it("says it could not ask the WebSocket relay at the further name that does not answer", () => {
      const name = "wsrelay.example.net";
      const { stdout } = verifyNames({ connect: "", failing: [name] });
      expect(stdout).toContain(
        "UNCLEAR  could not ask the WebSocket relay through the front",
      );
      expect(stdout).toContain(`at ${name}: check that the name's DNS record`);
      expect(stdout).toContain(
        "PASS     two sockets paired at the WebSocket relay through the front",
      );
    });

    it("fails naming the further name the WebSocket relay does not pair at", () => {
      const name = "wsrelay.example.net";
      const { stdout } = verifyNames({
        connect: "",
        failing: [name],
        websocketExit: 4,
      });
      expect(stdout).toContain(
        `did not pair two sockets and forward a message at ${name}`,
      );
    });

    it.each(FURTHER.slice(0, 3))("fails naming %s where it fails", (name) => {
      const { stdout } = verifyNames({ connect: "", failing: [name] });
      expect(linesNaming(stdout, name)).toEqual([
        expect.stringMatching(/^ +FAIL /),
      ]);
    });
  },
);
