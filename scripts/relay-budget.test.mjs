import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { BASH, relay } from "./lib/relayFixture.mjs";

// The relays' daily traffic budget (infra/relay/README.md, The traffic
// budget): relay_budget.py's count and what it asks of systemd, with the clock,
// the kernel's counters and systemctl given by the test; one real `run`
// against a fixture /proc and /sys and a stub systemctl; and the units and
// install.sh's steps. Whether the unit's sandbox may restart the relays, and
// what coturn does under stun-only, is the host run's to show.

const read = (name) => readFileSync(join(relay, name), "utf8");
const BUDGET = join(relay, "relay_budget.py");

const COTURN = "alcove-relay.service";
const WEBSOCKET = "alcove-relay-websocket.service";
const PUBLISHER = "alcove-relay-metrics.service";
const PAUSE = [`stop ${WEBSOCKET}`, `try-restart ${COTURN}`];
const RESUME = [
  `is-enabled --quiet ${WEBSOCKET}`,
  `start ${WEBSOCKET}`,
  `try-restart ${COTURN}`,
];

const GB = 1e9;
const DAY = 86400;
const BUCKET = 300;
// The start of a five-minute bucket.
const T0 = 1_800_000_000;

const tmpDirs = [];
const children = [];

afterEach(() => {
  while (children.length > 0) children.pop().kill();
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop(), { recursive: true, force: true });
  }
});

// One run of the service over the given checks. A check's `checks` repeats it,
// `failing` names the systemctl calls that fail during it, and `dies` ends the
// process at its first systemctl call.
const DRIVER = `
import json, os, sys
import relay_budget
step, calls = {}, []
def systemctl(*arguments):
    if step.get("dies"):
        os._exit(9)
    call = " ".join(arguments)
    calls.append(call)
    return call not in step.get("failing", [])
relay_budget.systemctl = systemctl
relay_budget.read_counters = lambda: (step.get("boot", "boot-1"), step["sent"])
budget = relay_budget.last_budget(float(sys.argv[1]))
seen = []
for step in json.loads(sys.argv[2]):
    del calls[:]
    for _ in range(step.get("checks", 1)):
        budget.check(step["at"])
    seen.append({
        "total": budget.total(),
        "paused": os.path.exists(relay_budget.PAUSED_FILE),
        "applied": budget.applied,
        "calls": list(calls),
    })
print(json.dumps(seen))
`;

const fixtureHost = ({ limit = 10 * GB } = {}) => {
  const root = mkdtempSync(join(tmpdir(), "relay-budget-"));
  tmpDirs.push(root);
  const state = join(root, "var/lib/alcove-relay-budget");
  mkdirSync(state, { recursive: true });
  const env = {
    ...process.env,
    PYTHONPATH: relay,
    ALCOVE_RELAY_BUDGET_ROOT: root,
    ALCOVE_RELAY_METRICS_REGION: "",
  };
  const start = (checks, extraEnv = {}) =>
    spawnSync(
      "python3",
      ["-B", "-c", DRIVER, String(limit), JSON.stringify(checks)],
      { encoding: "utf8", env: { ...env, ...extraEnv } },
    );
  return {
    root,
    env,
    start,
    count: join(state, "count"),
    paused: join(state, "paused"),
    drive: (checks, extraEnv) => {
      const result = start(checks, extraEnv);
      expect(result.status, result.stderr).toBe(0);
      return { seen: JSON.parse(result.stdout), stderr: result.stderr };
    },
    status: () => {
      const result = spawnSync("python3", ["-B", BUDGET, "status"], {
        encoding: "utf8",
        env,
      });
      expect(result.stderr).toBe("");
      return { status: result.status, stdout: result.stdout };
    },
  };
};

const totals = (seen) => seen.map(({ total }) => total / GB);

