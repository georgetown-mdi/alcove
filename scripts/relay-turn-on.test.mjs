import { spawnSync } from "node:child_process";
import {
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
import { afterEach, describe, expect, it } from "vitest";

// turn-on.sh (infra/relay/README.md, The alarms), driven against a stub `aws`
// on PATH that keeps one instance and the two shutoff alarms in JSON files.
// What CloudWatch and EC2 do with the calls is the account's to measure.

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const read = (path) => readFileSync(resolve(repoRoot, path), "utf8");
const BASH = existsSync("/bin/bash") ? "/bin/bash" : "bash";
const TURN_ON = resolve(repoRoot, "infra/relay/aws/turn-on.sh");

const DAY = "alcove-relay-shutoff-day";
const HOUR = "alcove-relay-shutoff-hour";
const DECLARED = 11_000_000_000;
const SENT = 12_000_000_000;
const INSTANCE = "i-00000000000000000";
const PROFILE = "arn:aws:iam::000000000000:instance-profile/";

const alarm = (name, period, state) => ({
  AlarmName: name,
  AlarmArn: `arn:aws:cloudwatch:us-west-2:000000000000:alarm:${name}`,
  AlarmDescription: `What ${name} means.`,
  AlarmConfigurationUpdatedTimestamp: "2026-12-20T00:00:00+00:00",
  ActionsEnabled: true,
  OKActions: [],
  AlarmActions: ["arn:aws:sns:topic", "arn:aws:automate:us-west-2:ec2:stop"],
  InsufficientDataActions: [],
  StateValue: state,
  StateReason: "Threshold Crossed",
  MetricName: "NetworkOut",
  Namespace: "AWS/EC2",
  Statistic: "Sum",
  Dimensions: [{ Name: "InstanceId", Value: INSTANCE }],
  Period: period,
  EvaluationPeriods: 1,
  DatapointsToAlarm: 1,
  Threshold: DECLARED,
  ComparisonOperator: "GreaterThanThreshold",
  TreatMissingData: "notBreaching",
});

// The fields describe-alarms answers with and put-metric-alarm refuses.
const READ_ONLY_FIELDS = [
  "AlarmArn",
  "AlarmConfigurationUpdatedTimestamp",
  "StateValue",
  "StateReason",
];

const writable = (described) =>
  Object.fromEntries(
    Object.entries(described).filter(
      ([key]) => !READ_ONLY_FIELDS.includes(key),
    ),
  );

// The stub is a shell script answering from files each run writes, because the
// script calls it up to 60 times; only a put, which merges JSON, starts node.
// Re-evaluates the one-day alarm at the `okAfter`th read after a put.
const STUB = `#!/bin/sh
printf '%s\\037' "$@" >> "$STUB/calls"
echo >> "$STUB/calls"
command="$1 $2"
if [ "$command" = "$STUB_FAILS" ]; then echo AccessDenied >&2; exit 254; fi
case "$*" in *--generate-cli-skeleton*) exec cat "$STUB/skeleton.json" ;; esac
case "$command" in
  "ec2 describe-instances") cat "$STUB/instances.json" ;;
  "cloudwatch describe-alarms")
    if [ -f "$STUB/put.json" ]; then
      read -r left < "$STUB/ok-after"
      echo "$((left - 1))" > "$STUB/ok-after"
      [ "$left" -ne 1 ] || cp "$STUB/ok.json" "$STUB/alarms.json"
    fi
    cat "$STUB/alarms.json" ;;
  "cloudwatch get-metric-statistics") cat "$STUB/traffic.json" ;;
  "cloudwatch put-metric-alarm") exec '${process.execPath}' "$STUB/put.cjs" "$4" ;;
  "ec2 start-instances") echo '{}' ;;
  "ec2 wait") ;;
  *) echo "the stub has no $command" >&2; exit 252 ;;
esac
`;

const PUT_STUB = `
const fs = require("node:fs");
const path = (name) => require("node:path").join(__dirname, name);
const read = (name) => JSON.parse(fs.readFileSync(path(name), "utf8"));
const write = (name, value) =>
  fs.writeFileSync(path(name), JSON.stringify(value));
const input = JSON.parse(process.argv[2]);
const fields = read("put-fields.json");
const unknown = Object.keys(input).filter((field) => !fields.includes(field));
if (unknown.length > 0) {
  process.stderr.write("Unknown parameter: " + unknown.join(", ") + "\\n");
  process.exit(252);
}
const described = read("alarms.json");
described.MetricAlarms[0] = { ...described.MetricAlarms[0], ...input };
write("put.json", input);
write("alarms.json", described);
described.MetricAlarms[0].StateValue = "OK";
write("ok.json", described);
`;

const tmpDirs = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop(), { recursive: true, force: true });
  }
});

