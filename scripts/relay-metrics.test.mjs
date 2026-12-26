import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

// The relay's counts publisher (infra/relay/README.md, Monitoring), driven
// against a fixture host: a counters file in the registrar's format, a
// relay.env, and `aws` as a stub on PATH that records its arguments. What
// CloudWatch does with the call, and whether the instance role admits it, is
// the host run's to measure. The timer's schedule is held to the other
// timers on the host, read from their unit files.

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const read = (path) => readFileSync(resolve(repoRoot, path), "utf8");
const BASH = existsSync("/bin/bash") ? "/bin/bash" : "bash";
const PUBLISH = resolve(repoRoot, "infra/relay/aws/publish-metrics.sh");

const sortedNames = (names) => [...names].sort();

const CERTIFICATE_METRICS = [
  "relay_certificate_days_left",
  "broker_certificate_days_left",
];

// The names the registrar writes, from its own COUNTER_NAMES.
const COUNTS = (() => {
  const match = read("infra/relay/registrar.py").match(
    /^COUNTER_NAMES = \(([^)]*)\)/m,
  );
  expect(match, "registrar.py defines COUNTER_NAMES").not.toBeNull();
  return [...match[1].matchAll(/"([a-z_]+)"/g)].map((name) => name[1]);
})();

// The names the WebSocket relay writes, from its own RELAY_COUNTER_NAMES.
const WEBSOCKET_COUNTS = (() => {
  const match = read("packages/websocket-relay/src/countersFile.ts").match(
    /^export const RELAY_COUNTER_NAMES = \[([^\]]*)\]/m,
  );
  expect(match, "countersFile.ts defines RELAY_COUNTER_NAMES").not.toBeNull();
  return [...match[1].matchAll(/"([a-z_]+)"/g)].map((name) => name[1]);
})();