describe("the count", () => {
  it("adds what every interface sent since the first check, and not what they sent before it", () => {
    const { seen } = fixtureHost().drive([
      { at: T0, sent: { eth0: 7 * GB, eth1: 2 * GB } },
      { at: T0 + 2, sent: { eth0: 8 * GB, eth1: 2 * GB } },
      { at: T0 + 400, sent: { eth0: 8 * GB, eth1: 5 * GB } },
    ]);
    expect(totals(seen)).toEqual([0, 1, 4]);
  });

  it("drops what was sent once all of its five minutes are over 24 hours old", () => {
    const { seen } = fixtureHost().drive([
      { at: T0, sent: { eth0: 0 } },
      { at: T0 + 10, sent: { eth0: 4 * GB } },
      { at: T0 + BUCKET, sent: { eth0: 5 * GB } },
      { at: T0 + DAY + BUCKET - 1, sent: { eth0: 5 * GB } },
      { at: T0 + DAY + BUCKET, sent: { eth0: 5 * GB } },
      { at: T0 + DAY + 2 * BUCKET, sent: { eth0: 5 * GB } },
    ]);
    expect(totals(seen)).toEqual([0, 4, 5, 5, 1, 0]);
  });

  it("goes on from where it was after the service restarts, with what was sent meanwhile", () => {
    const host = fixtureHost();
    host.drive([
      { at: T0, sent: { eth0: 0 } },
      { at: T0 + 2, sent: { eth0: 4 * GB }, checks: 5 },
    ]);
    const { seen, stderr } = host.drive([
      { at: T0 + 60, sent: { eth0: 6 * GB } },
    ]);
    expect(totals(seen)).toEqual([6]);
    expect(seen[0].calls).toEqual([]);
    expect(stderr).toBe("");
  });

  it("keeps the day's traffic over a reboot, whose counters start at 0", () => {
    const host = fixtureHost();
    host.drive([
      { at: T0, sent: { eth0: 0 } },
      { at: T0 + 2, sent: { eth0: 4 * GB }, checks: 5 },
    ]);
    const { seen } = host.drive([
      { at: T0 + 60, boot: "boot-2", sent: { eth0: 5 * GB } },
    ]);
    expect(totals(seen)).toEqual([9]);
  });

  it("counts a counter that went back within one boot from 0", () => {
    const { seen } = fixtureHost().drive([
      { at: T0, sent: { eth0: 0 } },
      { at: T0 + 2, sent: { eth0: 4 * GB } },
      { at: T0 + 4, sent: { eth0: 1 * GB } },
      { at: T0 + 6, sent: { eth0: 2 * GB } },
    ]);
    expect(totals(seen)).toEqual([0, 4, 5, 6]);
  });

  it("counts what was sent before the clock was set back as sent now", () => {
    const { seen } = fixtureHost().drive([
      { at: T0 + 10 * DAY, sent: { eth0: 0 } },
      { at: T0 + 10 * DAY, sent: { eth0: 4 * GB } },
      { at: T0, sent: { eth0: 4 * GB } },
      { at: T0 + DAY, sent: { eth0: 4 * GB } },
      { at: T0 + DAY + BUCKET, sent: { eth0: 4 * GB } },
    ]);
    expect(totals(seen)).toEqual([0, 4, 4, 4, 0]);
  });

  it("counts what an interface sent while it had no default route once it has one again", () => {
    const { seen } = fixtureHost().drive([
      { at: T0, sent: { eth0: 0 } },
      { at: T0 + 2, sent: { eth0: 2 * GB } },
      { at: T0 + 4, sent: {} },
      { at: T0 + 6, sent: { eth0: 5 * GB } },
    ]);
    expect(totals(seen)).toEqual([0, 2, 2, 5]);
  });

  it("starts at 0 without a file, and says so", () => {
    const { seen, stderr } = fixtureHost().drive([
      { at: T0, sent: { eth0: 9 * GB } },
    ]);
    expect(totals(seen)).toEqual([0]);
    expect(stderr).toContain("there is no count yet, so it starts at 0");
  });

  it.each([
    ["is empty", ""],
    ["was cut short", '{"boot_id": "boot-1", "coun'],
    ["is not an object", "[]"],
    ["lacks a field", '{"boot_id": "boot-1", "counters": {}, "buckets": {}}'],
    [
      "holds text for a number",
      '{"boot_id": "b", "counters": {"eth0": "x"}, "buckets": {}, "applied": true, "limit": 1}',
    ],
    ["is not text", Buffer.from([0xff, 0x00, 0xfe])],
    [
      "holds an infinite counter",
      '{"boot_id": "b", "counters": {"eth0": 1e999}, "buckets": {}, "applied": true, "limit": 1}',
    ],
    [
      "holds a sent total too large to report",
      `{"boot_id": "b", "counters": {}, "buckets": {"1": ${"9".repeat(400)}}, "applied": true, "limit": 1}`,
    ],
    [
      "holds a limit too large to use",
      `{"boot_id": "b", "counters": {}, "buckets": {}, "applied": true, "limit": ${"9".repeat(400)}}`,
    ],
    ["is nested too deeply to read", "[".repeat(200000)],
  ])(
    "starts at 0 where the file %s, says so, and resumes a paused relay",
    (_, text) => {
      const host = fixtureHost();
      writeFileSync(host.count, text);
      writeFileSync(host.paused, "");
      const { seen, stderr } = host.drive([
        { at: T0, sent: { eth0: 20 * GB } },
      ]);
      expect(stderr).toContain("/count cannot be used (");
      expect(stderr).toContain("so the count starts at 0");
      expect(seen[0]).toEqual({
        total: 0,
        paused: false,
        applied: true,
        calls: RESUME,
      });
    },
  );
});

