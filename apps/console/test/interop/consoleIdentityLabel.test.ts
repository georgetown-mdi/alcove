import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";

import { PLACEHOLDER_IDENTITY } from "@alcove/linkage-terms/partyIdentityLabel";
import {
  cliEntry,
  expectCliSucceeded,
  invitationFrom,
  startCli,
} from "@alcove/testkit/cliParty";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { acceptArgv } from "@jobs/acceptChild";
import {
  runSigningFingerprint,
  signingIdentityPath,
} from "@jobs/signingIdentity";

// The label the operator typed reaches the real CLI exactly, whatever quotes
// it holds, over a working folder whose alcove.yaml names another party.

const CLI_INVOCATION_TIMEOUT_MS = 120_000;

const LABELS = [
  '""',
  "''",
  '" "',
  '"Agency A"',
  "'Agency A'",
  'Agency "A',
  "-Agency A",
];

const { scratchDir, cleanup } = trackScratchDirs();

let dataRoot: string;

beforeEach(() => {
  dataRoot = scratchDir("label-data");
});

afterEach(cleanup);

describe("the name the console gives its signing key", () => {
  beforeEach(() => {
    fs.writeFileSync(
      path.join(dataRoot, "alcove.yaml"),
      "linkage_terms:\n  identity: Evil Partner\n",
    );
  });

  const make = (identityLabel: string) =>
    runSigningFingerprint({
      binaryPath: cliEntry,
      dataRoot,
      identityPath: signingIdentityPath(dataRoot),
      identityLabel,
    });

  test.each(LABELS)("is %j as typed", async (label) => {
    expect(await make(label)).toMatchObject({
      kind: "ok",
      created: true,
      boundIdentity: label,
    });
  });

  test("a label the CLI refuses makes no key", async () => {
    expect(await make(PLACEHOLDER_IDENTITY)).toEqual({ kind: "refused" });
    expect(fs.existsSync(signingIdentityPath(dataRoot))).toBe(false);
  });
});

describe("the name the console accepts an invitation under", () => {
  test.each(['"Agency B"', "''"])(
    "is %j as typed",
    async (identity) => {
      const inviterFolder = scratchDir("label-inviter");
      const inputName = "input.csv";
      for (const folder of [inviterFolder, dataRoot])
        fs.writeFileSync(
          path.join(folder, inputName),
          "ssn,last_name,date_of_birth\n111223333,smith,1990-01-01\n",
        );
      const invite = await startCli({
        args: ["invite", "--identity", "Agency A", inputName],
        cwd: inviterFolder,
        timeoutMs: CLI_INVOCATION_TIMEOUT_MS,
      });
      expectCliSucceeded(invite, "invite");
      const invitationPath = path.join(dataRoot, "invitation");
      fs.writeFileSync(invitationPath, invitationFrom(invite));
      const configPath = path.join(dataRoot, "alcove.yaml");
      expectCliSucceeded(
        await startCli({
          args: acceptArgv({
            binaryPath: cliEntry,
            configPath,
            keyPath: path.join(dataRoot, ".alcove.key"),
            invitationPath,
            inputPath: path.join(dataRoot, inputName),
            identity,
            connectionArgv: [],
          }).slice(1),
          cwd: dataRoot,
          timeoutMs: CLI_INVOCATION_TIMEOUT_MS,
        }),
        "accept",
      );
      expect(parseYaml(fs.readFileSync(configPath, "utf8"))).toHaveProperty(
        "linkage_terms.identity",
        identity,
      );
    },
    2 * CLI_INVOCATION_TIMEOUT_MS,
  );
});
