import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, expect, test } from "vitest";
import YAML from "yaml";

import { defaultStepsForType } from "@alcove/standardization/builtInStandardization";

import { describeCliRun, startCli } from "../../cliProcess";

import type { FinishedCli, RunningCli } from "../../cliProcess";

/**
 * Accepting terms that match on a common ID, with an input file whose ID
 * column has a name that does not give it that type: the command
 * `alcove invite` prints writes the configuration and key file, and once the
 * operator sets the column's type there, `alcove exchange` runs from them.
 * Every step is a real child process.
 */

const DEADLINE_MS = 90_000;
const TEST_TIMEOUT_MS = 240_000;

// The ID is written differently on each side, so a match shows it was cleaned
// as a common ID is.
const INVITER_CSV =
  "plan_code,last_name\n" + "ab-12,Jones\n" + "0099x,Lee\n" + "zz1,Kim\n";
const ACCEPTOR_CSV =
  "member_no,last_name,notes\n" +
  "QQ7,Adams,n1\n" +
  "AB12,Jones,n2\n" +
  "0099 X,Lee,n3\n";

let work: string;
let share: string;
let inviterDir: string;
let acceptorDir: string;
const parties: Array<RunningCli> = [];

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-common-id-"));
  share = path.join(work, "share");
  inviterDir = path.join(work, "inviter");
  acceptorDir = path.join(work, "acceptor");
  for (const dir of [share, inviterDir, acceptorDir]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(inviterDir, "input.csv"), INVITER_CSV);
  fs.writeFileSync(path.join(acceptorDir, "input.csv"), ACCEPTOR_CSV);
});

afterEach(async () => {
  await Promise.all(parties.splice(0).map((running) => running.stop()));
  fs.rmSync(work, { recursive: true, force: true });
}, 30_000);

async function run(
  cwd: string,
  args: string[],
  eventStream = false,
): Promise<FinishedCli> {
  const running = startCli({ args, cwd, timeoutMs: DEADLINE_MS, eventStream });
  parties.push(running);
  const finished = await running.finished;
  expect(finished.exitCode, describeCliRun(args[0], finished)).toBe(0);
  return finished;
}

function editConfig(dir: string, edit: (doc: YAML.Document) => void): void {
  const file = path.join(dir, "alcove.yaml");
  const doc = YAML.parseDocument(fs.readFileSync(file, "utf8"));
  edit(doc);
  fs.writeFileSync(file, doc.toString());
}

/** Mint an invitation matching on a common ID and last name, saved as the
 * acceptor's `invitation.txt`, over the configuration `edit` leaves. */
async function invite(
  edit: (doc: YAML.Document) => void = () => undefined,
): Promise<FinishedCli> {
  await run(inviterDir, [
    "init",
    "--identity",
    "Agency A",
    pathToFileURL(share).href,
    "input.csv",
  ]);
  editConfig(inviterDir, (doc) => {
    doc.set("metadata", [
      {
        name: "plan_code",
        type: "common_id",
        role: "linkage",
        is_payload: false,
      },
      {
        name: "last_name",
        type: "last_name",
        role: "linkage",
        is_payload: false,
      },
    ]);
    doc.delete("standardization");
    doc.setIn(
      ["linkage_terms", "linkage_fields"],
      [
        { name: "plan code", type: "common_id" },
        { name: "last_name", type: "last_name" },
      ],
    );
    doc.setIn(
      ["linkage_terms", "linkage_keys"],
      [
        {
          name: "plan code and last name",
          elements: [{ field: "plan code" }, { field: "last_name" }],
        },
      ],
    );
    edit(doc);
  });
  const minted = await run(inviterDir, ["invite", "input.csv"]);
  fs.writeFileSync(path.join(acceptorDir, "invitation.txt"), minted.stdout);
  return minted;
}

