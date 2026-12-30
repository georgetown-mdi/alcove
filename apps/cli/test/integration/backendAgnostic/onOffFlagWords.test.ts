import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";
import { prepareForExchange } from "@alcove/exchange/exchange";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";

import { startCli } from "../../cliProcess";
import type { FinishedCli } from "../../cliProcess";
import { saveConfig } from "../../../src/config";
import { saveKeyFile } from "../../../src/keyFile";

// An on/off flag given a word, on the command line an operator types: what
// the run then keeps, writes or refuses. Filedrop only, since nothing here
// depends on the channel.

const INITIAL_SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const CSV_FIELDS = ["ssn", "last_name", "first_name", "date_of_birth"];
const CSV = `${CSV_FIELDS.join(",")}\n531247869,SMITH,JOHN,19900115\n`;
const PROVISION_ROWS = [
  {
    ssn: "223456789",
    last_name: "SMITH",
    first_name: "JOHN",
    date_of_birth: "19900115",
  },
];

let work: string;
let drop: string;

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "on-off-words-"));
  drop = path.join(work, "drop");
  fs.mkdirSync(drop);
});

afterEach(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

function partyFolder(name: string): string {
  const folder = path.join(work, name);
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "in.csv"), CSV);
  const prepared = prepareForExchange({}, "config", PROVISION_ROWS, CSV_FIELDS);
  const spec: ExchangeSpec = {
    connection: {
      channel: "filedrop",
      path: drop,
      options: { pollIntervalMs: 10 },
    },
    linkageTerms: prepared.linkageTerms,
    metadata: prepared.metadata,
  };
  saveConfig(path.join(folder, "alcove.yaml"), spec);
  saveKeyFile(path.join(folder, ".alcove.key"), {
    sharedSecret: INITIAL_SECRET,
  });
  return folder;
}

function alcove(cwd: string, args: string[]): Promise<FinishedCli> {
  return startCli({ cwd, args, timeoutMs: 80_000 }).finished;
}

test("--retain-files=yes on both sides keeps the exchange files", async () => {
  const runs = await Promise.all(
    ["a", "b"].map((name) =>
      alcove(partyFolder(name), [
        "exchange",
        "in.csv",
        "out",
        "--retain-files=yes",
        "--record=NO",
        "--identity",
        name,
        "--peer-timeout=60s",
      ]),
    ),
  );
  for (const { exitCode, stderr } of runs)
    expect({ exitCode, stderr }).toMatchObject({ exitCode: 0 });
  expect(fs.readdirSync(drop).length).toBeGreaterThan(0);
  for (const name of ["a", "b"])
    expect(fs.readdirSync(path.join(work, name, "out"))).toEqual([
      expect.stringMatching(/^alcove-results-/),
    ]);
}, 90_000);

test("--retain-files no is refused with nothing written and no partner contacted", async () => {
  const folder = partyFolder("a");
  const before = fs.readdirSync(folder);
  const { exitCode, stdout, stderr } = await alcove(folder, [
    "exchange",
    "in.csv",
    "--retain-files",
    "no",
  ]);
  expect({ exitCode, stdout, stderr: stderr.trim() }).toEqual({
    exitCode: 64,
    stdout: "",
    stderr:
      '--retain-files does not take "no" after a space. Write ' +
      "--retain-files=no, or ./no for a file or folder named no.",
  });
  expect(fs.readdirSync(folder)).toEqual(before);
  expect(fs.readdirSync(drop)).toEqual([]);
}, 90_000);

test("accept --review-only=yes accepts nothing, --consent-to-terms given or not", async () => {
  const inviter = path.join(work, "inviter");
  const partner = path.join(work, "partner");
  for (const folder of [inviter, partner]) fs.mkdirSync(folder);
  fs.writeFileSync(path.join(inviter, "in.csv"), CSV);
  const invited = await alcove(inviter, [
    "invite",
    "--identity",
    "Agency A",
    "in.csv",
  ]);
  expect(invited).toMatchObject({ exitCode: 0 });
  const invitation = path.join(work, "invitation.txt");
  fs.writeFileSync(invitation, invited.stdout.trim());

  const review = await alcove(partner, [
    "accept",
    "--review-only=yes",
    `@${invitation}`,
  ]);
  expect(review).toMatchObject({ exitCode: 0 });
  expect(JSON.parse(review.stdout)).toMatchObject({ status: "review" });
  const both = await alcove(partner, [
    "accept",
    "--review-only=yes",
    "--consent-to-terms",
    "--identity=Agency B",
    `@${invitation}`,
  ]);
  expect(both.exitCode).toBe(64);
  expect(both.stderr).toContain("--review-only does not take");
  expect(fs.readdirSync(partner)).toEqual([]);
}, 90_000);