// The backticked metric names in the Alcove/Relay rows of a markdown table
// whose first cell is an alarm name, other than the heartbeat.
const alarmedCounts = (path) => {
  const names = [];
  for (const row of read(path).split("\n")) {
    if (!/^\| `alcove-relay-/.test(row) || !row.includes("`Alcove/Relay`")) {
      continue;
    }
    for (const token of row.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)) {
      if (token[1] !== "publisher_heartbeat") names.push(token[1]);
    }
  }
  return names;
};

// The Alcove/Relay metric names the relay root's alarms declare, other than
// the heartbeat.
const declaredAlarmCounts = () =>
  [
    ...read("infra/relay-cloud/alarms.tf").matchAll(
      /namespace\s*=\s*"Alcove\/Relay"\s*\n\s*metric(?:_name)?\s*=\s*"([a-z_]+)"/g,
    ),
  ]
    .map((match) => match[1])
    .filter((name) => name !== "publisher_heartbeat");

// coturn 4.19.2's lines for its open allocations, as its metrics endpoint
// answered on loopback on 2026-12-25; with none opened since its start it gives
// the first two alone.
const turnMetrics = (...samples) =>
  [
    "# HELP turn_total_allocations Current allocations by client socket type, protocol, and IP family",
    "# TYPE turn_total_allocations gauge",
    ...samples.map(
      ([type, protocol, value]) =>
        `turn_total_allocations{type="${type}",protocol="${protocol}",family="ipv4"} ${value}`,
    ),
    "",
  ].join("\n");

const tmpDirs = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop(), { recursive: true, force: true });
  }
});

const counters = (started, values) =>
  [
    `started=${started}`,
    "updated=2026-10-15T12:34:50Z",
    ...COUNTS.map((name) => `${name}=${values[name] ?? 0}`),
    "",
  ].join("\n");

// A counters file in the WebSocket relay's format; `names` is the counts it
// holds, every one by default.
const websocketCounters = (started, values, names = WEBSOCKET_COUNTS) =>
  [
    `started=${started}`,
    "updated=2026-10-15T12:34:50Z",
    ...names.map((name) => `${name}=${values[name] ?? 0}`),
    "",
  ].join("\n");

const fixtureHost = ({ region = "us-west-2", websocketName = "" } = {}) => {
  const root = mkdtempSync(join(tmpdir(), "relay-metrics-"));
  tmpDirs.push(root);
  const bin = join(root, "bin");
  mkdirSync(bin);
  const calls = join(root, "aws-calls.log");
  const failFlag = join(root, "aws-fails");
  writeFileSync(
    join(bin, "aws"),
    [
      "#!/bin/bash",
      `printf '%s\\n' "$*" >> '${calls}'`,
      `if [ -f '${failFlag}' ]; then echo 'AccessDenied' >&2; exit 254; fi`,
      "",
    ].join("\n"),
  );
  chmodSync(join(bin, "aws"), 0o755);
  // The publisher sends a heartbeat on the first run of each UTC day, so a
  // test that ran across midnight on the real clock would see one more.
  writeFileSync(
    join(bin, "date"),
    [
      "#!/bin/bash",
      `[ "$*" = '-u +%F' ] || { echo "date stub: unexpected arguments: $*" >&2; exit 2; }`,
      "echo 2026-10-15",
      "",
    ].join("\n"),
  );
  chmodSync(join(bin, "date"), 0o755);
  // curl answers for coturn's metrics endpoint from a file, and fails where
  // there is none, as it does with nothing listening.
  const turnMetricsFile = join(root, "turn-metrics");
  writeFileSync(turnMetricsFile, turnMetrics());
  writeFileSync(
    join(bin, "curl"),
    [
      "#!/bin/bash",
      `[ "$*" = '-sf http://127.0.0.1:9641/metrics' ] || { echo "curl stub: unexpected arguments: $*" >&2; exit 2; }`,
      `cat '${turnMetricsFile}' 2>/dev/null || exit 7`,
      "",
    ].join("\n"),
  );
  chmodSync(join(bin, "curl"), 0o755);
  const envFile = join(root, "relay.env");
  writeFileSync(
    envFile,
    `ALCOVE_RELAY_REALM=relay.example.org\nALCOVE_RELAY_METRICS_REGION=${region}\n` +
      `ALCOVE_RELAY_WEBSOCKET_NAME=${websocketName}\n`,
  );
  const countersFile = join(root, "registrar-counters");
  const websocketCountersFile = join(root, "websocket-counters");
  const stateFile = join(root, "state", "published");
  const budgetState = join(root, "var/lib/alcove-relay-budget");
  mkdirSync(budgetState, { recursive: true });
  const emptyBin = join(root, "empty-bin");
  mkdirSync(emptyBin);
  // The stubbed day's certificates are already published, so a test of the
  // counts reads none; readCertificates() takes that back.
  const certificatesFile = `${stateFile}-certificates`;
  mkdirSync(dirname(stateFile));
  writeFileSync(
    certificatesFile,
    CERTIFICATE_METRICS.map((name) => `${name}=2026-10-15\n`).join(""),
  );
  const brokerEnvFile = join(root, "broker.env");
  const certificateAddresses = {};
  // systemctl answers is-enabled and is-active from files per unit, as a
  // podman host does: the front generated, and the registrar disabled until it
  // is served.
  const units = join(root, "units");
  mkdirSync(units);
  const unitState = (unit, state, active = "inactive") => {
    writeFileSync(join(units, unit), state);
    writeFileSync(join(units, `${unit}.active`), active);
  };
  unitState("alcove-relay-front.service", "generated", "active");
  unitState("alcove-relay-registrar.service", "disabled");
  unitState("alcove-broker-tls.service", "enabled", "active");
  const systemctl = join(bin, "systemctl");
  writeFileSync(
    systemctl,
    [
      "#!/bin/bash",
      `[ "$#" = 2 ] || { echo "systemctl stub: unexpected arguments: $*" >&2; exit 2; }`,
      `case "$1" in`,
      `  is-enabled) file="$2"; good='enabled|generated' ;;`,
      `  is-active) file="$2.active"; good='active' ;;`,
      `  *) echo "systemctl stub: unexpected arguments: $*" >&2; exit 2 ;;`,
      `esac`,
      `state="$(cat '${units}'/"$file" 2>/dev/null)" || state=not-found`,
      `[ -z "$state" ] || printf '%s\\n' "$state"`,
      `[[ "$state" =~ ^($good)$ ]] || exit 1`,
      "",
    ].join("\n"),
  );
  chmodSync(systemctl, 0o755);
  return {
    unitState,
    useBrokerAddress: (address) => {
      certificateAddresses.ALCOVE_BROKER_CERTIFICATE_ADDRESS = address;
    },
    useRegistrarPort: (port) =>
      appendFileSync(envFile, `ALCOVE_RELAY_REGISTRAR_PORT=${port}\n`),
    useSystemctl: (lines) =>
      writeFileSync(systemctl, ["#!/bin/bash", ...lines, ""].join("\n")),
    stateFile,
    certificatesFile,
    readCertificates: ({
      relay,
      registrarPort,
      broker,
      registrarNames = "registrar.example.org",
      brokerNames = "signal.example.org",
    }) => {
      rmSync(certificatesFile, { force: true });
      certificateAddresses.ALCOVE_RELAY_CERTIFICATE_ADDRESS = relay;
      if (registrarPort !== undefined) {
        unitState("alcove-relay-registrar.service", "enabled");
        appendFileSync(
          envFile,
          `ALCOVE_RELAY_REGISTRAR_NAME="${registrarNames}"\nALCOVE_RELAY_REGISTRAR_PORT=${registrarPort}\n`,
        );
      }
      if (broker !== undefined) {
        writeFileSync(brokerEnvFile, `ALCOVE_BROKER_NAME="${brokerNames}"\n`);
        certificateAddresses.ALCOVE_BROKER_CERTIFICATE_ADDRESS = broker;
      }
    },
    websocketStateFile: `${stateFile}-websocket`,
    write: (text) => writeFileSync(countersFile, text),
    writeTurnMetrics: (text) => writeFileSync(turnMetricsFile, text),
    stopTurn: () => rmSync(turnMetricsFile),
    writeWebsocket: (text) => writeFileSync(websocketCountersFile, text),
    makeWebsocketUnreadable: () => chmodSync(websocketCountersFile, 0o000),
    awsFails: (fails) =>
      fails ? writeFileSync(failFlag, "") : rmSync(failFlag, { force: true }),
    pause: (paused) =>
      paused
        ? writeFileSync(join(budgetState, "paused"), "")
        : rmSync(join(budgetState, "paused")),
    // The last heartbeat as published on an earlier UTC day.
    heartbeatYesterday: () =>
      writeFileSync(
        stateFile,
        readFileSync(stateFile, "utf8").replace(
          /^heartbeat=.*$/m,
          "heartbeat=2000-01-01",
        ),
      ),
    // withoutAws runs on a PATH holding nothing, which the --heartbeat
    // path alone can run on.
    run: ({ args = [], withoutAws = false } = {}) => {
      rmSync(calls, { force: true });
      const result = spawnSync(BASH, [PUBLISH, ...args], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: withoutAws ? emptyBin : `${bin}:${process.env.PATH}`,
          ALCOVE_RELAY_ENV_FILE: envFile,
          ALCOVE_RELAY_COUNTERS_FILE: countersFile,
          ALCOVE_RELAY_WEBSOCKET_COUNTERS_FILE: websocketCountersFile,
          ALCOVE_RELAY_METRICS_STATE_FILE: stateFile,
          ALCOVE_RELAY_BUDGET_ROOT: root,
          ALCOVE_BROKER_ENV_FILE: brokerEnvFile,
          ...certificateAddresses,
        },
      });
      const awsCalls = existsSync(calls)
        ? readFileSync(calls, "utf8").trim().split("\n")
        : [];
      return { status: result.status, stderr: result.stderr, awsCalls };
    },
  };
};

const START = "2026-10-15T12:00:00Z";

describe("publish-metrics.sh", () => {
  it("publishes nothing and succeeds where the registrar wrote no counts", () => {
    const host = fixtureHost();
    const run = host.run();
    expect(run.status).toBe(0);
    expect(run.awsCalls).toEqual([]);
    expect(run.stderr).toContain(
      "so the registrar has written no counts; none of its counts are published",
    );
  });

  it("records the first counts it reads and publishes none of them, only the day's heartbeat", () => {
    const host = fixtureHost();
    host.write(counters(START, { tokenless_enrollments: 500 }));
    const run = host.run();
    expect(run.status).toBe(0);
    expect(run.awsCalls).toEqual([
      "cloudwatch put-metric-data --region us-west-2 --namespace Alcove/Relay --metric-data " +
        "MetricName=publisher_heartbeat,Value=1,Unit=Count",
    ]);
    expect(readFileSync(host.stateFile, "utf8")).toContain(
      "tokenless_enrollments=500",
    );
  });

  it("publishes the heartbeat on the first run of a UTC day and not on later runs", () => {
    const host = fixtureHost();
    host.write(counters(START, {}));
    expect(host.run().awsCalls).toHaveLength(1);
    expect(host.run().awsCalls).toEqual([]);
    host.heartbeatYesterday();
    const nextDay = host.run();
    expect(nextDay.status, nextDay.stderr).toBe(0);
    expect(nextDay.awsCalls).toEqual([
      "cloudwatch put-metric-data --region us-west-2 --namespace Alcove/Relay --metric-data " +
        "MetricName=publisher_heartbeat,Value=1,Unit=Count",
    ]);
    expect(nextDay.stderr).toContain("published heartbeat");
    expect(host.run().awsCalls).toEqual([]);
  });

  it("sends the day's heartbeat in the same aws call as a rise", () => {
    const host = fixtureHost();
    host.write(counters(START, {}));
    host.run();
    host.heartbeatYesterday();
    host.write(counters(START, { rate_limit_refusals: 2 }));
    const run = host.run();
    expect(run.awsCalls).toEqual([
      "cloudwatch put-metric-data --region us-west-2 --namespace Alcove/Relay --metric-data " +
        "MetricName=rate_limit_refusals,Value=2,Unit=Count " +
        "MetricName=publisher_heartbeat,Value=1,Unit=Count",
    ]);
  });

  it("sends the heartbeat again on the next run after a failed one", () => {
    const host = fixtureHost();
    host.write(counters(START, {}));
    host.awsFails(true);
    const failed = host.run();
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("the publish of heartbeat");
    host.awsFails(false);
    const retried = host.run();
    expect(retried.status, retried.stderr).toBe(0);
    expect(retried.awsCalls).toEqual([
      "cloudwatch put-metric-data --region us-west-2 --namespace Alcove/Relay --metric-data " +
        "MetricName=publisher_heartbeat,Value=1,Unit=Count",
    ]);
  });

  it("publishes each count's rise since the last publish, and only the counts that rose", () => {
    const host = fixtureHost();
    host.write(counters(START, { tokenless_enrollments: 5 }));
    host.run();
    host.write(
      counters(START, { tokenless_enrollments: 12, rate_limit_refusals: 3 }),
    );
    const run = host.run();
    expect(run.status, run.stderr).toBe(0);
    expect(run.awsCalls).toEqual([
      "cloudwatch put-metric-data --region us-west-2 --namespace Alcove/Relay --metric-data " +
        "MetricName=tokenless_enrollments,Value=7,Unit=Count " +
        "MetricName=rate_limit_refusals,Value=3,Unit=Count",
    ]);
    expect(run.stderr).toContain(
      "published tokenless_enrollments=7 rate_limit_refusals=3",
    );
  });

  it("starts no aws process on a run where no count rose", () => {
    const host = fixtureHost();
    host.write(counters(START, { tokenless_enrollments: 5 }));
    host.run();
    host.write(counters(START, { tokenless_enrollments: 9 }));
    host.run();
    const run = host.run();
    expect(run.status).toBe(0);
    expect(run.awsCalls).toEqual([]);
    expect(run.stderr).toBe("");
  });

  it("counts from 0 after the registrar restarted", () => {
    const host = fixtureHost();
    host.write(counters(START, { tokenless_enrollments: 40 }));
    host.run();
    host.write(
      counters("2026-10-15T13:00:00Z", {
        tokenless_enrollments: 2,
        tokenless_ceiling_refusals: 1,
      }),
    );
    const run = host.run();
    expect(run.status, run.stderr).toBe(0);
    expect(run.awsCalls).toHaveLength(1);
    expect(run.awsCalls[0]).toContain(
      "MetricName=tokenless_enrollments,Value=2,Unit=Count",
    );
    expect(run.awsCalls[0]).toContain(
      "MetricName=tokenless_ceiling_refusals,Value=1,Unit=Count",
    );
  });

  it("records a restart with no counts yet, so the next rise is measured from it", () => {
    const host = fixtureHost();
    host.write(counters(START, { tokenless_enrollments: 40 }));
    host.run();
    const restarted = "2026-10-15T13:00:00Z";
    host.write(counters(restarted, {}));
    expect(host.run().awsCalls).toEqual([]);
    host.write(counters(restarted, { tokenless_enrollments: 3 }));
    const run = host.run();
    expect(run.awsCalls).toHaveLength(1);
    expect(run.awsCalls[0]).toContain(
      "MetricName=tokenless_enrollments,Value=3,Unit=Count",
    );
  });

  it("publishes the same rise again after a failed publish", () => {
    const host = fixtureHost();
    host.write(counters(START, {}));
    host.run();
    host.write(counters(START, { client_cap_refusals: 4 }));
    host.awsFails(true);
    const failed = host.run();
    expect(failed.status).not.toBe(0);
    expect(failed.stderr).toContain("the next run publishes it again");
    host.awsFails(false);
    const retried = host.run();
    expect(retried.status).toBe(0);
    expect(retried.awsCalls).toHaveLength(1);
    expect(retried.awsCalls[0]).toContain(
      "MetricName=client_cap_refusals,Value=4,Unit=Count",
    );
  });

  it.each([
    ["a count that is not a number", (text) => text.replace("=0\n", "=x\n")],
    [
      "a missing count",
      (text) => text.replace(/^client_cap_refusals=.*\n/m, ""),
    ],
    ["a repeated count", (text) => `${text}tokenless_enrollments=1\n`],
    ["a malformed start", (text) => text.replace(START, "yesterday")],
  ])("refuses %s, naming the file and publishing nothing", (_, spoil) => {
    const host = fixtureHost();
    host.write(counters(START, {}));
    host.run();
    host.write(spoil(counters(START, { tokenless_enrollments: 3 })));
    const run = host.run();
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("registrar-counters has");
    expect(run.awsCalls).toEqual([]);
  });

  it("refuses to run without a region, naming the setting", () => {
    const host = fixtureHost({ region: "" });
    host.write(counters(START, {}));
    const run = host.run();
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("ALCOVE_RELAY_METRICS_REGION is unset");
  });

  describe("--heartbeat, install.sh's test publish", () => {
    it("publishes one heartbeat and records nothing", () => {
      const host = fixtureHost();
      host.write(counters(START, { tokenless_enrollments: 5 }));
      const run = host.run({ args: ["--heartbeat"] });
      expect(run.status, run.stderr).toBe(0);
      expect(run.awsCalls).toEqual([
        "cloudwatch put-metric-data --region us-west-2 --namespace Alcove/Relay --metric-data " +
          "MetricName=publisher_heartbeat,Value=1,Unit=Count",
      ]);
      expect(existsSync(host.stateFile)).toBe(false);
    });

    it("fails naming the missing aws command", () => {
      const host = fixtureHost();
      const run = host.run({ args: ["--heartbeat"], withoutAws: true });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("no aws command on PATH");
    });

    it("fails where CloudWatch refuses the publish", () => {
      const host = fixtureHost();
      host.awsFails(true);
      const run = host.run({ args: ["--heartbeat"] });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("refused or did not answer a test publish");
    });

    it("is run by install.sh, which stops on its failure before enabling the timer", () => {
      const install = read("infra/relay/install.sh");
      const testPublish = install.indexOf(
        '"$LIBEXEC/aws/publish-metrics.sh" --heartbeat \\\n    || die ',
      );
      expect(testPublish).toBeGreaterThan(-1);
      expect(testPublish).toBeLessThan(
        install.indexOf("systemctl enable --now alcove-relay-metrics.timer"),
      );
    });
  });

  describe("the relays' pause at the daily traffic budget", () => {
    const call = (value) =>
      "cloudwatch put-metric-data --region us-west-2 --namespace Alcove/Relay --metric-data " +
      `MetricName=relays_paused,Value=${value},Unit=Count`;

    it("is published once when it begins and once when it ends", () => {
      const host = fixtureHost();
      expect(host.run().awsCalls).toEqual([]);
      host.pause(true);
      const began = host.run();
      expect(began.status, began.stderr).toBe(0);
      expect(began.awsCalls).toEqual([call(1)]);
      expect(began.stderr).toContain("published relays_paused=1");
      expect(host.run().awsCalls).toEqual([]);
      host.pause(false);
      expect(host.run().awsCalls).toEqual([call(0)]);
      expect(host.run().awsCalls).toEqual([]);
    });

    it("is published again by the next run after a failed publish", () => {
      const host = fixtureHost();
      host.pause(true);
      host.awsFails(true);
      const failed = host.run();
      expect(failed.status).toBe(1);
      expect(failed.stderr).toContain(
        "the publish of relays_paused=1; the next run publishes it again",
      );
      host.awsFails(false);
      expect(host.run().awsCalls).toEqual([call(1)]);
    });

    it("goes in a call of its own, before the counts", () => {
      const host = fixtureHost();
      host.write(counters(START, {}));
      host.run();
      host.write(counters(START, { busy_refusals: 1 }));
      host.pause(true);
      expect(host.run().awsCalls).toEqual([
        call(1),
        "cloudwatch put-metric-data --region us-west-2 --namespace Alcove/Relay --metric-data " +
          "MetricName=busy_refusals,Value=1,Unit=Count",
      ]);
    });

    it("reads the pause file relay_budget.py writes", () => {
      const file = /^PAUSED_FILE = ROOT \+ "([^"]+)"$/m.exec(
        read("infra/relay/relay_budget.py"),
      )[1];
      for (const script of ["aws/publish-metrics.sh", "render-config.sh"]) {
        expect(read(`infra/relay/${script}`)).toContain(
          `PAUSED_FILE="\${ALCOVE_RELAY_BUDGET_ROOT:-}${file}"\n`,
        );
      }
    });

    // One datapoint at each change is all the alarm gets, so one must be enough
    // to change its state, and none must leave it alone.
    it("sets and clears its alarm on one datapoint, notifying of both", () => {
      const alarm = read("infra/relay-cloud/alarms.tf").match(
        /^resource "aws_cloudwatch_metric_alarm" "relays_paused" \{\n([\s\S]*?)^\}/m,
      )[1];
      const argument = (name) =>
        new RegExp(`^  ${name}\\s*= (.*)$`, "m").exec(alarm)[1];
      expect(argument("alarm_name")).toBe('"alcove-relay-relays-paused"');
      expect(argument("evaluation_periods")).toBe("1");
      expect(argument("datapoints_to_alarm")).toBe("1");
      expect(argument("comparison_operator")).toBe('"GreaterThanThreshold"');
      expect(argument("threshold")).toBe("0");
      expect(argument("treat_missing_data")).toBe('"ignore"');
      expect(argument("ok_actions")).toBe(argument("alarm_actions"));
    });
  });

  describe("coturn's open allocations", () => {
    const call = (datum) =>
      "cloudwatch put-metric-data --region us-west-2 --namespace Alcove/Relay --metric-data " +
      `MetricName=${datum},Unit=Count`;

    it("are published as one sum by each run that reads any, in a call before the counts'", () => {
      const host = fixtureHost();
      host.write(counters(START, {}));
      host.run();
      host.write(counters(START, { busy_refusals: 1 }));
      host.writeTurnMetrics(
        turnMetrics(["UDP", "udp", 20], ["TCP", "tcp", 18]),
      );
      const run = host.run();
      expect(run.status, run.stderr).toBe(0);
      expect(run.awsCalls).toEqual([
        call("open_allocations,Value=38"),
        call("busy_refusals,Value=1"),
      ]);
      expect(run.stderr).toContain("published open_allocations=38");
      expect(host.run().awsCalls).toEqual([call("open_allocations,Value=38")]);
    });

    it.each([
      ["none has been opened", turnMetrics()],
      ["every one has closed", turnMetrics(["UDP", "udp", 0])],
    ])("start no aws process where %s", (_, text) => {
      const host = fixtureHost();
      host.write(counters(START, {}));
      host.run();
      host.writeTurnMetrics(text);
      const run = host.run();
      expect(run.awsCalls).toEqual([]);
      expect(run.stderr).toBe("");
    });

    it.each([
      ["does not answer", (host) => host.stopTurn()],
      [
        "answers without the count",
        (host) => host.writeTurnMetrics("turn_packet_processed 5\n"),
      ],
    ])(
      "withhold the heartbeat, and not the counts, where coturn %s",
      (_, breakTurn) => {
        const host = fixtureHost();
        host.write(counters(START, {}));
        host.run();
        host.heartbeatYesterday();
        host.write(counters(START, { busy_refusals: 1 }));
        breakTurn(host);
        const run = host.run();
        expect(run.status, run.stderr).toBe(0);
        expect(run.awsCalls).toEqual([call("busy_refusals,Value=1")]);
        expect(run.stderr).toContain(
          "could not read coturn's open allocations",
        );
        host.writeTurnMetrics(turnMetrics());
        expect(host.run().awsCalls).toEqual([
          call("publisher_heartbeat,Value=1"),
        ]);
      },
    );

    it("are not read, and the heartbeat follows, where coturn is switched off", () => {
      const host = fixtureHost();
      host.write(counters(START, {}));
      host.stopTurn();
      host.unitState("alcove-relay.service", "disabled");
      const run = host.run();
      expect(run.awsCalls).toEqual([call("publisher_heartbeat,Value=1")]);
      expect(run.stderr).not.toContain("open allocations");
    });

    it("are read where turnserver.conf.tmpl has coturn answer", () => {
      const template = read("infra/relay/turnserver.conf.tmpl");
      const value = (name) =>
        new RegExp(`^${name}=(.*)$`, "m").exec(template)[1];
      expect(template).toMatch(/^prometheus$/m);
      expect(read("infra/relay/aws/publish-metrics.sh")).toContain(
        `TURN_METRICS_URL=http://${value("prometheus-address")}:${value("prometheus-port")}/metrics\n`,
      );
    });

    it("alarm at the configured total quota, over a period no shorter than two runs", () => {
      const alarm = read("infra/relay-cloud/alarms.tf").match(
        /^resource "aws_cloudwatch_metric_alarm" "relay_full" \{\n([\s\S]*?)^\}/m,
      )[1];
      const argument = (name) =>
        new RegExp(`^  ${name}\\s*= (.*)$`, "m").exec(alarm)[1];
      expect(argument("alarm_name")).toBe('"alcove-relay-full"');
      expect(argument("statistic")).toBe('"Maximum"');
      expect(argument("comparison_operator")).toBe(
        '"GreaterThanOrEqualToThreshold"',
      );
      expect(argument("threshold")).toBe("var.relay_total_quota");
      expect(argument("treat_missing_data")).toBe('"notBreaching"');
      const { times } = publishTimes();
      const interval = Math.min(
        ...times.slice(1).map((time, i) => time - times[i]),
      );
      expect(Number(argument("period")) / 60).toBeGreaterThanOrEqual(
        2 * interval,
      );
    });
  });

  describe("the days left on the certificates this host serves", () => {
    const call = (...values) =>
      "cloudwatch put-metric-data --region us-west-2 --namespace Alcove/Relay --metric-data " +
      values
        .map(([name, value]) => `MetricName=${name},Value=${value},Unit=Count`)
        .join(" ");
    const heartbeat = call(["publisher_heartbeat", 1]);

    // Serves the certificate made for the server name a client asks for, and
    // refuses any other name; in a process of its own, since run() blocks this
    // one. Prints its port.
    const SERVER = `
      const { readFileSync } = require("node:fs");
      const tls = require("node:tls");
      const contexts = Object.fromEntries(
        process.argv.slice(1).map((pair) => {
          const [name, path] = pair.split("=");
          const pem = readFileSync(path);
          return [name, tls.createSecureContext({ key: pem, cert: pem })];
        }),
      );
      const server = tls.createServer({
        SNICallback: (name, done) =>
          contexts[name] ? done(null, contexts[name]) : done(new Error(name)),
      });
      server.on("tlsClientError", () => {});
      server.on("secureConnection", (socket) => socket.on("error", () => {}));
      server.listen(0, "127.0.0.1", () => console.log(server.address().port));
    `;
    const servers = [];
    const ports = {};
    let certificates;

    const serve = (routes) =>
      new Promise((done, fail) => {
        const child = spawn(
          process.execPath,
          [
            "-e",
            SERVER,
            ...Object.entries(routes).map(
              ([name, days]) => `${name}=${join(certificates, `${days}.pem`)}`,
            ),
          ],
          { stdio: ["ignore", "pipe", "inherit"] },
        );
        servers.push(child);
        child.on("error", fail);
        child.on("exit", () => fail(new Error("the TLS server exited")));
        child.stdout.once("data", (text) => done(Number(text)));
      });

    beforeAll(async () => {
      certificates = mkdtempSync(join(tmpdir(), "relay-metrics-tls-"));
      const openssl = (...args) => {
        const made = spawnSync("openssl", args, { encoding: "utf8" });
        expect(made.status, made.stderr).toBe(0);
        return made.stdout;
      };
      const key = join(certificates, "key.pem");
      const first = join(certificates, "first.pem");
      openssl(
        ...["req", "-x509", "-newkey", "rsa:2048", "-nodes"],
        ...["-subj", "/CN=example.org", "-keyout", key, "-out", first],
      );
      const save = (name, certificate) =>
        writeFileSync(
          join(certificates, `${name}.pem`),
          readFileSync(key, "utf8") + certificate,
        );
      for (const days of [11, 41, 61]) {
        save(
          days,
          openssl("x509", "-in", first, "-signkey", key, "-days", `${days}`),
        );
      }
      // Not every openssl takes a lifetime of 0 days or fewer, so `ca` is
      // given the two dates of the expired certificate.
      const request = join(certificates, "request.csr");
      openssl(
        ...["req", "-new", "-key", key],
        ...["-subj", "/CN=example.org", "-out", request],
      );
      const config = join(certificates, "ca.cnf");
      writeFileSync(
        config,
        [
          "[ca]",
          "default_ca = test_ca",
          "[test_ca]",
          `database = ${join(certificates, "index.txt")}`,
          `serial = ${join(certificates, "serial")}`,
          `new_certs_dir = ${certificates}`,
          "default_md = sha256",
          "policy = any_name",
          "[any_name]",
          "commonName = supplied",
          "",
        ].join("\n"),
      );
      writeFileSync(join(certificates, "index.txt"), "");
      writeFileSync(join(certificates, "serial"), "01\n");
      // YYMMDDHHMMSSZ, `ms` from now.
      const date = (ms) =>
        `${new Date(Date.now() + ms).toISOString().replace(/\D/g, "").slice(2, 14)}Z`;
      const expired = join(certificates, "expired.crt");
      openssl(
        ...["ca", "-batch", "-selfsign", "-notext", "-config", config],
        ...["-keyfile", key, "-in", request, "-out", expired],
        ...["-startdate", date(-2 * 86_400_000), "-enddate", date(-60_000)],
      );
      save(0, readFileSync(expired, "utf8"));
      ports.front = await serve({ "relay.example.org": 61 });
      ports.registrar = await serve({ "registrar.example.org": 61 });
      ports.olderRegistrar = await serve({ "registrar.example.org": 11 });
      ports.broker = await serve({ "signal.example.org": 41 });
      ports.expiredBroker = await serve({ "signal.example.org": 0 });
    });

    afterAll(() => {
      for (const child of servers) {
        child.removeAllListeners("exit");
        child.kill();
      }
      rmSync(certificates, { recursive: true, force: true });
    });

    const at = (port) => `127.0.0.1:${port}`;
    // Nothing listens on port 1.
    const NOWHERE = at(1);

    it("are published once a day, both in one call, before the heartbeat", () => {
      const host = fixtureHost();
      host.write(counters(START, {}));
      host.readCertificates({
        relay: at(ports.front),
        registrarPort: ports.registrar,
        broker: at(ports.broker),
      });
      const run = host.run();
      expect(run.status, run.stderr).toBe(0);
      expect(run.awsCalls).toEqual([
        call(
          ["relay_certificate_days_left", 60],
          ["broker_certificate_days_left", 40],
        ),
        heartbeat,
      ]);
      expect(run.stderr).toContain(
        "published relay_certificate_days_left=60 broker_certificate_days_left=40",
      );
      expect(host.run().awsCalls).toEqual([]);
      writeFileSync(
        host.certificatesFile,
        readFileSync(host.certificatesFile, "utf8").replaceAll(
          "2026-10-15",
          "2026-10-14",
        ),
      );
      expect(host.run().awsCalls).toHaveLength(1);
    });

    it.each([
      ["on one line", " "],
      ["over several lines", "\n"],
    ])("are asked for under the first name of a list %s", (_label, space) => {
      const host = fixtureHost();
      host.readCertificates({
        relay: at(ports.front),
        registrarPort: ports.olderRegistrar,
        broker: at(ports.broker),
        registrarNames: `${space}registrar.example.org${space}registrar.example.net`,
        brokerNames: `${space}signal.example.org${space}signal.example.net`,
      });
      expect(host.run().awsCalls).toEqual([
        call(
          ["relay_certificate_days_left", 10],
          ["broker_certificate_days_left", 40],
        ),
      ]);
    });

    it("are the registrar's where it still serves an older certificate than the front", () => {
      const host = fixtureHost();
      host.readCertificates({
        relay: at(ports.front),
        registrarPort: ports.olderRegistrar,
      });
      expect(host.run().awsCalls).toEqual([
        call(["relay_certificate_days_left", 10]),
      ]);
    });

    it("are below 0 once the certificate has expired", () => {
      const host = fixtureHost();
      host.readCertificates({
        relay: at(ports.front),
        broker: at(ports.expiredBroker),
      });
      expect(host.run().awsCalls).toEqual([
        call(
          ["relay_certificate_days_left", 60],
          ["broker_certificate_days_left", -1],
        ),
      ]);
    });

    it("are the relay's alone on a host with no broker, and the heartbeat follows", () => {
      const host = fixtureHost();
      host.write(counters(START, {}));
      host.readCertificates({ relay: at(ports.front) });
      const run = host.run();
      expect(run.awsCalls).toEqual([
        call(["relay_certificate_days_left", 60]),
        heartbeat,
      ]);
      expect(run.stderr).not.toContain("broker");
    });

    it("withhold the heartbeat while one cannot be read, and hold up neither the other nor the counts", () => {
      const host = fixtureHost();
      host.write(counters(START, {}));
      host.run();
      host.heartbeatYesterday();
      host.write(counters(START, { busy_refusals: 2 }));
      host.readCertificates({ relay: at(ports.front), broker: NOWHERE });
      const run = host.run();
      expect(run.status, run.stderr).toBe(0);
      expect(run.awsCalls).toEqual([
        call(["relay_certificate_days_left", 60]),
        call(["busy_refusals", 2]),
      ]);
      expect(run.stderr).toContain(
        `could not read a certificate for signal.example.org at ${NOWHERE}, so the day's heartbeat is not published until a run can`,
      );
      // The front is up again: only what was withheld is published.
      host.readCertificates({
        relay: at(ports.front),
        broker: at(ports.broker),
      });
      writeFileSync(
        host.certificatesFile,
        "relay_certificate_days_left=2026-10-15\n",
      );
      expect(host.run().awsCalls).toEqual([
        call(["broker_certificate_days_left", 40]),
        heartbeat,
      ]);
      expect(host.run().awsCalls).toEqual([]);
    });

    it("are the lowest of those read while one address does not answer, once that day, with the heartbeat withheld", () => {
      const host = fixtureHost();
      host.write(counters(START, {}));
      host.readCertificates({ relay: at(ports.front), registrarPort: 1 });
      const run = host.run();
      expect(run.status, run.stderr).toBe(0);
      expect(run.awsCalls).toEqual([call(["relay_certificate_days_left", 60])]);
      expect(run.stderr).toContain(
        `could not read a certificate for registrar.example.org at ${NOWHERE}, so the day's heartbeat is not published until a run can`,
      );
      const again = host.run();
      expect(again.awsCalls).toEqual([]);
      expect(again.stderr).toContain("registrar.example.org");
    });

    it("keep the record of a partial reading when another certificate is published", () => {
      const host = fixtureHost();
      host.readCertificates({
        relay: at(ports.front),
        registrarPort: 1,
        broker: NOWHERE,
      });
      expect(host.run().awsCalls).toEqual([
        call(["relay_certificate_days_left", 60]),
      ]);
      host.useBrokerAddress(at(ports.broker));
      expect(host.run().awsCalls).toEqual([
        call(["broker_certificate_days_left", 40]),
      ]);
      expect(host.run().awsCalls).toEqual([]);
    });

    it("are published in full, with the heartbeat, once the unread service answers", () => {
      const host = fixtureHost();
      host.write(counters(START, {}));
      host.readCertificates({ relay: at(ports.front), registrarPort: 1 });
      host.run();
      host.useRegistrarPort(ports.olderRegistrar);
      expect(host.run().awsCalls).toEqual([
        call(["relay_certificate_days_left", 10]),
        heartbeat,
      ]);
      expect(host.run().awsCalls).toEqual([]);
    });

    it.each([
      ["disabled", "inactive"],
      ["disabled", "failed"],
      ["masked", "inactive"],
      ["masked-runtime", "inactive"],
    ])(
      "leave out a registrar that is %s and %s, and the heartbeat follows",
      (state, active) => {
        const host = fixtureHost();
        host.write(counters(START, {}));
        host.readCertificates({ relay: at(ports.front), registrarPort: 1 });
        host.unitState("alcove-relay-registrar.service", state, active);
        const run = host.run();
        expect(run.awsCalls).toEqual([
          call(["relay_certificate_days_left", 60]),
          heartbeat,
        ]);
        expect(run.stderr).not.toContain("registrar.example.org");
      },
    );

    it("leave out a front and a broker's front that are disabled, and the heartbeat follows", () => {
      const host = fixtureHost();
      host.write(counters(START, {}));
      host.readCertificates({ relay: NOWHERE, broker: NOWHERE });
      host.unitState("alcove-relay-front.service", "disabled");
      host.unitState("alcove-broker-tls.service", "disabled");
      const run = host.run();
      expect(run.status, run.stderr).toBe(0);
      expect(run.awsCalls).toEqual([heartbeat]);
      expect(run.stderr).not.toContain("could not read");
      // Neither is recorded as published, so one switched on again is read.
      host.unitState("alcove-broker-tls.service", "enabled");
      host.useBrokerAddress(at(ports.broker));
      expect(host.run().awsCalls).toEqual([
        call(["broker_certificate_days_left", 40]),
      ]);
    });

    it.each([
      ["is still running", "active"],
      ["is starting again", "activating"],
      ["has no running state answered for it", ""],
    ])("read a disabled registrar that %s", (_, active) => {
      const host = fixtureHost();
      host.readCertificates({
        relay: at(ports.front),
        registrarPort: ports.olderRegistrar,
      });
      host.unitState("alcove-relay-registrar.service", "disabled", active);
      expect(host.run().awsCalls).toEqual([
        call(["relay_certificate_days_left", 10]),
      ]);
    });

    it.each([
      ["gives no answer", ["exit 1"]],
      ["does not know the unit", ["echo not-found", "exit 4"]],
    ])("read a service where systemctl %s", (_, lines) => {
      const host = fixtureHost();
      host.write(counters(START, {}));
      host.readCertificates({ relay: NOWHERE });
      host.useSystemctl(lines);
      const run = host.run();
      expect(run.awsCalls).toEqual([]);
      expect(run.stderr).toContain("could not read a certificate");
    });

    // The states are systemd's words, so they are asked of systemd itself,
    // offline against a root of this test's own.
    it.skipIf(!existsSync("/usr/bin/systemctl"))(
      "leave out a registrar systemd itself reports disabled or masked",
      () => {
        const root = mkdtempSync(join(tmpdir(), "relay-metrics-units-"));
        tmpDirs.push(root);
        // Under usr/lib, as mask links over a unit from etc.
        const units = join(root, "usr/lib/systemd/system");
        mkdirSync(units, { recursive: true });
        for (const unit of [
          "alcove-relay-front.service",
          "alcove-relay-registrar.service",
        ]) {
          writeFileSync(
            join(units, unit),
            "[Service]\nExecStart=/bin/true\n[Install]\nWantedBy=multi-user.target\n",
          );
        }
        const systemctl = (...args) =>
          spawnSync("/usr/bin/systemctl", [`--root=${root}`, ...args], {
            encoding: "utf8",
          });
        const enabled = systemctl("enable", "alcove-relay-front.service");
        expect(enabled.status, enabled.stderr).toBe(0);
        const host = fixtureHost();
        // No unit runs in the offline root, so is-active is answered here.
        host.useSystemctl([
          `[ "$1" != is-active ] || { echo inactive; exit 3; }`,
          `exec /usr/bin/systemctl '--root=${root}' "$@"`,
        ]);
        const readNow = () => {
          host.readCertificates({ relay: at(ports.front), registrarPort: 1 });
          return host.run().stderr;
        };
        expect(
          systemctl("enable", "alcove-relay-registrar.service").status,
        ).toBe(0);
        expect(readNow()).toContain("registrar.example.org");
        for (const verb of ["disable", "mask"]) {
          expect(systemctl(verb, "alcove-relay-registrar.service").status).toBe(
            0,
          );
          const stderr = readNow();
          expect(stderr, verb).not.toContain("registrar.example.org");
          expect(stderr, verb).toContain(
            "published relay_certificate_days_left",
          );
        }
      },
    );

    // The host's own systemd is asked, of a unit it has not started.
    it.skipIf(
      !existsSync("/usr/bin/systemctl") || !existsSync("/run/systemd/system"),
    )(
      "leave out a disabled registrar where systemd itself reports a unit stopped",
      () => {
        const stopped = "emergency.service";
        const asked = spawnSync("/usr/bin/systemctl", ["is-active", stopped], {
          encoding: "utf8",
        });
        expect(asked.stdout.trim(), asked.stderr).toBe("inactive");
        const host = fixtureHost();
        host.useSystemctl([
          `[ "$2" = alcove-relay-registrar.service ] || { echo enabled; exit 0; }`,
          `[ "$1" != is-enabled ] || { echo disabled; exit 1; }`,
          `exec /usr/bin/systemctl "$1" ${stopped}`,
        ]);
        host.readCertificates({ relay: at(ports.front), registrarPort: 1 });
        const stderr = host.run().stderr;
        expect(stderr).not.toContain("registrar.example.org");
        expect(stderr).toContain("published relay_certificate_days_left");
      },
    );

    it("are published again by the next run after a failed publish", () => {
      const host = fixtureHost();
      host.readCertificates({ relay: at(ports.front) });
      host.awsFails(true);
      const failed = host.run();
      expect(failed.status).toBe(1);
      expect(failed.stderr).toContain(
        "the publish of relay_certificate_days_left=60; the next run publishes it again",
      );
      host.awsFails(false);
      expect(host.run().awsCalls).toEqual([
        call(["relay_certificate_days_left", 60]),
      ]);
    });

    it("are read where the two fronts listen", () => {
      const script = read("infra/relay/aws/publish-metrics.sh");
      for (const [variable, template] of [
        ["ALCOVE_RELAY_CERTIFICATE_ADDRESS", "infra/relay/front.conf.tmpl"],
        ["ALCOVE_BROKER_CERTIFICATE_ADDRESS", "infra/broker/nginx.conf.tmpl"],
      ]) {
        const port = new RegExp(
          `\\$\\{${variable}:-127\\.0\\.0\\.1:(\\d+)\\}`,
        ).exec(script)[1];
        expect(read(template)).toMatch(new RegExp(`^ *listen ${port};$`, "m"));
      }
    });

    // A renewal has to have failed for days before the alarm fires, and the
    // owner needs time left once it has.
    it("alarm on one datapoint, at least a week after both renewals start and two weeks before expiry", () => {
      const alarm = read("infra/relay-cloud/alarms.tf").match(
        /^resource "aws_cloudwatch_metric_alarm" "certificate_expiry" \{\n([\s\S]*?)^\}/m,
      )[1];
      const argument = (name) =>
        new RegExp(`^  ${name}\\s*= (.*)$`, "m").exec(alarm)[1];
      expect(argument("statistic")).toBe('"Minimum"');
      expect(argument("evaluation_periods")).toBe("1");
      expect(argument("datapoints_to_alarm")).toBe("1");
      expect(argument("comparison_operator")).toBe('"LessThanThreshold"');
      expect(argument("treat_missing_data")).toBe('"ignore"');
      const threshold = Number(argument("threshold"));
      expect(threshold).toBeGreaterThanOrEqual(14);
      const leads = [
        /^RENEW_WINDOW=(\d+)$/m.exec(read("infra/relay/certs/renew.sh"))[1],
        /^DAYS="\$\{ALCOVE_BROKER_RENEW_DAYS:-(\d+)\}"$/m.exec(
          read("infra/broker/renew.sh"),
        )[1],
      ];
      for (const lead of leads) {
        expect(Number(lead) - threshold).toBeGreaterThanOrEqual(7);
      }
      expect(read("infra/relay/README.md")).toContain(
        `| fires below ${threshold} |`,
      );
    });
  });

  it("publishes exactly the counts the registrar writes", () => {
    expect(COUNTS).toContain("client_cap_refusals");
    expect(COUNTS).toContain("tokenless_ceiling_refusals");
    const declared = read("infra/relay/aws/publish-metrics.sh").match(
      /^COUNTS=\(([^)]*)\)/m,
    );
    expect(declared, "publish-metrics.sh declares COUNTS").not.toBeNull();
    expect(sortedNames(declared[1].trim().split(/\s+/))).toEqual(
      sortedNames(COUNTS),
    );
  });

  it("publishes exactly the counts the WebSocket relay writes", () => {
    expect(WEBSOCKET_COUNTS).toContain("websocket_pairing_cap_refusals");
    const declared = read("infra/relay/aws/publish-metrics.sh").match(
      /^WEBSOCKET_COUNTS=\(([^)]*)\)/m,
    );
    expect(
      declared,
      "publish-metrics.sh declares WEBSOCKET_COUNTS",
    ).not.toBeNull();
    expect(sortedNames(declared[1].trim().split(/\s+/))).toEqual(
      sortedNames(WEBSOCKET_COUNTS),
    );
  });

  it("is alarmed on exactly the counts the registrar and the WebSocket relay write and the relays' pause, the open allocations and the certificates' days left, in the README and the relay root", () => {
    const written = sortedNames([
      ...COUNTS,
      ...WEBSOCKET_COUNTS,
      "relays_paused",
      "open_allocations",
      ...CERTIFICATE_METRICS,
    ]);
    expect(sortedNames(alarmedCounts("infra/relay/README.md"))).toEqual(
      written,
    );
    expect(sortedNames(declaredAlarmCounts())).toEqual(written);
  });

  describe("the WebSocket relay's counts", () => {
    const LATER = "2026-10-15T13:00:00Z";

    it("records the first counts it reads and publishes none of them", () => {
      const host = fixtureHost();
      host.write(counters(START, {}));
      host.writeWebsocket(
        websocketCounters(START, { websocket_pairing_cap_refusals: 9 }),
      );
      const run = host.run();
      expect(run.status, run.stderr).toBe(0);
      expect(run.awsCalls).toEqual([
        "cloudwatch put-metric-data --region us-west-2 --namespace Alcove/Relay --metric-data " +
          "MetricName=publisher_heartbeat,Value=1,Unit=Count",
      ]);
      expect(readFileSync(host.websocketStateFile, "utf8")).toContain(
        "websocket_pairing_cap_refusals=9\n",
      );
    });

    it("publishes each count's rise in the same call as the registrar's", () => {
      const host = fixtureHost();
      host.write(counters(START, {}));
      host.writeWebsocket(websocketCounters(START, {}));
      host.run();
      host.write(counters(START, { busy_refusals: 1 }));
      host.writeWebsocket(
        websocketCounters(START, {
          websocket_pairing_cap_refusals: 4,
          websocket_upgrade_cap_refusals: 2,
        }),
      );
      const run = host.run();
      expect(run.status, run.stderr).toBe(0);
      expect(run.awsCalls).toEqual([
        "cloudwatch put-metric-data --region us-west-2 --namespace Alcove/Relay --metric-data " +
          "MetricName=busy_refusals,Value=1,Unit=Count " +
          "MetricName=websocket_pairing_cap_refusals,Value=4,Unit=Count " +
          "MetricName=websocket_upgrade_cap_refusals,Value=2,Unit=Count",
      ]);
      expect(host.run().awsCalls).toEqual([]);
    });

    it("counts from 0 after the relay restarted, and records a restart with no counts yet", () => {
      const host = fixtureHost();
      host.write(counters(START, {}));
      host.writeWebsocket(
        websocketCounters(START, { websocket_upgrade_cap_refusals: 30 }),
      );
      host.run();
      host.writeWebsocket(websocketCounters(LATER, {}));
      expect(host.run().awsCalls).toEqual([]);
      host.writeWebsocket(
        websocketCounters(LATER, { websocket_upgrade_cap_refusals: 3 }),
      );
      const run = host.run();
      expect(run.awsCalls).toEqual([
        "cloudwatch put-metric-data --region us-west-2 --namespace Alcove/Relay --metric-data " +
          "MetricName=websocket_upgrade_cap_refusals,Value=3,Unit=Count",
      ]);
    });

    it("publishes the registrar's rise past a relay file lacking a count, names the file and the count, and takes the count afresh once it appears", () => {
      const host = fixtureHost();
      const older = ["websocket_pairing_cap_refusals"];
      host.write(counters(START, {}));
      host.writeWebsocket(websocketCounters(START, {}, older));
      host.run();
      host.write(counters(START, { rate_limit_refusals: 2 }));
      host.writeWebsocket(
        websocketCounters(START, { websocket_pairing_cap_refusals: 1 }, older),
      );
      const stale = host.run();
      expect(stale.status, stale.stderr).toBe(0);
      expect(stale.stderr).toContain(
        "websocket-counters has no single websocket_upgrade_cap_refusals line holding a whole number, so that count is not published",
      );
      expect(stale.awsCalls).toEqual([
        "cloudwatch put-metric-data --region us-west-2 --namespace Alcove/Relay --metric-data " +
          "MetricName=rate_limit_refusals,Value=2,Unit=Count " +
          "MetricName=websocket_pairing_cap_refusals,Value=1,Unit=Count",
      ]);

      host.writeWebsocket(
        websocketCounters(START, {
          websocket_pairing_cap_refusals: 1,
          websocket_upgrade_cap_refusals: 7,
        }),
      );
      const appeared = host.run();
      expect(appeared.status, appeared.stderr).toBe(0);
      expect(appeared.awsCalls).toEqual([]);
      host.writeWebsocket(
        websocketCounters(START, {
          websocket_pairing_cap_refusals: 1,
          websocket_upgrade_cap_refusals: 9,
        }),
      );
      expect(host.run().awsCalls).toEqual([
        "cloudwatch put-metric-data --region us-west-2 --namespace Alcove/Relay --metric-data " +
          "MetricName=websocket_upgrade_cap_refusals,Value=2,Unit=Count",
      ]);
    });

    it.each([
      ["a malformed start", (text) => text.replace(START, "yesterday")],
      ["a count that is not a number", (text) => text.replace("=0\n", "=x\n")],
      [
        "a repeated count",
        (text) => `${text}websocket_pairing_cap_refusals=1\n`,
      ],
    ])(
      "publishes the registrar's rise past a relay file with %s",
      (_, spoil) => {
        const host = fixtureHost();
        host.write(counters(START, {}));
        host.writeWebsocket(websocketCounters(START, {}));
        host.run();
        host.write(counters(START, { client_cap_refusals: 5 }));
        host.writeWebsocket(spoil(websocketCounters(START, {})));
        const run = host.run();
        expect(run.status, run.stderr).toBe(0);
        expect(run.stderr).toContain("websocket-counters has no single");
        expect(run.awsCalls).toEqual([
          "cloudwatch put-metric-data --region us-west-2 --namespace Alcove/Relay --metric-data " +
            "MetricName=client_cap_refusals,Value=5,Unit=Count",
        ]);
      },
    );

    it.skipIf(process.getuid?.() === 0)(
      "publishes the registrar's rise past a relay file it cannot read, and names the file",
      () => {
        const host = fixtureHost();
        host.write(counters(START, {}));
        host.writeWebsocket(websocketCounters(START, {}));
        host.run();
        host.write(counters(START, { client_cap_refusals: 5 }));
        host.writeWebsocket(websocketCounters(START, {}));
        host.makeWebsocketUnreadable();
        const run = host.run();
        expect(run.status, run.stderr).toBe(0);
        expect(run.stderr).toContain(
          "websocket-counters could not be read, so none of its counts are published",
        );
        expect(run.awsCalls).toEqual([
          "cloudwatch put-metric-data --region us-west-2 --namespace Alcove/Relay --metric-data " +
            "MetricName=client_cap_refusals,Value=5,Unit=Count",
        ]);
      },
    );

    it("takes the relay's counts afresh where their record is missing or malformed", () => {
      const host = fixtureHost();
      host.write(counters(START, {}));
      host.run();
      host.writeWebsocket(
        websocketCounters(START, { websocket_pairing_cap_refusals: 6 }),
      );
      expect(host.run().awsCalls).toEqual([]);
      writeFileSync(host.websocketStateFile, "not a record\n");
      host.writeWebsocket(
        websocketCounters(START, { websocket_pairing_cap_refusals: 8 }),
      );
      const run = host.run();
      expect(run.status, run.stderr).toBe(0);
      expect(run.awsCalls).toEqual([]);
      host.writeWebsocket(
        websocketCounters(START, { websocket_pairing_cap_refusals: 11 }),
      );
      expect(host.run().awsCalls).toEqual([
        "cloudwatch put-metric-data --region us-west-2 --namespace Alcove/Relay --metric-data " +
          "MetricName=websocket_pairing_cap_refusals,Value=3,Unit=Count",
      ]);
    });

    it("publishes the relay's rise where the registrar wrote no counts, with no heartbeat", () => {
      const host = fixtureHost();
      host.writeWebsocket(websocketCounters(START, {}));
      host.run();
      host.writeWebsocket(
        websocketCounters(START, { websocket_upgrade_cap_refusals: 1 }),
      );
      const run = host.run();
      expect(run.status, run.stderr).toBe(0);
      expect(run.awsCalls).toEqual([
        "cloudwatch put-metric-data --region us-west-2 --namespace Alcove/Relay --metric-data " +
          "MetricName=websocket_upgrade_cap_refusals,Value=1,Unit=Count",
      ]);
      expect(existsSync(host.stateFile)).toBe(false);
    });

    it("names a missing relay file only where relay.env names the relay", () => {
      const quiet = fixtureHost();
      quiet.write(counters(START, {}));
      quiet.run();
      expect(quiet.run().stderr).toBe("");
      const named = fixtureHost({ websocketName: "relay-ws.example.org" });
      named.write(counters(START, {}));
      named.run();
      const run = named.run();
      expect(run.status).toBe(0);
      expect(run.stderr).toContain(
        "so the WebSocket relay has written no counts; none of its counts are published",
      );
    });

    it("records nothing of the relay's counts after a failed publish, so the next run publishes the rise again", () => {
      const host = fixtureHost();
      host.write(counters(START, {}));
      host.writeWebsocket(websocketCounters(START, {}));
      host.run();
      host.writeWebsocket(
        websocketCounters(START, { websocket_pairing_cap_refusals: 2 }),
      );
      host.awsFails(true);
      expect(host.run().status).toBe(1);
      host.awsFails(false);
      expect(host.run().awsCalls).toEqual([
        "cloudwatch put-metric-data --region us-west-2 --namespace Alcove/Relay --metric-data " +
          "MetricName=websocket_pairing_cap_refusals,Value=2,Unit=Count",
      ]);
    });
  });
});

