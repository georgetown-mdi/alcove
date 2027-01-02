import { spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// The relay diagnosis script (infra/relay/aws/diagnose.sh), run against a
// stubbed `aws` whose `start-session` runs the script's host part, unchanged,
// against stub systemctl, journalctl, ss and sudo commands and a fixture
// /var/lib. What the real Session Manager and a real host answer is the
// production run's to measure.

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const BASH = existsSync("/bin/bash") ? "/bin/bash" : "bash";
const DIAGNOSE = resolve(repoRoot, "infra/relay/aws/diagnose.sh");

const tmpDirs = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop(), { recursive: true, force: true });
  }
});

const executable = (path, lines) => {
  writeFileSync(path, ["#!/bin/bash", ...lines, ""].join("\n"));
  chmodSync(path, 0o755);
};

const FIVE_MINUTES = 300_000;

// A day of five-minute datapoints, each holding `bytes`, newest first, in the
// form CloudWatch answers.
const datapoints = (bytes) => {
  const newest = Math.floor(Date.now() / FIVE_MINUTES) * FIVE_MINUTES;
  return {
    Datapoints: Array.from({ length: 288 }, (_, index) => ({
      Timestamp: new Date(newest - index * FIVE_MINUTES)
        .toISOString()
        .replace(/\.\d+Z$/, "Z"),
      Sum: bytes,
      Unit: "Bytes",
    })),
  };
};

const instances = (state) => ({
  Reservations: [
    {
      Instances: [
        {
          InstanceId: "i-0abc123",
          LaunchTime: "2026-12-01T00:00:00+00:00",
          State: { Name: state },
          IamInstanceProfile: {
            Arn: "arn:aws:iam::000000000000:instance-profile/alcove-relay-instance",
          },
        },
        // The demo box, with the relay's tag: running, and started later.
        {
          InstanceId: "i-0de30000",
          LaunchTime: "2026-12-20T00:00:00+00:00",
          State: { Name: "running" },
          IamInstanceProfile: {
            Arn: "arn:aws:iam::000000000000:instance-profile/alcove-demo-instance",
          },
        },
      ],
    },
  ],
});

const ssLine = (local, peer, sent, received) =>
  `0 0 ${local} ${peer}\n\t cubic wscale:7,7 rto:204 bytes_sent:${sent} ` +
  `bytes_acked:${sent} bytes_received:${received} segs_out:9 segs_in:17\n`;