describe("the pause", () => {
  it("restarts the relays on the first run ever, which shows that the service can", () => {
    const { seen } = fixtureHost().drive([
      { at: T0, sent: { eth0: 0 } },
      { at: T0 + 2, sent: { eth0: 0 }, checks: 10 },
    ]);
    expect(seen.map(({ calls }) => calls)).toEqual([RESUME, []]);
  });

  it("begins at the budget and not below it, once", () => {
    const { seen, stderr } = fixtureHost().drive([
      { at: T0, sent: { eth0: 0 } },
      { at: T0 + 2, sent: { eth0: 10 * GB - 1 } },
      { at: T0 + 4, sent: { eth0: 10 * GB } },
      { at: T0 + 6, sent: { eth0: 11 * GB }, checks: 10 },
    ]);
    expect(seen.map(({ paused }) => paused)).toEqual([
      false,
      false,
      true,
      true,
    ]);
    expect(seen.map(({ calls }) => calls)).toEqual([RESUME, [], PAUSE, []]);
    expect(stderr).toContain(
      "this server has sent 10.00 GB in 24 hours, so the relays are paused until that falls to 5.00 GB",
    );
  });

  it("ends once the count falls to half the budget, and not above it", () => {
    const host = fixtureHost();
    const ages = T0 + DAY + BUCKET;
    host.drive([
      { at: T0, sent: { eth0: 0 } },
      { at: T0 + 2, sent: { eth0: 4 * GB } },
      { at: T0 + 3600, sent: { eth0: 5 * GB } },
      { at: T0 + 7200, sent: { eth0: 10 * GB }, checks: 5 },
    ]);
    const { seen, stderr } = host.drive([
      { at: ages - 1, sent: { eth0: 10 * GB } },
      { at: ages, sent: { eth0: 10 * GB }, checks: 5 },
      { at: ages + 3600, sent: { eth0: 10 * GB } },
      { at: ages + 3602, sent: { eth0: 10 * GB }, checks: 10 },
    ]);
    expect(totals(seen)).toEqual([10, 6, 5, 5]);
    expect(seen.map(({ paused }) => paused)).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(seen.map(({ calls }) => calls)).toEqual([[], [], RESUME, []]);
    expect(stderr).toContain(
      "this server has sent 5.00 GB in 24 hours, so the relays start again",
    );
  });

  it("is still in force after a reboot, with nothing to restart", () => {
    const host = fixtureHost();
    host.drive([
      { at: T0, sent: { eth0: 0 } },
      { at: T0 + 2, sent: { eth0: 10 * GB } },
    ]);
    const { seen } = host.drive([
      { at: T0 + 60, boot: "boot-2", sent: { eth0: 0 } },
    ]);
    expect(seen[0]).toMatchObject({ total: 10 * GB, paused: true, calls: [] });
  });

  it.each([
    ["stopping the WebSocket relay", PAUSE[0]],
    ["restarting coturn", PAUSE[1]],
  ])("is applied again every fifth check while %s fails", (_, failing) => {
    const host = fixtureHost();
    const { seen, stderr } = host.drive([
      { at: T0, sent: { eth0: 0 }, checks: 5 },
      { at: T0 + 2, sent: { eth0: 10 * GB }, failing: [failing] },
      { at: T0 + 4, sent: { eth0: 10 * GB }, failing: [failing], checks: 5 },
      { at: T0 + 6, sent: { eth0: 10 * GB }, checks: 5 },
      { at: T0 + 8, sent: { eth0: 10 * GB }, checks: 10 },
    ]);
    expect(seen.map(({ calls }) => calls)).toEqual([
      RESUME,
      PAUSE,
      PAUSE,
      PAUSE,
      [],
    ]);
    expect(seen.map(({ applied }) => applied)).toEqual([
      true,
      false,
      false,
      true,
      true,
    ]);
    expect(stderr).toContain(
      "systemctl could not restart or stop the relays; trying again",
    );
  });

  it.each([
    [
      "a pause",
      [{ at: T0 + 2, sent: { eth0: 10 * GB }, dies: true }],
      { at: T0 + 4, sent: { eth0: 10 * GB } },
      { paused: true, calls: PAUSE },
    ],
    [
      "a resume",
      [
        { at: T0 + 2, sent: { eth0: 10 * GB } },
        { at: T0 + 2 * DAY, sent: { eth0: 10 * GB }, dies: true },
      ],
      { at: T0 + 2 * DAY + 2, sent: { eth0: 10 * GB } },
      { paused: false, calls: RESUME },
    ],
  ])(
    "has the next run finish %s the last one ended partway through",
    (_, checks, next, expected) => {
      const host = fixtureHost();
      host.drive([{ at: T0, sent: { eth0: 0 } }]);
      expect(host.start(checks).status).toBe(9);
      expect(host.drive([next]).seen[0]).toMatchObject({
        ...expected,
        applied: true,
      });
    },
  );

  it("does not start a WebSocket relay that is not enabled when it ends", () => {
    const { seen } = fixtureHost().drive([
      { at: T0, sent: { eth0: 0 } },
      { at: T0 + 2, sent: { eth0: 10 * GB } },
      {
        at: T0 + 2 * DAY,
        sent: { eth0: 10 * GB },
        failing: [RESUME[0]],
        checks: 10,
      },
    ]);
    expect(seen[2]).toMatchObject({ paused: false, applied: true });
    expect(seen[2].calls).toEqual([RESUME[0], RESUME[2]]);
  });

  it("says where the WebSocket relay did not start again, and restarts coturn only once", () => {
    const { seen, stderr } = fixtureHost().drive([
      { at: T0, sent: { eth0: 0 } },
      { at: T0 + 2, sent: { eth0: 10 * GB } },
      {
        at: T0 + 2 * DAY,
        sent: { eth0: 10 * GB },
        failing: [RESUME[1]],
        checks: 10,
      },
    ]);
    expect(seen[2].calls).toEqual(RESUME);
    expect(stderr).toContain(
      `systemctl could not start ${WEBSOCKET}; start it by hand`,
    );
  });

  it("begins where the count cannot be written, as on a full disk", () => {
    const host = fixtureHost();
    // The file the count is written to first, as something no write opens.
    mkdirSync(`${host.count}.new`);
    const { seen, stderr } = host.drive([
      { at: T0, sent: { eth0: 0 } },
      { at: T0 + 2, sent: { eth0: 10 * GB } },
    ]);
    expect(seen[1]).toMatchObject({ paused: true, calls: PAUSE });
    expect(stderr).toContain("could not write the count (");
  });

  it("starts the counts publisher at each change where the host has a metrics region", () => {
    const { seen } = fixtureHost().drive(
      [
        { at: T0, sent: { eth0: 0 } },
        { at: T0 + 2, sent: { eth0: 10 * GB } },
        { at: T0 + 4, sent: { eth0: 10 * GB }, checks: 10 },
        { at: T0 + 2 * DAY, sent: { eth0: 10 * GB } },
      ],
      { ALCOVE_RELAY_METRICS_REGION: "us-west-2" },
    );
    const publish = `start --no-block ${PUBLISHER}`;
    expect(seen.map(({ calls }) => calls)).toEqual([
      RESUME,
      [...PAUSE, publish],
      [],
      [...RESUME, publish],
    ]);
  });
});