describe("the instance role's permission", () => {
  it("names the namespace the publisher writes", () => {
    const namespace = read("infra/relay/aws/publish-metrics.sh").match(
      /^NAMESPACE=(.+)$/m,
    )[1];
    const role = read("infra/account/relay_instance_role.tf");
    const grant = role.match(
      /actions\s*=\s*\["cloudwatch:PutMetricData"\][\s\S]*variable\s*=\s*"cloudwatch:namespace"\s*\n\s*values\s*=\s*\["([^"]+)"\]/,
    );
    expect(
      grant,
      "the role grants PutMetricData in one namespace",
    ).not.toBeNull();
    expect(grant[1]).toBe(namespace);
  });
});

// --- the schedule ------------------------------------------------------------

const setting = (text, name) => {
  const matches = [...text.matchAll(new RegExp(`^${name}=(.*)$`, "gm"))];
  expect(matches, name).toHaveLength(1);
  return matches[0][1].trim();
};

const minutes = (span) => {
  if (span === "0") return 0;
  const match = span.match(/^(\d+)(min|m|h)$/);
  expect(match, `${span} is a whole number of minutes or hours`).not.toBeNull();
  return Number(match[1]) * (match[2] === "h" ? 60 : 1);
};

// [start, end) in minutes past midnight UTC: when a daily timer may fire.
const fireWindow = (path) => {
  const text = read(path);
  const calendar = setting(text, "OnCalendar");
  const match =
    calendar === "daily"
      ? ["", "00", "00"]
      : calendar.match(/^\*-\*-\* (\d\d):(\d\d):00 UTC$/);
  expect(match, `${path} fires daily at a fixed UTC time`).not.toBeNull();
  const start = Number(match[1]) * 60 + Number(match[2]);
  return [start, start + minutes(setting(text, "RandomizedDelaySec"))];
};

