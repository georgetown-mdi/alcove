import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// demo-up.sh and demo-down.sh (infra/relay/aws/provision.md, The demo box),
// driven against a stub `aws` on PATH that answers as the AWS CLI's text output
// does. What EC2 does with the calls is the account's to measure.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASH = existsSync("/bin/bash") ? "/bin/bash" : "bash";
const INSTANCE = "i-00000000000000001";

const STUB = `#!/bin/sh
echo "$*" >> "$STUB/calls"
case "$*" in
  *"ec2 describe-instances --filters"*) printf '%s\\n' "$STUB_FOUND" ;;
  *"ec2 describe-instances"*State.Name*) echo "$STUB_STATE" ;;
  *"ec2 describe-instances"*PublicIpAddress*) echo 203.0.113.9 ;;
  *"ec2 start-instances"* | *"ec2 stop-instances"* | *"ec2 wait"*) ;;
  *) echo "the stub has no $*" >&2; exit 252 ;;
esac
`;

const tmpDirs = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop(), { recursive: true, force: true });
  }
});

const run = (script, { found = INSTANCE, state = "stopped" } = {}) => {
  const root = mkdtempSync(join(tmpdir(), "demo-box-"));
  tmpDirs.push(root);
  writeFileSync(join(root, "aws"), STUB);
  chmodSync(join(root, "aws"), 0o755);
  writeFileSync(join(root, "calls"), "");
  writeFileSync(
    join(root, "env"),
    "ALCOVE_DEMO_PROFILE=workload\nALCOVE_DEMO_REGION=us-west-2\n",
  );
  const result = spawnSync(
    BASH,
    [resolve(repoRoot, "infra/relay/aws", script)],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${root}:${process.env.PATH}`,
        ALCOVE_DEMO_ENV: join(root, "env"),
        STUB: root,
        STUB_FOUND: found,
        STUB_STATE: state,
      },
    },
  );
  return { ...result, calls: readFileSync(join(root, "calls"), "utf8") };
};

describe.each([
  ["demo-up.sh", "stopped", `ec2 start-instances --instance-ids ${INSTANCE}`],
  ["demo-down.sh", "running", `ec2 stop-instances --instance-ids ${INSTANCE}`],
])("%s", (script, state, change) => {
  it("acts on the instance that has the demo box's tags", () => {
    const { status, calls } = run(script, { state });
    expect(status).toBe(0);
    expect(calls).toContain(change);
    const demo = readFileSync(
      resolve(repoRoot, "infra/relay-cloud/demo.tf"),
      "utf8",
    );
    const name = /tags = \{\s*Name = "([^"]+)"/.exec(demo)?.[1];
    expect(calls).toContain(`Name=tag:Name,Values=${name} `);
    expect(calls).toContain("Name=tag:alcove:root,Values=relay ");
  });

  it.each([
    ["no instance named sftp-demo", ""],
    ["more than one instance is named sftp-demo", `${INSTANCE}\ti-2`],
  ])("changes nothing where %s", (reason, found) => {
    const { status, stderr, calls } = run(script, { found, state });
    expect(status).toBe(1);
    expect(stderr).toContain(reason);
    expect(calls).not.toMatch(/start-instances|stop-instances/);
  });
});

it("demo-up.sh prints only the address on stdout", () => {
  expect(run("demo-up.sh").stdout).toBe("203.0.113.9\n");
});