const SET_TYPE_STEP =
  "the invitation's terms match on a column of type common_id, and no column " +
  "of your input file has that type. In the metadata block of ./alcove.yaml, " +
  "set type: common_id and role: linkage on the column to match on, then run " +
  "'alcove exchange' with your input file.";

/** The edit {@link SET_TYPE_STEP} names, and nothing else. */
function setMemberNumberType(): void {
  editConfig(acceptorDir, (doc) => {
    const metadata = doc.get("metadata") as YAML.YAMLSeq<YAML.YAMLMap>;
    const entry = metadata.items.find(
      (item) => item.get("name") === "member_no",
    );
    expect(entry).toBeDefined();
    entry?.set("type", "common_id");
    entry?.set("role", "linkage");
  });
}

function resultRows(dir: string): Array<string> {
  const out = path.join(dir, "out");
  const results = fs
    .readdirSync(out)
    .filter((name) => /^alcove-results-.*\.csv$/.test(name));
  expect(results).toHaveLength(1);
  return fs.readFileSync(path.join(out, results[0]), "utf8").trim().split("\n");
}

async function exchangeFromBothSides(): Promise<void> {
  const args = ["exchange", "--peer-timeout", "60s", "input.csv", "out/"];
  await Promise.all([run(inviterDir, args), run(acceptorDir, args)]);
  // The acceptor's own rows 1 and 2 are the inviter's rows 0 and 1.
  expect(resultRows(acceptorDir).slice(1).sort()).toEqual(["1,0", "2,1"]);
}

test(
  "the accept command invite prints writes files that run once the column's type is set",
  async () => {
    const minted = await invite();
    expect(minted.stderr).toContain(
      "  alcove accept --identity <YOUR NAME, YOUR ORGANIZATION> " +
        '"@<INVITATION FILE>" <INPUT_FILE>\n',
    );

    const accepted = await run(acceptorDir, [
      "accept",
      "--consent-to-terms",
      "--identity",
      "Agency B",
      "@invitation.txt",
      "input.csv",
    ]);
    expect(accepted.stderr).toContain(SET_TYPE_STEP);
    expect(fs.existsSync(path.join(acceptorDir, ".alcove.key"))).toBe(true);

    setMemberNumberType();
    // The invitation names the shared folder without its path, which the
    // acceptance says to fill in.
    editConfig(acceptorDir, (doc) => doc.setIn(["connection", "path"], share));
    await exchangeFromBothSides();
  },
  TEST_TIMEOUT_MS,
);

test(
  "the URL form stops the same way before contacting anything, and its files run once the type is set",
  async () => {
    await invite();
    const accepted = await run(
      acceptorDir,
      [
        "accept",
        "--consent-to-terms",
        "--event-stream",
        "--identity",
        "Agency B",
        pathToFileURL(share).href,
        "@invitation.txt",
        "input.csv",
      ],
      true,
    );
    expect(accepted.stderr).toContain(
      `this acceptance did not run the exchange: ${SET_TYPE_STEP}`,
    );
    expect(accepted.stderr).not.toContain("to conduct the exchange");
    expect(accepted.fd3).toBe("");
    expect(fs.readdirSync(share)).toEqual([]);

    setMemberNumberType();
    await exchangeFromBothSides();
  },
  TEST_TIMEOUT_MS,
);

const ACCEPTOR_IDS_CSV =
  "case_no,CIN,last_name\n" +
  "C-1,QQ7,Adams\n" +
  "c2,AB12,Jones\n" +
  "C 3,0099 X,Lee\n";
const INVITER_IDS_CSV =
  "plan_code,case_number,last_name\n" +
  "ab-12,C2,Jones\n" +
  "0099x,C3,Lee\n" +
  "zz1,C9,Kim\n";

/** Accept by URL over an invitation declaring two common IDs, whose one key
 * matches on `keyFields`. */
