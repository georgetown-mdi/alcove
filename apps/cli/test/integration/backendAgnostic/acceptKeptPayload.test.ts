import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, expect, test } from "vitest";
import type { MockInstance } from "vitest";
import YAML from "yaml";
import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { prepareForExchange } from "@alcove/exchange/exchange";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { Payload } from "@alcove/linkage-terms/linkageTermsSchema";

import { buildCli } from "../../../src/cliParser";
import { saveConfig } from "../../../src/config";
import { loadKeyFile, saveKeyFile } from "../../../src/keyFile";
import { captureProcessExit } from "../../exitCapture";

// `alcove accept URL INVITATION INPUT_FILE` over a kept configuration whose
// payload lists and the invitation's agree without being the same, driven
// through the real yargs builder and handler against a partner running
// `alcove exchange`. The run states the configuration's own lists whether or
// not a key is stored beside it. Filedrop only, since nothing here depends on
// the channel.

const INVITED_SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const STORED_SECRET = `${"B".repeat(42)}A`;

const LINKED: Metadata = [
  { name: "ssn", type: "ssn", role: "linkage", isPayload: false },
  { name: "last_name", type: "last_name", role: "linkage", isPayload: false },
  { name: "first_name", type: "first_name", role: "linkage", isPayload: false },
  {
    name: "date_of_birth",
    type: "date_of_birth",
    role: "linkage",
    isPayload: false,
  },
];
const sending = (name: string): Metadata => [
  ...LINKED,
  { name, type: "other", role: "payload", isPayload: true },
];

const termsNaming = (identity: string) =>
  prepareForExchange(
    { metadata: LINKED },
    identity,
    [
      {
        ssn: "223456789",
        last_name: "SMITH",
        first_name: "JOHN",
        date_of_birth: "19900115",
      },
    ],
    LINKED.map(({ name }) => name),
  ).linkageTerms;

const ACCEPTOR_CSV =
  "ssn,last_name,first_name,date_of_birth,program\n" +
  "531247869,SMITH,JOHN,19900115,housing\n" +
  "234567891,JONES,MARY,19850623,food\n";
const INVITER_CSV =
  "ssn,last_name,first_name,date_of_birth,caseworker\n" +
  "531247869,SMITH,JOHN,19900115,Lee\n" +
  "456789012,WHITE,JAMES,19880520,Diaz\n";

let work: string;
let exitSpy: MockInstance<typeof process.exit>;

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-accept-payload-"));
  exitSpy = captureProcessExit();
});

afterEach(() => {
  exitSpy.mockRestore();
  fs.rmSync(work, { recursive: true, force: true });
});

const runCli = (argv: string[]): Promise<unknown> =>
  buildCli(argv).exitProcess(false).fail(false).parseAsync();

function resultHeader(dir: string): string[] {
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.startsWith("alcove-results-"));
  expect(files).toHaveLength(1);
  const [header, ...rows] = fs
    .readFileSync(path.join(dir, files[0]), "utf8")
    .trimEnd()
    .split("\n");
  expect(rows).toHaveLength(1);
  return header.split(",");
}

const PROGRAM = [{ name: "program" }];
const CASEWORKER = [{ name: "caseworker" }];

const cases: Array<{
  name: string;
  /** The kept configuration's payload block and metadata. */
  kept: Payload | undefined;
  metadata: Metadata | undefined;
  /** The inviter's payload block, which its invitation states, and metadata. */
  inviter: Payload | undefined;
  inviterMetadata: Metadata | undefined;
  /** The payload block in the kept configuration afterward. */
  after: Payload;
  acceptorSends?: true;
  inviterSends?: true;
}> = [
  {
    name: "an empty receive list against an invitation stating no send",
    kept: { receive: [] },
    metadata: LINKED,
    inviter: undefined,
    inviterMetadata: undefined,
    after: { receive: [] },
  },
  {
    name: "an empty receive list, with no metadata, against an invitation stating no send",
    kept: { receive: [] },
    metadata: undefined,
    inviter: { receive: [] },
    inviterMetadata: undefined,
    after: { receive: [] },
  },
  {
    name: "an unset send against an invitation asking for what the metadata sends",
    kept: { receive: [] },
    metadata: sending("program"),
    inviter: { receive: PROGRAM },
    inviterMetadata: LINKED,
    after: { receive: [] },
    acceptorSends: true,
  },
  {
    name: "a stated send naming another column against an invitation asking for what the metadata sends",
    kept: { send: [{ name: "town" }], receive: [] },
    metadata: sending("program"),
    inviter: { receive: PROGRAM },
    inviterMetadata: LINKED,
    after: { send: [{ name: "town" }], receive: [] },
    acceptorSends: true,
  },
  {
    name: "a stated send and a named receive list, their descriptions its own",
    kept: {
      send: [{ name: "program", description: "The program enrolled in." }],
      receive: [
        { name: "caseworker", description: "The caseworker assigned." },
      ],
    },
    metadata: sending("program"),
    inviter: { send: CASEWORKER, receive: PROGRAM },
    inviterMetadata: sending("caseworker"),
    after: {
      send: [{ name: "program", description: "The program enrolled in." }],
      receive: [
        { name: "caseworker", description: "The caseworker assigned." },
      ],
    },
    acceptorSends: true,
    inviterSends: true,
  },
  {
    name: "no payload block against an invitation stating none, which the run fills",
    kept: undefined,
    metadata: LINKED,
    inviter: undefined,
    inviterMetadata: undefined,
    after: { receive: [] },
  },
];

