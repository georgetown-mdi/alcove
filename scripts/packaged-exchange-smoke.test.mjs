import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  SHARED_RECORDS,
  checkMatchedRows,
  withoutInvitations,
} from "./packaged-exchange-smoke.mjs";

// Driven against a stub CLI that writes what a good run writes, but for the
// answers a case overrides. What an installed alcove does is
// native_package.yaml's to show.

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(here, "packaged-exchange-smoke.mjs");
const INVITATION = "Ab-_".repeat(80);

const STUB_CLI = `
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
const answers = JSON.parse(process.env.STUB_ANSWERS);
const [command] = process.argv.slice(2);
const party = readFileSync("input.csv", "utf8").includes("Person_ID")
  ? "inviter"
  : "acceptor";
console.error("stub " + party + " ran " + command);
if (command === "invite") {
  console.error("alcove accept " + answers.invitation);
  console.log(answers.invitation);
  if (answers.invitationTwice) console.log(answers.invitation);
}
if (command === "invite" || command === "accept")
  writeFileSync("alcove.yaml", "connection:\\n  channel: sftp\\nversion: 1\\n");
if (command === "check") {
  const connection = readFileSync("alcove.yaml", "utf8");
  console.error(connection);
  process.exitCode = answers.checkStatus;
}
if (command === "exchange") {
  console.error("the key was " + answers.invitation);
  mkdirSync("results");
  writeFileSync("results/alcove-results-1.csv", answers.results[party]);
  if (party === "acceptor") process.exitCode = answers.exchangeStatus;
}
`;

const resultText = (role, eol = "\n") =>
  [
    `${role === "inviter" ? "Person_ID" : "Client_ID"},partner_row,Zip`,
    ...SHARED_RECORDS.map(
      ({ id, inviterRow, acceptorRow }) =>
        `${id},${role === "inviter" ? acceptorRow : inviterRow},94024`,
    ),
    "",
  ].join(eol);

const GOOD = {
  invitation: INVITATION,
  checkStatus: 0,
  exchangeStatus: 0,
  results: {
    inviter: resultText("inviter"),
    acceptor: resultText("acceptor"),
  },
};

let stubDirectory;
let stub;

beforeAll(() => {
  stubDirectory = mkdtempSync(join(tmpdir(), "alcove-packaged-smoke-"));
  stub = join(stubDirectory, "alcove.mjs");
  writeFileSync(stub, STUB_CLI);
});

afterAll(() => {
  rmSync(stubDirectory, { recursive: true, force: true });
});

function smoke(answers = {}) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [SCRIPT, process.execPath, stub],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        STUB_ANSWERS: JSON.stringify({ ...GOOD, ...answers }),
      },
    },
  );
  return { status, output: `${stdout}${stderr}` };
}

describe("packaged-exchange-smoke.mjs", () => {
  it("passes when both parties match the shared records on every channel", () => {
    const { status, output } = smoke();
    expect(output).toContain("3 passed, 0 failed");
    expect(output).not.toContain("stub inviter");
    expect(status).toBe(0);
  }, 60_000);

  it("runs every channel and shows both parties' output, without the invitation, when one exits non-zero", () => {
    const { status, output } = smoke({ exchangeStatus: 69 });
    expect(output).toContain("0 passed, 3 failed");
    expect(output).toContain("the inviter's alcove exchange exited 0");
    expect(output).toContain("the acceptor's alcove exchange exited 69");
    expect(output).toContain("stub inviter ran exchange");
    expect(output).toContain("stub acceptor ran exchange");
    expect(output).toContain("the key was <invitation withheld>");
    expect(output).not.toContain(INVITATION);
    expect(status).toBe(1);
  }, 60_000);

  it("withholds the invitation when the invite output holds it on two lines", () => {
    const { status, output } = smoke({ invitationTwice: true });
    expect(output).toContain(
      "expected exactly one invitation in the invite output, found 2",
    );
    expect(output).toContain("<invitation withheld>");
    expect(output).not.toContain(INVITATION);
    expect(status).toBe(1);
  }, 60_000);

  it("fails on a wrong result though both parties exit 0", () => {
    const { status, output } = smoke({
      results: { ...GOOD.results, acceptor: resultText("inviter") },
    });
    expect(output).toContain("the acceptor's result starts with the columns");
    expect(status).toBe(1);
  }, 60_000);

  it("fails on a configuration alcove check reports a problem in, naming each channel's connection", () => {
    const { status, output } = smoke({ checkStatus: 78 });
    expect(output).toContain("the inviter's alcove check exited 78");
    for (const channel of ["filedrop", "sftp", "webrtc"])
      expect(output).toContain(`channel: ${channel}`);
    expect(status).toBe(1);
  }, 60_000);

  it("refuses to run without a command", () => {
    const { status, stderr } = spawnSync(process.execPath, [SCRIPT], {
      encoding: "utf8",
    });
    expect(stderr).toContain("Usage:");
    expect(status).toBe(2);
  });
});

describe("the known answer", () => {
  it("is the records the two test_data files share, at their rows", () => {
    const ids = (name) =>
      readFileSync(resolve(here, "../test_data", name), "utf8")
        .trim()
        .split(/\r?\n/)
        .slice(1)
        .map((line) => line.split(",")[0]);
    const acceptorIds = ids("fake_data_2.csv");
    const shared = ids("fake_data_1.csv").flatMap((id, inviterRow) => {
      const acceptorRow = acceptorIds.indexOf(id);
      return acceptorRow === -1 ? [] : [{ id, inviterRow, acceptorRow }];
    });
    expect(SHARED_RECORDS).toEqual(shared);
  });

  it("accepts a result with either line ending", () => {
    for (const eol of ["\n", "\r\n"])
      expect(() =>
        checkMatchedRows(resultText("inviter", eol), "inviter"),
      ).not.toThrow();
  });

  it("refuses a missing, an extra and a wrongly paired row", () => {
    const lines = resultText("inviter").trimEnd().split("\n");
    const [header, first, ...rest] = lines;
    for (const changed of [
      [header, ...rest],
      [...lines, "186308354,0,94040"],
      [header, first.replace(",10,", ",11,"), ...rest],
    ])
      expect(() => checkMatchedRows(changed.join("\n"), "inviter")).toThrow(
        /the inviter's result matched/,
      );
  });
});

describe("withoutInvitations", () => {
  it("replaces an invitation wherever it stands in the text", () => {
    expect(withoutInvitations(`run 'alcove accept ${INVITATION}'`)).toBe(
      "run 'alcove accept <invitation withheld>'",
    );
  });
});