async function acceptTwoIds(
  keyName: string,
  keyFields: Array<string>,
): Promise<FinishedCli> {
  fs.writeFileSync(path.join(inviterDir, "input.csv"), INVITER_IDS_CSV);
  fs.writeFileSync(path.join(acceptorDir, "input.csv"), ACCEPTOR_IDS_CSV);
  await invite((doc) => {
    doc.set(
      "metadata",
      [
        { name: "plan_code", type: "common_id" },
        { name: "case_number", type: "common_id" },
        { name: "last_name", type: "last_name" },
      ].map((column) => ({ ...column, role: "linkage", is_payload: false })),
    );
    doc.set("standardization", [
      {
        output: "plan code",
        input: "plan_code",
        steps: defaultStepsForType("common_id"),
      },
      {
        output: "case",
        input: "case_number",
        steps: defaultStepsForType("common_id"),
      },
      {
        output: "last_name",
        input: "last_name",
        steps: defaultStepsForType("last_name"),
      },
    ]);
    doc.setIn(
      ["linkage_terms", "linkage_fields"],
      [
        { name: "plan code", type: "common_id" },
        { name: "case", type: "common_id" },
        { name: "last_name", type: "last_name" },
      ],
    );
    doc.setIn(
      ["linkage_terms", "linkage_keys"],
      [
        {
          name: keyName,
          elements: keyFields.map((field) => ({ field })),
        },
      ],
    );
  });

  return run(acceptorDir, [
    "accept",
    "--consent-to-terms",
    "--identity",
    "Agency B",
    pathToFileURL(share).href,
    "@invitation.txt",
    "input.csv",
  ]);
}

/** Give each field its column, in the two blocks the acceptance names. */
function setColumns(columns: ReadonlyMap<string, string>): void {
  editConfig(acceptorDir, (doc) => {
    const cleaning = doc.get("standardization") as YAML.YAMLSeq<YAML.YAMLMap>;
    for (const entry of cleaning.items) {
      const column = columns.get(String(entry.get("output")));
      if (column !== undefined) entry.set("input", column);
    }
    const metadata = doc.get("metadata") as YAML.YAMLSeq<YAML.YAMLMap>;
    for (const entry of metadata.items)
      if ([...columns.values()].includes(String(entry.get("name")))) {
        entry.set("type", "common_id");
        entry.set("role", "linkage");
      }
  });
}

test(
  "several common IDs: the files written name each field to give a column, are refused until each has one, and then run",
  async () => {
    const accepted = await acceptTwoIds("both IDs and last name", [
      "plan code",
      "case",
      "last_name",
    ]);
    expect(accepted.stderr).toContain(
      "this acceptance did not run the exchange: nothing states which column " +
        "of your input file each of these common_id fields of the invitation " +
        "reads:\n  - plan code\n  - case\nIn ./alcove.yaml, find each field's " +
        "entry in the standardization block by its output, and set its input " +
        "to the name of your column.",
    );
    expect(fs.readdirSync(share)).toEqual([]);

    const early = startCli({
      args: ["exchange", "input.csv", "out/"],
      cwd: acceptorDir,
      timeoutMs: DEADLINE_MS,
    });
    parties.push(early);
    const refused = await early.finished;
    expect(refused.exitCode).not.toBe(0);
    expect(refused.stderr).toContain(
      "still has a REPLACE_WITH_... placeholder as standardization[1].input",
    );
    expect(fs.readdirSync(share)).toEqual([]);

    setColumns(
      new Map([
        ["plan code", "CIN"],
        ["case", "case_no"],
      ]),
    );
    await exchangeFromBothSides();
  },
  TEST_TIMEOUT_MS,
);

test(
  "several common IDs, one read by no key: only the other is named, and the files run once it has a column",
  async () => {
    const accepted = await acceptTwoIds("case and last name", [
      "case",
      "last_name",
    ]);
    expect(accepted.stderr).toContain(
      "each of these common_id fields of the invitation reads:\n  - case\nIn ",
    );
    setColumns(new Map([["case", "case_no"]]));
    await exchangeFromBothSides();
  },
  TEST_TIMEOUT_MS,
);