const fixtureRelay = ({ state = "running", bytes = 50e6 } = {}) => {
  const root = mkdtempSync(join(tmpdir(), "relay-diagnose-"));
  tmpDirs.push(root);
  const bin = join(root, "bin");
  const stub = join(root, "stub");
  const host = join(root, "host");
  for (const dir of [bin, stub, join(host, "etc/alcove-relay")]) {
    mkdirSync(dir, { recursive: true });
  }
  mkdirSync(join(host, "var/lib/alcove-relay"), { recursive: true });
  mkdirSync(join(host, "var/lib/alcove-relay-websocket"), { recursive: true });
  writeFileSync(
    join(host, "etc/alcove-relay/relay.env"),
    "ALCOVE_RELAY_REGISTRAR_PORT=8444\n",
  );
  writeFileSync(
    join(host, "var/lib/alcove-relay/registrar-counters"),
    "started=2026-12-20T10:00:00Z\ntokenless_enrollments=4\nbusy_refusals=0\n",
  );
  writeFileSync(
    join(host, "var/lib/alcove-relay-websocket/counters"),
    "started=2026-12-20T10:00:05Z\nrooms_opened=7\n",
  );
  const made = spawnSync(
    "python3",
    [
      "-I",
      "-c",
      [
        "import sqlite3, sys",
        "db = sqlite3.connect(sys.argv[1])",
        "db.execute('CREATE TABLE turn_secret (id INTEGER)')",
        "db.execute('CREATE TABLE alcove_exchange (id INTEGER, fixed_lapse_at TEXT)')",
        "db.executemany('INSERT INTO turn_secret VALUES (?)', [(1,), (2,), (3,)])",
        "db.executemany('INSERT INTO alcove_exchange VALUES (?, ?)', [(1, None), (2, '2026-12-21T00:00:00Z')])",
        "db.commit()",
      ].join("\n"),
      join(host, "var/lib/alcove-relay/turndb"),
    ],
    { encoding: "utf8" },
  );
  expect(made.stderr).toBe("");

  writeFileSync(
    join(stub, "alarms.json"),
    JSON.stringify({
      MetricAlarms: [
        {
          AlarmName: "alcove-relay-heartbeat",
          StateValue: "OK",
          StateTransitionedTimestamp: "2026-12-19T08:00:00.000000+00:00",
        },
        {
          AlarmName: "alcove-relay-traffic",
          StateValue: "ALARM",
          StateTransitionedTimestamp: "2026-12-20T11:30:00.000000+00:00",
        },
      ],
    }),
  );
  writeFileSync(join(stub, "instances.json"), JSON.stringify(instances(state)));
  writeFileSync(
    join(stub, "NetworkOut.json"),
    JSON.stringify(datapoints(bytes)),
  );
  writeFileSync(
    join(stub, "NetworkIn.json"),
    JSON.stringify(datapoints(bytes / 10)),
  );

  writeFileSync(
    join(stub, "ss-established"),
    ssLine("10.0.0.5:443", "203.0.113.7:51000", 5e6, 1e6) +
      ssLine("10.0.0.5:443", "203.0.113.7:51001", 3e6, 1e6) +
      ssLine("10.0.0.5:443", "[::ffff:198.51.100.4]:40000", 1e6, 4e5) +
      ssLine("10.0.0.5:8443", "127.0.0.1:50000", 9e6, 9e6) +
      ssLine("10.0.0.5:8443", "[::1]:50001", 9e6, 9e6),
  );
  writeFileSync(
    join(stub, "registrar-journal"),
    [
      "2026-12-20T12:03:00+0000 host registrar[1]: POST /exchanges/a 401",
      "2026-12-20T12:04:00+0000 host registrar[1]: POST (path withheld) 401",
      "2026-12-20T12:05:00+0000 host registrar[1]: POST /exchanges/c 200",
      "2026-12-20T12:05:00+0000 host registrar[1]: credential issuance: exchange=c time=2026-12-20T12:05:00Z outcome=registered authority=none",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(stub, "relay-journal"),
    [
      "2026-12-20T13:01:00+0000 host turnserver[2]: credentials of user x are wrong",
      "2026-12-20T13:02:00+0000 host turnserver[2]: credentials of user y are wrong",
      "2026-12-20T13:03:00+0000 host turnserver[2]: credentials of user z are wrong",
      "2026-12-20T14:01:00+0000 host turnserver[2]: credentials of user x are wrong",
      "",
    ].join("\n"),
  );

  executable(join(bin, "aws"), [
    `printf '%s\\n' "$(printf '%s' "$*" | tr '\\n' ' ')" >> '${join(root, "aws-calls.log")}'`,
    `stub='${stub}'`,
    'case "$1 $2" in',
    '  "sts get-caller-identity")',
    '    if [ -f "$stub/signed-out" ]; then',
    "      echo 'Unable to locate credentials. You can configure credentials by running \"aws configure\".' >&2",
    "      exit 253",
    "    fi",
    "    echo '{}' ;;",
    '  "cloudwatch describe-alarms") cat "$stub/alarms.json" ;;',
    '  "ec2 describe-instances") cat "$stub/instances.json" ;;',
    '  "cloudwatch get-metric-statistics")',
    "    while [ $# -gt 0 ]; do",
    '      [ "$1" = --metric-name ] && metric="$2"',
    "      shift",
    "    done",
    '    cat "$stub/$metric.json" ;;',
    '  "ssm start-session")',
    '    if [ -f "$stub/host-hangs" ]; then',
    "      printf 'alcove-diagnose-begin\\r\\nalcove-relay\\tactive\\r\\n'",
    '      echo $$ >> "$stub/session-pids"',
    "      sleep 60 &",
    '      echo $! >> "$stub/session-pids"',
    "      wait",
    "      exit 1",
    "    fi",
    '    if [ -f "$stub/ends-with-input" ]; then',
    "      cat > /dev/null",
    '      echo ended > "$stub/input-ended"',
    "      exit 0",
    "    fi",
    '    if [ -f "$stub/host-garbled" ]; then',
    "      printf 'a failed \\033[31msession\\r\\n'",
    "      exit 1",
    "    fi",
    "    while [ $# -gt 0 ]; do",
    '      [ "$1" = --parameters ] && parameters="$2"',
    "      shift",
    "    done",
    '    if [ -f "$stub/host-silent" ]; then',
    "      printf 'alcove-diagnose-begin\\r\\n\\r\\n== Services\\r\\nalcove-relay\\tactive\\r\\n'",
    "      exit 124",
    "    fi",
    "    command=\"$(printf '%s' \"$parameters\" | jq -r '.command[0]')\"",
    '    bash -c "$command" | awk \'{ printf "%s\\r\\n", $0 }\' ;;',
    '  *) echo "unexpected aws call: $*" >&2; exit 2 ;;',
    "esac",
  ]);
  executable(join(bin, "sudo"), ["shift", 'exec "$@"']);
  executable(join(bin, "timeout"), [
    "shift",
    `if [ -f '${join(stub, "times-out")}' ]; then`,
    `  while read -r read; do case "$*" in $read) exit 124 ;; esac; done < '${join(stub, "times-out")}'`,
    "fi",
    'exec "$@"',
  ]);
  executable(join(bin, "systemctl"), [
    `case "$1" in`,
    "  is-active)",
    '    case "$2" in',
    "      alcove-broker*) echo inactive; exit 3 ;;",
    "      *) echo active ;;",
    "    esac ;;",
    "  is-enabled)",
    '    case "$2" in',
    "      alcove-broker*) ;;",
    "      *) echo enabled ;;",
    "    esac ;;",
    "  show) echo 'Sun 2026-12-20 10:00:00 UTC' ;;",
    `  list-units) cat '${join(stub, "failed-units")}' 2>/dev/null || true ;;`,
    "esac",
  ]);
  executable(join(bin, "journalctl"), [
    'case "$2" in',
    `  alcove-relay-registrar.service) cat '${join(stub, "registrar-journal")}' ;;`,
    `  alcove-relay.service) cat '${join(stub, "relay-journal")}' ;;`,
    "esac",
  ]);
  executable(join(bin, "ss"), [
    'case "$*" in',
    `  *"state established"*"sport ="*) cat '${join(stub, "ss-established")}' ;;`,
    "  -Hltn) echo 'LISTEN 0 4096 0.0.0.0:443 0.0.0.0:*'; echo 'LISTEN 0 4096 0.0.0.0:3478 0.0.0.0:*' ;;",
    "  -Htnp*) echo '0 0 10.0.0.5:51234 52.1.1.1:443 users:((\"curl\",pid=1,fd=3))' ;;",
    "  -Huanp) echo 'UNCONN 0 0 0.0.0.0:49160 0.0.0.0:* users:((\"turnserver\",pid=9,fd=5))'",
    `    [ ! -f '${join(stub, "ss-udp")}' ] || cat '${join(stub, "ss-udp")}' ;;`,
    "esac",
  ]);

  return {
    stub,
    host,
    // relay.env's budget, the script install.sh puts on the host, and the
    // count it keeps, as text; null for none.
    setBudget: (count) => {
      writeFileSync(
        join(host, "etc/alcove-relay/relay.env"),
        "ALCOVE_RELAY_DAILY_BUDGET_GB=10\n",
      );
      mkdirSync(join(host, "opt/alcove-relay"), { recursive: true });
      copyFileSync(
        resolve(repoRoot, "infra/relay/relay_budget.py"),
        join(host, "opt/alcove-relay/relay_budget.py"),
      );
      const state = join(host, "var/lib/alcove-relay-budget");
      mkdirSync(state, { recursive: true });
      if (count !== null) writeFileSync(join(state, "count"), count);
      return state;
    },
    flag: (name) => writeFileSync(join(stub, name), ""),
    // The host's reads that run out of time, as shell patterns.
    timeOut: (...patterns) =>
      writeFileSync(join(stub, "times-out"), `${patterns.join("\n")}\n`),
    run: (env = {}) => {
      rmSync(join(root, "aws-calls.log"), { force: true });
      const result = spawnSync(BASH, [DIAGNOSE], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          AWS_REGION: "us-west-2",
          ALCOVE_DIAGNOSE_ROOT: host,
          ...env,
        },
      });
      const calls = existsSync(join(root, "aws-calls.log"))
        ? readFileSync(join(root, "aws-calls.log"), "utf8").trim().split("\n")
        : [];
      return {
        status: result.status,
        stdout: result.stdout,
        stderr: result.stderr,
        calls,
      };
    },
  };
};