const run = ({ args = [], input = "", ...overrides } = {}) => {
  const root = mkdtempSync(join(tmpdir(), "relay-turn-on-"));
  tmpDirs.push(root);
  const bin = join(root, "bin");
  mkdirSync(bin);
  const calls = join(root, "calls");
  const sleeps = join(root, "sleeps.log");
  const executables = {
    aws: STUB,
    sleep: `#!/bin/sh\necho "$1" >> '${sleeps}'\n`,
  };
  for (const [name, text] of Object.entries(executables)) {
    writeFileSync(join(bin, name), text);
    chmodSync(join(bin, name), 0o755);
  }
  writeFileSync(calls, "");
  writeFileSync(sleeps, "");
  const dayAlarm = alarm(DAY, 86400, "ALARM");
  const {
    instances = [{ id: INSTANCE, state: "stopped" }],
    alarms = [dayAlarm, alarm(HOUR, 3600, "OK")],
    datapoints = [
      [SENT - 1_000_000_000, 300],
      [1_000_000_000, 120],
    ],
    okAfter = 3,
    putFields = Object.keys(writable(dayAlarm)),
    fails = "",
  } = overrides;
  const answers = {
    "instances.json": {
      Reservations: instances.map((instance) => ({
        Instances: [
          {
            InstanceId: instance.id,
            State: { Name: instance.state },
            IamInstanceProfile: {
              Arn: PROFILE + (instance.profile ?? "alcove-relay-instance"),
            },
          },
        ],
      })),
    },
    "alarms.json": { MetricAlarms: alarms, CompositeAlarms: [] },
    "traffic.json": {
      Datapoints: datapoints.map(([Sum, minutesAgo]) => ({
        Sum,
        Timestamp:
          new Date(Date.now() - minutesAgo * 60_000)
            .toISOString()
            .slice(0, 19) + "+00:00",
      })),
    },
    "skeleton.json": Object.fromEntries(
      [...putFields, "Unit", "Tags"].map((field) => [field, ""]),
    ),
    "put-fields.json": putFields,
  };
  for (const [name, value] of Object.entries(answers)) {
    writeFileSync(join(root, name), JSON.stringify(value));
  }
  writeFileSync(join(root, "ok-after"), `${okAfter}\n`);
  writeFileSync(join(root, "put.cjs"), PUT_STUB);
  const result = spawnSync(BASH, [TURN_ON, ...args], {
    encoding: "utf8",
    input,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      STUB: root,
      STUB_FAILS: fails,
    },
  });
  const lines = (path) =>
    readFileSync(path, "utf8").split("\n").filter(Boolean);
  const put = join(root, "put.json");
  const commands = lines(calls)
    .map((line) => line.split("\x1f").slice(0, -1))
    .filter((call) => !call.includes("--generate-cli-skeleton"));
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    commands,
    names: commands.map((call) => call.slice(0, 2).join(" ")),
    sleeps: lines(sleeps).length,
    put: existsSync(put) ? JSON.parse(readFileSync(put, "utf8")) : undefined,
  };
};

const PUT = "cloudwatch put-metric-alarm";
const START = "ec2 start-instances";

const expectNothingChanged = (result) => {
  expect(result.names).not.toContain(PUT);
  expect(result.names).not.toContain(START);
};