test.each(
  cases.flatMap((entry) => [
    { ...entry, key: "a stored key", storesKey: true },
    { ...entry, key: "no stored key", storesKey: false },
  ]),
)(
  "an online acceptance over a kept configuration with $key and $name completes for both parties",
  async ({
    kept,
    metadata,
    inviter,
    inviterMetadata,
    after,
    acceptorSends = false,
    inviterSends = false,
    storesKey,
  }) => {
    const at = (name: string) => path.join(work, name);
    fs.mkdirSync(at("drop"));
    fs.writeFileSync(at("acceptor.csv"), ACCEPTOR_CSV);
    fs.writeFileSync(at("inviter.csv"), INVITER_CSV);
    const connection = {
      channel: "filedrop" as const,
      path: at("drop"),
      options: { pollIntervalMs: 1 },
    };
    saveConfig(at("acceptor.yaml"), {
      connection,
      linkageTerms: {
        ...termsNaming("acceptor"),
        ...(kept !== undefined && { payload: kept }),
      },
      ...(metadata !== undefined && { metadata }),
    });
    if (storesKey)
      saveKeyFile(at("acceptor.key"), { sharedSecret: STORED_SECRET });
    const inviterTerms = {
      ...termsNaming("inviter"),
      ...(inviter !== undefined && { payload: inviter }),
    };
    saveConfig(at("inviter.yaml"), {
      connection,
      linkageTerms: inviterTerms,
      ...(inviterMetadata !== undefined && { metadata: inviterMetadata }),
    });
    saveKeyFile(at("inviter.key"), { sharedSecret: INVITED_SECRET });
    const invitation = await encodeInvitation({
      version: "1",
      linkageTerms: inviterTerms,
      sharedSecret: INVITED_SECRET,
      expires: new Date(Date.now() + 3_600_000).toISOString(),
    });
    const run = (party: string, out: string) => [
      at(`${party}.csv`),
      at(out),
      "--config-file",
      at(`${party}.yaml`),
      "--key-file",
      at(`${party}.key`),
      "--no-record",
      "--peer-timeout",
      "30s",
      "--polling-frequency",
      "10ms",
      "--log-level",
      "silent",
    ];

    const settled = await Promise.allSettled([
      runCli([
        "accept",
        pathToFileURL(at("drop")).href,
        invitation,
        "--consent-to-terms",
        ...run("acceptor", "accepted"),
      ]),
      runCli(["exchange", ...run("inviter", "partner")]),
    ]);

    expect(settled.map(({ status }) => status)).toEqual([
      "fulfilled",
      "fulfilled",
    ]);
    expect(exitSpy.mock.calls.filter(([code]) => code !== 0)).toEqual([]);
    expect(resultHeader(at("partner")).includes("program")).toBe(acceptorSends);
    expect(resultHeader(at("accepted")).includes("caseworker")).toBe(
      inviterSends,
    );
    expect(
      parseExchangeSpec(
        YAML.parse(fs.readFileSync(at("acceptor.yaml"), "utf8")),
      ).linkageTerms.payload,
    ).toEqual(after);
    expect(loadKeyFile(at("acceptor.key"))?.sharedSecret).toBe(
      loadKeyFile(at("inviter.key"))?.sharedSecret,
    );
  },
  90_000,
);