describe("relay_budget.py status", () => {
  const now = () => Math.floor(Date.now() / 1000);

  it("exits 0 while the relays may run, with the count and the budget", () => {
    const host = fixtureHost();
    host.drive([
      { at: now(), sent: { eth0: 0 } },
      { at: now(), sent: { eth0: 2.5 * GB }, checks: 5 },
    ]);
    expect(host.status()).toEqual({
      status: 0,
      stdout: "2.50 GB sent in 24 hours, of a budget of 10.00 GB\n",
    });
  });

  it("exits 3 while they are paused, with what ends the pause", () => {
    const host = fixtureHost();
    host.drive([
      { at: now(), sent: { eth0: 0 } },
      { at: now(), sent: { eth0: 10 * GB } },
    ]);
    expect(host.status()).toEqual({
      status: 3,
      stdout:
        "10.00 GB sent in 24 hours, of a budget of 10.00 GB; the relays are paused until that falls to 5.00 GB\n",
    });
  });

  it("exits 1 where there is no count", () => {
    const { status, stdout } = fixtureHost().status();
    expect(status).toBe(1);
    expect(stdout).toContain("the traffic count cannot be read (");
  });

  it("exits 1 where the count is not being kept", () => {
    const host = fixtureHost();
    host.drive([{ at: now(), sent: { eth0: 0 } }]);
    utimesSync(host.count, now() - 200, now() - 200);
    const { status, stdout } = host.status();
    expect(status).toBe(1);
    expect(stdout).toMatch(
      /^the traffic count was last written 20\d seconds ago\n$/,
    );
  });

  it("exits 1 where the relays have not taken the last change", () => {
    const host = fixtureHost();
    host.drive([
      { at: now(), sent: { eth0: 0 } },
      { at: now(), sent: { eth0: 10 * GB }, failing: [PAUSE[1]] },
    ]);
    expect(host.status()).toEqual({
      status: 1,
      stdout:
        "systemctl has not restarted the relays for the last pause or resume\n",
    });
  });

  it("refuses any other command", () => {
    const result = spawnSync("python3", ["-B", BUDGET, "stop"], {
      encoding: "utf8",
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toBe("usage: relay_budget.py run | status\n");
  });
});

describe("relay_budget.py run", () => {
  it(
    "counts the interface with the default route and pauses the relays through systemctl",
    { timeout: 30000 },
    async () => {
      const host = fixtureHost();
      const at = (path) => join(host.root, path);
      for (const dir of [
        "bin",
        "proc/net",
        "proc/sys/kernel/random",
        "sys/class/net/ens5/statistics",
        "sys/class/net/docker0/statistics",
      ]) {
        mkdirSync(at(dir), { recursive: true });
      }
      // The kernel's own columns, with a default route and two that are not.
      writeFileSync(
        at("proc/net/route"),
        [
          "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT",
          "ens5\t00000000\t0101A8C0\t0003\t0\t0\t512\t00000000\t0\t0\t0",
          "ens5\t0001A8C0\t00000000\t0001\t0\t0\t512\t00FFFFFF\t0\t0\t0",
          "docker0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0",
          "",
        ].join("\n"),
      );
      writeFileSync(at("proc/sys/kernel/random/boot_id"), "boot-1\n");
      // Replaced whole, as the script can read at any moment.
      const sent = (name, bytes) => {
        const path = at(`sys/class/net/${name}/statistics/tx_bytes`);
        writeFileSync(`${path}.new`, `${bytes}\n`);
        renameSync(`${path}.new`, path);
      };
      sent("ens5", 5000);
      sent("docker0", 0);
      const calls = at("systemctl.log");
      writeFileSync(calls, "");
      writeFileSync(
        at("bin/systemctl"),
        `#!/bin/bash\nprintf '%s\\n' "$*" >> '${calls}'\n`,
      );
      chmodSync(at("bin/systemctl"), 0o755);

      const child = spawn("python3", ["-B", BUDGET, "run"], {
        env: {
          ...host.env,
          PATH: `${at("bin")}:${process.env.PATH}`,
          ALCOVE_RELAY_DAILY_BUDGET_GB: "0.5",
        },
      });
      children.push(child);
      let log = "";
      child.stderr.on("data", (chunk) => {
        log += chunk;
      });
      const reaches = async (wanted) => {
        const deadline = Date.now() + 12000;
        while (host.status().status !== wanted) {
          expect(child.exitCode, log).toBe(null);
          expect(Date.now(), log).toBeLessThan(deadline);
          await new Promise((done) => setTimeout(done, 100));
        }
      };
      const made = () => readFileSync(calls, "utf8").trim().split("\n");
      const asked = (list) => list.map((call) => `--no-ask-password ${call}`);

      await reaches(0);
      expect(made()).toEqual(asked(RESUME));
      sent("docker0", 9 * GB);
      sent("ens5", 5000 + 0.6 * GB);
      await reaches(3);
      expect(host.status().stdout).toContain(
        "0.60 GB sent in 24 hours, of a budget of 0.50 GB",
      );
      expect(existsSync(host.paused)).toBe(true);
      expect(made()).toEqual(asked([...RESUME, ...PAUSE]));
      await expect.poll(() => log).toContain("so the relays are paused until");
    },
  );
});

describe("the units", () => {
  const directive = (name, key) =>
    [...read(name).matchAll(new RegExp(`^${key}=(.*)$`, "gm"))].map(
      (match) => match[1],
    );
  const unit = (key) => directive("alcove-relay-budget.service", key);
  const constant = (name) =>
    new RegExp(`^${name} = (?:ROOT \\+ )?"([^"]+)"$`, "m").exec(
      read("relay_budget.py"),
    )[1];
  const install = read("install.sh");

  it("run the script where install.sh installs it, with relay.env's settings", () => {
    const libexec = /^LIBEXEC=(\S+)$/m.exec(install)[1];
    expect(unit("ExecStart")).toEqual([
      `/usr/bin/python3 -B ${libexec}/relay_budget.py run`,
    ]);
    expect(install).toMatch(/"\$HERE\/relay_budget\.py"[^\n]*"\$LIBEXEC\/"\n/);
    expect(install).toContain('"$HERE/alcove-relay-budget.service"');
    expect(unit("EnvironmentFile")).toEqual(["/etc/alcove-relay/relay.env"]);
  });

  it("give the service the directory it keeps its two files in, and start it again whenever it ends", () => {
    const directory = `/var/lib/${unit("StateDirectory")[0]}`;
    expect(constant("COUNT_FILE")).toBe(`${directory}/count`);
    expect(constant("PAUSED_FILE")).toBe(`${directory}/paused`);
    expect(unit("ProtectSystem")).toEqual(["strict"]);
    expect(unit("Restart")).toEqual(["always"]);
    expect(unit("StartLimitIntervalSec")).toEqual(["0"]);
    // systemd ignores this key outside [Unit].
    const unitSection = read("alcove-relay-budget.service")
      .split(/^(?=\[)/m)
      .find((section) => section.startsWith("[Unit]\n"));
    expect(unitSection).toMatch(/^StartLimitIntervalSec=0$/m);
  });

  it("do not start the WebSocket relay in a pause", () => {
    expect(directive(WEBSOCKET, "ConditionPathExists")).toEqual([
      `!${constant("PAUSED_FILE")}`,
    ]);
  });

  it("are the ones the script names", () => {
    expect(constant("COTURN")).toBe(COTURN);
    expect(constant("WEBSOCKET")).toBe(WEBSOCKET);
    expect(constant("PUBLISHER")).toBe(PUBLISHER);
    expect(existsSync(join(relay, "alcove-relay.container"))).toBe(true);
    expect(existsSync(join(relay, WEBSOCKET))).toBe(true);
    expect(existsSync(join(relay, "aws", PUBLISHER))).toBe(true);
  });
});

describe("install.sh and the budget", () => {
  const install = read("install.sh");
  const slice = (from, to) => {
    const start = install.indexOf(from);
    const end = install.indexOf(to, start);
    expect(start, from).toBeGreaterThan(0);
    expect(end, to).toBeGreaterThan(start);
    return install.slice(start, end);
  };
  const PRELUDE = [
    "set -euo pipefail",
    `die() { printf 'ABORTING: %s\\n' "$*" >&2; exit 1; }`,
    `log() { printf '%s\\n' "$*"; }`,
    "ENV_FILE=/etc/alcove-relay/relay.env",
  ];

  const checkValue = (value) =>
    spawnSync(
      BASH,
      [
        "-c",
        [
          ...PRELUDE,
          slice('BUDGET_GB="${', "# --- the swapfile"),
          "echo passed",
        ].join("\n"),
      ],
      {
        encoding: "utf8",
        env: { PATH: process.env.PATH, ALCOVE_RELAY_DAILY_BUDGET_GB: value },
      },
    );

  it.each(["", "10", "0.5", "007", "12.50"])(
    "takes the value '%s'",
    (value) => {
      expect(checkValue(value)).toMatchObject({
        status: 0,
        stdout: "passed\n",
      });
    },
  );

  it.each(["0", "0.0", "-1", "ten", "1e3", "10 GB", ".5", "5.", "nan", "1,5"])(
    "refuses the value '%s', naming the setting",
    (value) => {
      const result = checkValue(value);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(
        `ALCOVE_RELAY_DAILY_BUDGET_GB is '${value}' in /etc/alcove-relay/relay.env. Set it to a number of GB above 0, such as 10, or leave it empty for no budget. Nothing was installed or restarted`,
      );
    },
  );

  it("checks the value before anything is installed or restarted", () => {
    const check = install.indexOf('BUDGET_GB="${');
    expect(check).toBeGreaterThan(0);
    for (const change of ["dnf -y install", "\nsystemctl ", "install -d "]) {
      expect(install.indexOf(change), change).toBeGreaterThan(check);
    }
  });

  // The step before coturn's restart, against a stub systemctl that runs
  // `service` where the budget service is started.
  const runStep = (host, value, service = "") => {
    const bin = join(host.root, "bin");
    mkdirSync(bin);
    const calls = join(host.root, "systemctl.log");
    writeFileSync(calls, "");
    writeFileSync(
      join(bin, "systemctl"),
      [
        "#!/bin/bash",
        `printf '%s\\n' "$*" >> '${calls}'`,
        `if [ "$*" = 'start alcove-relay-budget.service' ]; then ${service || ":"}; fi`,
        "",
      ].join("\n"),
    );
    chmodSync(join(bin, "systemctl"), 0o755);
    const step = slice("# Before the relays, so they start", "# coturn first:")
      .replaceAll("/var/lib/", `${host.root}/var/lib/`)
      .replace("SECONDS + 60", "SECONDS + 1");
    const result = spawnSync(
      BASH,
      [
        "-c",
        [
          ...PRELUDE,
          `LIBEXEC='${relay}'`,
          `BUDGET_GB='${value}'`,
          step,
          'echo "RELAYS_PAUSED=$RELAYS_PAUSED"',
        ].join("\n"),
      ],
      {
        encoding: "utf8",
        env: { ...host.env, PATH: `${bin}:${process.env.PATH}` },
      },
    );
    return {
      ...result,
      calls: readFileSync(calls, "utf8").trim().split("\n"),
    };
  };
  const now = () => Math.floor(Date.now() / 1000);
  // What the service leaves after its first check, as a shell command.
  const writesCount = (host, applied = true) => {
    host.drive([
      {
        at: now(),
        sent: { eth0: 0 },
        failing: applied ? [] : [`try-restart ${COTURN}`],
      },
    ]);
    renameSync(host.count, join(host.root, "fresh"));
    return `cp '${join(host.root, "fresh")}' '${host.count}'`;
  };

  it("starts the service and waits for its first count", () => {
    const host = fixtureHost();
    const result = runStep(host, "10", writesCount(host));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(
      "the daily traffic budget: 0.00 GB sent in 24 hours, of a budget of 10.00 GB\n",
    );
    expect(result.stdout).toContain("RELAYS_PAUSED=0\n");
    expect(result.calls).toContain("enable alcove-relay-budget.service");
  });

  it("goes on with the relays paused where they are", () => {
    const host = fixtureHost();
    const service = writesCount(host);
    writeFileSync(host.paused, "");
    const result = runStep(host, "10", service);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("the relays are paused until");
    expect(result.stdout).toContain("RELAYS_PAUSED=1\n");
  });

  it("stops where the service cannot restart the relays", () => {
    const host = fixtureHost();
    const result = runStep(host, "10", writesCount(host, false));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "the daily traffic budget is not in force: systemctl has not restarted the relays",
    );
  });

  // The setting can have changed since that count, and a pause with it.
  it("does not take a count from before the service started for a new one", () => {
    const host = fixtureHost();
    host.drive([{ at: now(), sent: { eth0: 0 } }]);
    const result = runStep(host, "10");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("the traffic count was last written");
  });

  it("turns the service off and ends a pause where the setting is empty", () => {
    const host = fixtureHost();
    host.drive([{ at: now(), sent: { eth0: 0 } }]);
    writeFileSync(host.paused, "");
    const result = runStep(host, "");
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toEqual(["disable --now alcove-relay-budget.service"]);
    expect(existsSync(host.count)).toBe(false);
    expect(existsSync(host.paused)).toBe(false);
    expect(result.stdout).toContain(
      "so the relays have no daily traffic budget",
    );
  });

  it("does not wait for the WebSocket relay to answer in a pause", () => {
    const paused = install.indexOf(
      'if [ -n "$WEBSOCKET_NAME" ] && [ "$RELAYS_PAUSED" = 1 ]; then',
    );
    const otherwise = install.indexOf(
      'elif [ -n "$WEBSOCKET_NAME" ]; then',
      paused,
    );
    expect(paused).toBeGreaterThan(0);
    expect(otherwise).toBeGreaterThan(paused);
    expect(install.indexOf("websocket_deadline=")).toBeGreaterThan(otherwise);
  });

  // The wait for that answer, against a stub curl that never gets one and runs
  // `probe` at each request.
  const runWait = (host, { probe = ":", seconds = 120 } = {}) => {
    const bin = join(host.root, "bin");
    mkdirSync(bin);
    const probes = join(host.root, "curl.log");
    writeFileSync(probes, "");
    writeFileSync(
      join(bin, "curl"),
      [
        "#!/bin/bash",
        `echo probed >> '${probes}'`,
        probe,
        "printf 000",
        "",
      ].join("\n"),
    );
    chmodSync(join(bin, "curl"), 0o755);
    const step = slice(
      'if [ -n "$WEBSOCKET_NAME" ] && [ "$RELAYS_PAUSED" = 1 ]; then',
      'if [ "$SKIP_VERIFY" = 1 ]; then',
    )
      .replaceAll("/var/lib/", `${host.root}/var/lib/`)
      .replace("SECONDS + 120", `SECONDS + ${seconds}`);
    const result = spawnSync(
      BASH,
      [
        "-c",
        [
          ...PRELUDE,
          "WEBSOCKET_NAME=wsrelay.example",
          "WEBSOCKET_PORT=8446",
          "RELAYS_PAUSED=0",
          step,
          "echo went on",
        ].join("\n"),
      ],
      {
        encoding: "utf8",
        env: { PATH: `${bin}:${process.env.PATH}` },
        timeout: 20000,
      },
    );
    return {
      ...result,
      probed: readFileSync(probes, "utf8").trim().split("\n").length,
    };
  };

  it(
    "ends the wait for the WebSocket relay where a pause begins during it",
    { timeout: 30000 },
    () => {
      const host = fixtureHost();
      const pausesAtSecondProbe = `[ "$(grep -c . '${join(host.root, "curl.log")}')" -lt 2 ] || : > '${host.paused}'`;
      const result = runWait(host, { probe: pausesAtSecondProbe });
      expect(result.status, result.stderr).toBe(0);
      expect(result.probed).toBe(2);
      expect(result.stdout).toBe(
        "the WebSocket relay is paused at the daily traffic budget, so it was not started\nwent on\n",
      );
    },
  );

  it("stops where the WebSocket relay does not answer and there is no pause", () => {
    const result = runWait(fixtureHost(), { seconds: 1 });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(
      "the WebSocket relay did not answer on 127.0.0.1 port 8446 within 120 s",
    );
  });
});