const TIMER = read("infra/relay/aws/alcove-relay-metrics.timer");
const SERVICE = read("infra/relay/aws/alcove-relay-metrics.service");

// Every minute past midnight UTC the publisher's timer fires at.
const publishTimes = () => {
  const match = setting(TIMER, "OnCalendar").match(
    /^\*-\*-\* ([\d,]+):(\d\d)\/(\d+):00 UTC$/,
  );
  expect(
    match,
    "OnCalendar is an hour list and a minute repetition",
  ).not.toBeNull();
  const hours = match[1].split(",").map(Number);
  const times = [];
  for (const hour of hours) {
    for (
      let minute = Number(match[2]);
      minute < 60;
      minute += Number(match[3])
    ) {
      times.push(hour * 60 + minute);
    }
  }
  return { hours, times };
};

// The hours the daily jobs run in (README.md, The daily schedule).
const QUIET_HOURS = [8, 9, 10];

describe("alcove-relay-metrics.timer", () => {
  it("fires in no hour the README keeps it out of", () => {
    const { hours } = publishTimes();
    for (const hour of QUIET_HOURS) expect(hours).not.toContain(hour);
    expect(hours).toHaveLength(24 - QUIET_HOURS.length);
    const readme = read("infra/relay/README.md");
    expect(readme).toContain("except in hours 08 to 10 UTC");
    expect(readme).toContain(
      "Every daily job on the relay host runs between 08:00 and 11:00 UTC",
    );
  });

  it("ends every run before a quiet hour begins", () => {
    const slack =
      minutes(setting(TIMER, "AccuracySec")) +
      minutes(setting(SERVICE, "TimeoutStartSec"));
    for (const time of publishTimes().times) {
      const lastMinute = time + slack;
      const hour = Math.floor(lastMinute / 60) % 24;
      expect(QUIET_HOURS, `a run fired at minute ${time}`).not.toContain(hour);
    }
  });

  it.each([
    ["the daily verification", "infra/relay/alcove-relay-verify.timer"],
    [
      "the relay's certificate renewal",
      "infra/relay/certs/alcove-relay-cert.timer",
    ],
    [
      "the broker's certificate renewal",
      "infra/broker/alcove-broker-cert.timer",
    ],
    ["the OS update", "infra/relay/alcove-relay-os-update.timer"],
    ["the host pull", "infra/host-pull/alcove-host-pull.timer"],
  ])("keeps out of every hour %s may fire in", (_, path) => {
    const [start, end] = fireWindow(path);
    for (let minute = start; minute < end; minute += 1) {
      expect(QUIET_HOURS).toContain(Math.floor(minute / 60) % 24);
    }
  });

  it("does not catch up at boot", () => {
    expect(setting(TIMER, "Persistent")).toBe("false");
  });
});