describe("diagnose.sh", () => {
  it("reads every step of a running relay", () => {
    const { status, stdout, stderr, calls } = fixtureRelay().run();
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(stdout).not.toContain("NOT READ");
    expect(stdout).not.toContain("alcove-diagnose-");
    expect(stdout).not.toContain("\r");

    expect(stdout).toContain(
      "ALARM\talcove-relay-traffic\tsince 2026-12-20T11:30\nOK\talcove-relay-heartbeat",
    );
    expect(stdout).toContain("i-0abc123 is running");
    expect(stdout).toContain("24 hours\t14400.0 MB\t1440.0 MB\t10.0");
    expect(stdout).toContain(
      "the last hour, if it went on:            $1.30 a day",
    );
    expect(stdout).toContain(
      "the last 24 hours:                       $1.30\n",
    );

    expect(stdout).toContain(
      "alcove-relay\tactive, enabled at boot, since Sun 2026-12-20 10:00:00 UTC",
    );
    expect(stdout).toContain("alcove-host-pull\tdaily timer active");
    expect(stdout).toContain("alcove-relay-budget\tactive, enabled at boot");
    expect(stdout).toContain("failed units: none");
    expect(stdout).toContain("== Daily traffic budget\nnone is set\n");

    expect(stdout).toContain(
      "3 open in all, from 2 addresses\n" +
        "2 open\t8.0 MB out\t2.0 MB in\t203.0.113.7\n" +
        "1 open\t1.0 MB out\t0.4 MB in\t198.51.100.4\n",
    );
    expect(stdout).toContain("2026-12-20T12:00\t200 x 1\t401 x 2\tnew keys 1");
    expect(stdout).toContain(
      "-- the registrar\nstarted=2026-12-20T10:00:00Z\ntokenless_enrollments=4",
    );
    expect(stdout).toContain(
      "-- the WebSocket relay\nstarted=2026-12-20T10:00:05Z\nrooms_opened=7",
    );
    expect(stdout).toContain("3 in all, 1 of them enrolled without a token");
    expect(stdout).toContain("2026-12-20T13:00\t3\n2026-12-20T14:00\t1");
    expect(stdout).toContain("curl\tport 443\t1");
    expect(stdout).toContain("turnserver\t1");
    expect(calls.length).toBeGreaterThan(4);
  });

  it("says how much of the daily traffic budget is spent and whether the relays are paused", () => {
    const relay = fixtureRelay();
    const now = Math.floor(Date.now() / 1000);
    const state = relay.setBudget(
      JSON.stringify({
        boot_id: "boot-1",
        counters: {},
        buckets: { [now - (now % 300)]: 10.2e9 },
        applied: true,
        limit: 10e9,
      }),
    );
    writeFileSync(join(state, "paused"), "");
    const { status, stdout } = relay.run();
    expect(status, stdout).toBe(0);
    expect(stdout).toContain(
      "== Daily traffic budget\n10.20 GB sent in 24 hours, of a budget of 10.00 GB; the relays are paused until that falls to 5.00 GB\n",
    );
  });

  it("shows a budget that is not being kept as an answer, not as a failed read", () => {
    const relay = fixtureRelay();
    relay.setBudget(null);
    const { status, stdout } = relay.run();
    expect(status, stdout).toBe(0);
    expect(stdout).toContain(
      "== Daily traffic budget\nthe traffic count cannot be read (",
    );
  });

  it("counts a budget that gave no answer as a failed read", () => {
    const relay = fixtureRelay();
    relay.setBudget(null);
    relay.timeOut("python3 -B *");
    const { status, stdout } = relay.run();
    expect(status).toBe(1);
    expect(stdout).toContain("NOT READ: the traffic budget took too long");
    expect(stdout).toContain("\n1 of the steps above could not be read.\n");
  });

  it("says a cost under a cent is under a cent", () => {
    const { status, stdout } = fixtureRelay({ bytes: 1000 }).run();
    expect(status).toBe(0);
    expect(stdout).toContain(
      "the last hour, if it went on:            under $0.01 a day",
    );
    expect(stdout).toContain(
      "the newest five minutes, if they went on: under $0.01 a day",
    );
    expect(stdout).toContain(
      "the last 24 hours:                       under $0.01\n",
    );
    expect(stdout).not.toContain("$0.00");
  });

  it("stops at the sign-in when AWS does not accept one", () => {
    const relay = fixtureRelay();
    relay.flag("signed-out");
    const { status, stdout, calls } = relay.run();
    expect(status).toBe(1);
    expect(stdout).toContain("== Sign-in");
    expect(stdout).toContain(
      "NOT READ: AWS did not accept a sign-in, so nothing below could be read.",
    );
    expect(stdout).toContain("Unable to locate credentials");
    expect(stdout).toContain("aws sso login");
    expect(stdout).not.toContain("== Alarms");
    expect(calls).toEqual(["sts get-caller-identity"]);
  });

  it("says plainly that the server is off when the instance is stopped", () => {
    const relay = fixtureRelay({ state: "stopped" });
    writeFileSync(
      join(relay.stub, "NetworkOut.json"),
      JSON.stringify({ Datapoints: [] }),
    );
    writeFileSync(
      join(relay.stub, "NetworkIn.json"),
      JSON.stringify({ Datapoints: [] }),
    );
    const { status, stdout, calls } = relay.run();
    expect(status).toBe(1);
    expect(stdout).toContain("i-0abc123 is stopped");
    expect(stdout).toContain("ALARM\talcove-relay-traffic");
    expect(stdout).toContain("no traffic was recorded");
    expect(stdout).toContain(
      "NOT READ: the server is off, so the part that reads the host did not run.",
    );
    expect(stdout).toContain("infra/relay/PLAYBOOK.md");
    expect(stdout).not.toContain("== Services");
    expect(calls.some((call) => call.startsWith("ssm "))).toBe(false);
  });

  it("reports a host that did not answer in time and keeps what arrived", () => {
    const relay = fixtureRelay();
    relay.flag("host-silent");
    const { status, stdout } = relay.run();
    expect(status).toBe(1);
    expect(stdout).toContain("alcove-relay\tactive");
    expect(stdout).toContain(
      "NOT READ: the host, or part of it: its answer did not arrive whole.",
    );
    expect(stdout).toContain("1 of the steps above could not be read.");
  });

  it.each([
    ["ss -Htin *", "the connections"],
    ["ss -Hltn", "the ports the host listens on"],
    ["ss -Htnp *", "the connections the host opened"],
    ["ss -Huanp", "the UDP sockets"],
    ["journalctl -u alcove-relay.service *", "the relay's journal"],
    ["python3 *turndb", "the table of keys"],
    ["python3 *registrar-counters", "/var/lib/alcove-relay/registrar-counters"],
    ["systemctl list-units *", "the list of failed units"],
  ])("counts a host read that ran out of time: %s", (pattern, what) => {
    const relay = fixtureRelay();
    relay.timeOut(pattern);
    const { status, stdout } = relay.run();
    expect(status).toBe(1);
    expect(stdout).toContain(`NOT READ: ${what}`);
    expect(stdout).toContain("\n1 of the steps above could not be read.\n");
    expect(stdout).not.toContain("alcove-diagnose-");
  });

  describe("a counters file", () => {
    const REGISTRAR = "var/lib/alcove-relay/registrar-counters";
    const expectNotRead = ({ status, stdout }) => {
      expect(status).toBe(1);
      expect(stdout).toContain(
        "NOT READ: /var/lib/alcove-relay/registrar-counters could not be read",
      );
      expect(stdout).toContain("\n1 of the steps above could not be read.\n");
      expect(stdout).toContain("-- the WebSocket relay\nstarted=");
      expect(stdout).toContain("== Programs holding UDP sockets\nturnserver");
    };

    it("is not read where it is a link", () => {
      const relay = fixtureRelay();
      const target = join(relay.host, "elsewhere");
      writeFileSync(target, "started=elsewhere\n");
      rmSync(join(relay.host, REGISTRAR));
      symlinkSync(target, join(relay.host, REGISTRAR));
      const result = relay.run();
      expect(result.stdout).not.toContain("elsewhere");
      expectNotRead(result);
    });

    it("is not read where it is a FIFO, and the later sections still are", () => {
      const relay = fixtureRelay();
      const fifo = join(relay.host, REGISTRAR);
      rmSync(fifo);
      expect(spawnSync("mkfifo", [fifo]).status).toBe(0);
      const result = relay.run({ ALCOVE_DIAGNOSE_HOST_SECONDS: "10" });
      // Ends a reader still waiting for a writer; with none, the open fails.
      try {
        closeSync(openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK));
      } catch (error) {
        expect(error.code).toBe("ENXIO");
      }
      expectNotRead(result);
    });

    it("shows its name=value lines alone, from its first 4096 bytes", () => {
      const relay = fixtureRelay();
      const file = join(relay.host, REGISTRAR);
      writeFileSync(file, "started=now\nnot a count\nbusy_refusals=2\n");
      const mixed = relay.run();
      expect(mixed.stdout).toContain(
        "-- the registrar\nstarted=now\nbusy_refusals=2\nNOT READ: ",
      );
      expect(mixed.stdout).not.toContain("not a count");
      expectNotRead(mixed);

      writeFileSync(file, `started=now\nlong=${"9".repeat(4096)}\nlast=1\n`);
      const long = relay.run();
      expect(long.stdout).toContain(
        "-- the registrar\nstarted=now\nNOT READ: ",
      );
      expect(long.stdout).not.toMatch(/999|last=1/);
      expectNotRead(long);
    });

    it("is read whole at 4096 bytes, and not where more follows a line that ends there", () => {
      const relay = fixtureRelay();
      const file = join(relay.host, REGISTRAR);
      writeFileSync(file, "a=1\n".repeat(1024));
      const whole = relay.run();
      expect(whole.status, whole.stdout).toBe(0);

      writeFileSync(file, `${"a=1\n".repeat(1024)}junk\n`);
      const longer = relay.run();
      expect(longer.stdout).not.toContain("junk");
      expect(longer.status).toBe(1);
      expect(longer.stdout).toContain(
        "NOT READ: /var/lib/alcove-relay/registrar-counters could not be read",
      );
    });
  });

  it("prints no control character the host sent but tab and newline", () => {
    const relay = fixtureRelay();
    writeFileSync(
      join(relay.host, "var/lib/alcove-relay/registrar-counters"),
      Buffer.from(
        "started=\x1b[2Jnow\x07\x00\nbusy_refusals=\x9b31m4\x7f\n",
        "latin1",
      ),
    );
    writeFileSync(
      join(relay.stub, "ss-udp"),
      Buffer.from(
        'UNCONN 0 0 0.0.0.0:9 0.0.0.0:* users:(("od\x1b]0;d\xe9\x07",pid=9,fd=5))\n',
        "latin1",
      ),
    );
    const { status, stdout } = relay.run();
    expect(status, stdout).toBe(0);
    expect(stdout).toContain("started=[2Jnow\nbusy_refusals=31m4\n");
    expect(stdout).toContain("od]0;d");

    expect(stdout).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
  });

  it("prints no control character from a host that said nothing it expects", () => {
    const relay = fixtureRelay();
    relay.flag("host-garbled");
    const { status, stdout } = relay.run();
    expect(status).toBe(1);
    expect(stdout).toContain("  a failed [31msession\n");
    expect(stdout).not.toContain("\x1b");
  });

  it("counts the host reads that failed with the steps off it", () => {
    const relay = fixtureRelay();
    relay.timeOut("ss -Huanp");
    rmSync(join(relay.host, "var/lib/alcove-relay/turndb"));
    writeFileSync(join(relay.stub, "alarms.json"), "not JSON");
    const { status, stdout } = relay.run();
    expect(status).toBe(1);
    expect(stdout).toContain("NOT READ: the alarms CloudWatch sent.");
    expect(stdout).toContain("NOT READ: the table of keys could not be read");
    expect(stdout).toContain("NOT READ: the UDP sockets took too long");
    expect(stdout).toContain("\n3 of the steps above could not be read.\n");
  });

  it("ends a session that does not answer in time, and carries on", () => {
    const relay = fixtureRelay();
    relay.flag("host-hangs");
    const { status, stdout, stderr } = relay.run({
      ALCOVE_DIAGNOSE_HOST_SECONDS: "1",
    });
    expect(status).toBe(1);
    expect(stderr).toBe("");
    expect(stdout).toContain("alcove-relay\tactive");
    expect(stdout).toContain(
      "NOT READ: the host, or part of it: it did not finish answering within 1 seconds.",
    );
    expect(stdout).toContain("\n1 of the steps above could not be read.\n");
    const pids = readFileSync(join(relay.stub, "session-pids"), "utf8")
      .trim()
      .split("\n");
    expect(pids).toHaveLength(2);
    for (const pid of pids) {
      expect(() => process.kill(Number(pid), 0)).toThrow("ESRCH");
    }
  });

  it("closes the session's input first when the host does not answer", () => {
    const relay = fixtureRelay();
    relay.flag("ends-with-input");
    const { status } = relay.run({ ALCOVE_DIAGNOSE_HOST_SECONDS: "1" });
    expect(status).toBe(1);
    expect(existsSync(join(relay.stub, "input-ended"))).toBe(true);
  });

  it("issues no AWS call that writes", () => {
    const { calls } = fixtureRelay().run();
    // Reads, and the Session Manager session that runs the host part. Anything
    // else, Run Command included, is a call this script does not make.
    const allowed = new Set([
      "sts get-caller-identity",
      "cloudwatch describe-alarms",
      "ec2 describe-instances",
      "cloudwatch get-metric-statistics",
      "ssm start-session",
    ]);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(allowed.has(call.split(" ").slice(0, 2).join(" ")), call).toBe(
        true,
      );
    }
    const session = calls.filter((call) => call.startsWith("ssm "));
    expect(session).toHaveLength(1);
    expect(session[0]).toContain(
      "--document-name AWS-StartNonInteractiveCommand",
    );
  });
});