describe("turn-on.sh", () => {
  it("raises the threshold by the day's traffic, waits for OK, then starts", () => {
    const result = run({ input: "y\n" });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.put.Threshold).toBe(SENT + DECLARED);
    expect(result.sleeps).toBe(2);
    const put = result.names.indexOf(PUT);
    const start = result.names.indexOf(START);
    expect(put).toBeGreaterThan(-1);
    expect(result.names.slice(put + 1, start)).toEqual(
      Array(3).fill("cloudwatch describe-alarms"),
    );
    expect(result.commands[start]).toContain(INSTANCE);
    expect(result.stdout).toContain(
      "Recorded as sent in the last day: 12.0 GB ($1.08).",
    );
    expect(result.stdout).toContain("11.0 GB ($0.99) more at first");
    expect(result.stdout).toContain(
      "up to 23.0 GB ($2.07) in the following day",
    );
    expect(result.stdout).toContain("--restore");
  });

  it("says the one-hour alarm allows less after traffic in the last hour", () => {
    const { status, stdout } = run({
      args: ["--yes"],
      datapoints: [
        [2_000_000_000, 120],
        [9_000_000_000, 62],
        [1_000_000_000, 10],
      ],
    });
    expect(status).toBe(0);
    expect(stdout).toContain(
      "This allows 1.0 GB ($0.09) more at first. The one-hour alarm sets that: the server sent 10.0 GB ($0.90) in the last hour",
    );
    expect(stdout).toContain(
      "Waiting until that traffic is over an hour old gives the full 11.0 GB ($0.99).",
    );
    expect(stdout).toContain("up to 23.0 GB ($2.07) in the following day");
  });

  it("gives the full amount where the one-hour alarm is already in ALARM", () => {
    const { stdout } = run({
      args: ["--yes"],
      alarms: [alarm(DAY, 86400, "ALARM"), alarm(HOUR, 3600, "ALARM")],
      datapoints: [[SENT, 10]],
    });
    expect(stdout).toContain(
      "This allows 11.0 GB ($0.99) more at first. The one-day alarm sets that.",
    );
  });

  it("finds the instance by its tag and reads one day of its traffic", () => {
    const { commands } = run({ args: ["--yes"] });
    expect(commands[0]).toContain("Name=tag:alcove:root,Values=relay");
    const traffic = commands.find(
      (call) => call[1] === "get-metric-statistics",
    );
    const at = (name) => Date.parse(traffic[traffic.indexOf(name) + 1]);
    expect(traffic).toContain(`Name=InstanceId,Value=${INSTANCE}`);
    const seconds = (at("--end-time") - at("--start-time")) / 1000;
    expect(Math.abs(seconds - 86400)).toBeLessThan(60);
  });

  it("starts the relay and not the demo box, which has the same tag", () => {
    const demo = {
      id: "i-1",
      state: "stopped",
      profile: "alcove-demo-instance",
    };
    const result = run({
      args: ["--yes"],
      instances: [demo, { id: INSTANCE, state: "stopped" }],
    });
    expect(result.status).toBe(0);
    const start = result.commands[result.names.indexOf(START)];
    expect(start).toContain(INSTANCE);
    expect(start).not.toContain("i-1");
  });

  it("keeps every field of the alarm but the threshold", () => {
    const { put } = run({ args: ["--yes"] });
    expect(put).toEqual({
      ...writable(alarm(DAY, 86400, "ALARM")),
      Threshold: SENT + DECLARED,
    });
  });

  it.each(["", "n\n", "\n"])("changes nothing on the answer %j", (input) => {
    const result = run({ input });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Nothing was changed.");
    expectNothingChanged(result);
  });

  it("starts nothing where the alarm never reads OK", () => {
    const result = run({ args: ["--yes"], okAfter: 1_000_000 });
    expect(result.status).toBe(1);
    expect(result.names).not.toContain(START);
    expect(result.sleeps).toBeLessThan(100);
    expect(result.stderr).toContain("did not read OK within 10 minutes");
    expect(result.stderr).toContain("Run this again");
    expect(result.stderr).toContain("did not start the server");
  });

  it.each([
    ["no instance tagged", { instances: [] }],
    [
      "more than one instance tagged",
      {
        instances: [
          { id: INSTANCE, state: "stopped" },
          { id: "i-1", state: "running" },
        ],
      },
    ],
    [`the alarm ${DAY} does not exist`, { alarms: [alarm(HOUR, 3600, "OK")] }],
    [
      `the alarm ${HOUR} does not exist`,
      { alarms: [alarm(DAY, 86400, "ALARM")] },
    ],
    [
      "watches another instance",
      { instances: [{ id: "i-1", state: "stopped" }] },
    ],
    [
      `the actions of the alarm ${DAY} are switched off`,
      {
        alarms: [
          { ...alarm(DAY, 86400, "ALARM"), ActionsEnabled: false },
          alarm(HOUR, 3600, "OK"),
        ],
      },
    ],
    [
      `the alarm ${DAY} has no action that stops the server`,
      {
        alarms: [
          {
            ...alarm(DAY, 86400, "ALARM"),
            AlarmActions: ["arn:aws:sns:topic"],
          },
          alarm(HOUR, 3600, "OK"),
        ],
      },
    ],
    [
      "the server is stopping",
      { instances: [{ id: INSTANCE, state: "stopping" }] },
    ],
    [
      "could not list the account's instances",
      { fails: "ec2 describe-instances" },
    ],
    [
      "could not read the server's traffic",
      { fails: "cloudwatch get-metric-statistics" },
    ],
  ])("changes nothing where %s", (reason, overrides) => {
    const result = run({ args: ["--yes"], ...overrides });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(reason);
    expect(result.stderr).toContain("Nothing was changed.");
    expectNothingChanged(result);
  });

  it("starts nothing where the alarm cannot be changed", () => {
    const result = run({ args: ["--yes"], fails: PUT });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("did not start the server");
    expect(result.names).not.toContain(START);
  });

  it.each([
    ["never reads OK", { okAfter: 1_000_000 }],
    ["cannot be changed", { fails: PUT }],
  ])("says a running server still runs where the alarm %s", (_, overrides) => {
    const instances = [{ id: INSTANCE, state: "running" }];
    const result = run({ args: ["--yes"], instances, ...overrides });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("The server is still running");
    expect(result.stderr).toContain(
      `aws ec2 stop-instances --instance-ids ${INSTANCE}`,
    );
    expect(result.stderr).not.toContain("did not start the server");
  });

  it("puts a running server back under an alarm still in ALARM", () => {
    const instances = [{ id: INSTANCE, state: "running" }];
    const result = run({ args: ["--yes"], instances });
    expect(result.status).toBe(0);
    expect(result.put.Threshold).toBe(SENT + DECLARED);
    expect(result.names).not.toContain(START);
  });

  it("changes nothing where the server runs under an alarm at OK", () => {
    const result = run({
      args: ["--yes"],
      instances: [{ id: INSTANCE, state: "running" }],
      alarms: [alarm(DAY, 86400, "OK"), alarm(HOUR, 3600, "OK")],
    });
    expect(result.status).toBe(0);
    expect(result.stdout).not.toContain("--restore");
    expectNothingChanged(result);
  });

  it("still says to restore a raised threshold on a run after a slow start", () => {
    const raised = { ...alarm(DAY, 86400, "OK"), Threshold: SENT + DECLARED };
    const result = run({
      args: ["--yes"],
      instances: [{ id: INSTANCE, state: "running" }],
      alarms: [raised, alarm(HOUR, 3600, "OK")],
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("still raised to 23.0 GB ($2.07)");
    expect(result.stdout).toContain("turn-on.sh --restore");
    expectNothingChanged(result);
  });
});

describe("turn-on.sh --restore", () => {
  const raised = { ...alarm(DAY, 86400, "OK"), Threshold: SENT + DECLARED };
  const aDayLater = {
    instances: [{ id: INSTANCE, state: "running" }],
    alarms: [raised, alarm(HOUR, 3600, "OK")],
    datapoints: [[2_000_000, 5]],
  };

  it("puts the declared threshold back and keeps every other field", () => {
    const result = run({ args: ["--restore"], input: "y\n", ...aDayLater });
    expect(result.status).toBe(0);
    expect(result.put).toEqual(writable(alarm(DAY, 86400, "OK")));
    expect(result.names).not.toContain(START);
  });

  it("changes nothing where the answer is no", () => {
    const result = run({ args: ["--restore"], input: "n\n", ...aDayLater });
    expect(result.status).toBe(1);
    expectNothingChanged(result);
  });

  it("refuses while the day's traffic would trip the declared threshold", () => {
    const result = run({
      args: ["--restore", "--yes"],
      ...aDayLater,
      datapoints: [[SENT, 120]],
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("would stop the server");
    expectNothingChanged(result);
  });

  it("changes nothing where the declared threshold is already in place", () => {
    const result = run({
      args: ["--restore", "--yes"],
      ...aDayLater,
      alarms: [alarm(DAY, 86400, "OK"), alarm(HOUR, 3600, "OK")],
    });
    expect(result.status).toBe(0);
    expectNothingChanged(result);
  });
});

describe("the shutoff alarms turn-on.sh reads", () => {
  const alarms = read("infra/relay-cloud/alarms.tf");
  const shutoff = alarms.slice(
    alarms.indexOf('resource "aws_cloudwatch_metric_alarm" "shutoff"'),
  );

  it("are declared under the names the script uses, at one threshold", () => {
    const script = read("infra/relay/aws/turn-on.sh");
    for (const [name, period] of [
      [DAY, 86400],
      [HOUR, 3600],
    ]) {
      expect(script).toContain(`_ALARM=${name}\n`);
      expect(shutoff).toMatch(
        new RegExp(`"${name}" = \\{\\s*period\\s*= ${period}\\n`),
      );
    }
    expect(shutoff).toMatch(/threshold\s*= local\.shutoff_bytes\n/);
    expect(alarms).toMatch(new RegExp(`shutoff_bytes\\s*= ${DECLARED}\\n`));
  });

  it("stop the instance", () => {
    expect(shutoff).toContain(":ec2:stop");
  });
});