// The longest wait, in minutes, from one run to the next, across midnight.
const longestGap = () => {
  const { times } = publishTimes();
  const sorted = [...times].sort((a, b) => a - b);
  return Math.max(
    ...sorted.map((time, i) =>
      i + 1 < sorted.length ? sorted[i + 1] - time : sorted[0] + 1440 - time,
    ),
  );
};

// The period of an alarm the relay root declares: the first `period` after
// its quoted name in alarms.tf.
const alarmPeriodMinutes = (alarm) => {
  const alarms = read("infra/relay-cloud/alarms.tf");
  const at = alarms.indexOf(`"${alarm}"`);
  expect(at, `alarms.tf declares ${alarm}`).toBeGreaterThan(-1);
  const period = alarms.slice(at).match(/\bperiod\s*=\s*(\d+)/);
  expect(period, `alarms.tf gives ${alarm} a period`).not.toBeNull();
  return Number(period[1]) / 60;
};

describe("the alarms on the publisher's datapoints", () => {
  it("sizes the enrollment threshold to a period plus the longest gap between runs", () => {
    const multiple = read("infra/relay/README.md").match(
      /`alcove-relay-tokenless-enrollments` \|[^\n]*\| (\d+) times `ALCOVE_RELAY_TOTAL_QUOTA` \|/,
    );
    expect(multiple).not.toBeNull();
    // 3 exchanges an hour per unit of quota at full use.
    const hoursCovered = Number(multiple[1]) / 3;
    const period = alarmPeriodMinutes("alcove-relay-tokenless-enrollments");
    expect(period).toBeGreaterThanOrEqual(longestGap());
    expect(period + longestGap()).toBeLessThanOrEqual(hoursCovered * 60);
  });

  it("gives the heartbeat a one-day period, longer than any gap between runs", () => {
    const period = alarmPeriodMinutes("alcove-relay-publisher-heartbeat");
    expect(period).toBe(1440);
    expect(longestGap()).toBeLessThan(period);
  });
});

describe("alcove-relay-metrics.service", () => {
  it("runs the script where install.sh installs it", () => {
    expect(setting(SERVICE, "ExecStart")).toBe(
      "/opt/alcove-relay/aws/publish-metrics.sh",
    );
    const install = read("infra/relay/install.sh");
    expect(install).toMatch(
      /install -m 755 [^\n]*"\$HERE\/aws\/publish-metrics\.sh" "\$LIBEXEC\/aws\/"/,
    );
    expect(install).toContain(
      "systemctl enable --now alcove-relay-metrics.timer",
    );
  });

  it("keeps the state where the script writes it", () => {
    const state = setting(SERVICE, "StateDirectory");
    expect(read("infra/relay/aws/publish-metrics.sh")).toContain(
      `/var/lib/${state}/published`,
    );
  });
});
