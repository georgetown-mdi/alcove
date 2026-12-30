import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { parse as parseYaml } from "yaml";

import { disclosedColumnNames } from "@alcove/linkage-terms/metadata";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";

import {
  acceptorColumnsEditorState,
  acceptorInitialColumnsState,
  acceptorLaunchPayload,
} from "@exchange/acceptorColumnsModel";
import { acceptanceEdit } from "@jobs/acceptChild";
import { acceptanceIntentFor } from "@psi/jobClient/serverJobExchangeDriver";
import { acceptorServerJobConfig } from "@console/consoleAcceptorRun";
import { editOwnSettings } from "@jobs/ownSettingsEdit";
import { jobExchangeIntentSchema } from "@alcove/console-job-api/intentSchemas";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { acceptedConfigDocument } from "../utils/jobFixtures";

import type { AcceptorColumnsState } from "@exchange/acceptorColumnsModel";
import type { AcceptorDataEdits } from "@psi/acceptInvitation";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { ServerJobExchangeTransport } from "@psi/jobClient/serverJobExchangeDriver";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

// The inviter-perspective terms an accepted invitation holds: the inviter is
// the identity, it SENDS `program_code` and REQUESTS nothing back, and it shares
// the result with the acceptor.
const inviterTerms: LinkageTerms = {
  version: "1.0.0",
  identity: "County Health Department",
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: false, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [
    { name: "firstName", type: "first_name" },
    { name: "lastName", type: "last_name" },
  ],
  linkageKeys: [
    { name: "first", elements: [{ field: "firstName" }] },
    { name: "last", elements: [{ field: "lastName" }] },
  ],
  payload: {
    send: [{ name: "program_code" }],
  },
};

const INVITATION_REFERENCE = "00000000-0000-4000-8000-000000000001";

// The acceptor's OWN authored column metadata (its own CSV namespace). `secret`
// is roled `ignored`, and `notes` is a plain payload column the operator chose to
// disclose. The console's CLI must honor it rather than inferring metadata from
// the column names -- inference would default the unrecognized `secret` column
// to disclosed payload.
const editedMetadata: Metadata = [
  { name: "first_name", type: "first_name", role: "linkage", isPayload: false },
  { name: "last_name", type: "last_name", role: "linkage", isPayload: false },
  { name: "notes", type: "other", role: "payload", isPayload: true },
  { name: "secret", type: "other", role: "ignored", isPayload: true },
];

const editedStandardization: Standardization = [
  {
    output: "firstName",
    input: "first_name",
    steps: [{ function: "trim" }, { function: "to_lowercase" }],
  },
];

const edits: AcceptorDataEdits = {
  metadata: editedMetadata,
  standardization: editedStandardization,
};

const workFile = { kind: "workFile" as const, name: "clients.csv" };

function configFor(
  transport: ServerJobExchangeTransport = { channel: "filedrop" },
) {
  return acceptorServerJobConfig({
    deduplicate: false,
    invitationReference: INVITATION_REFERENCE,
    acceptorName: "Accepting Org",
    edits,
    inputSource: workFile,
    transport,
  });
}

describe("acceptorServerJobConfig includes the party's own field delimiter", () => {
  // The accepting seat offers the same control the inviting one does, and the
  // console runs the accept at a separate invocation, so a choice held only in
  // the browser would read the mounted file with commas.
  test("holds the operator's choice for the driver to state in the intent", () => {
    const config = acceptorServerJobConfig({
      deduplicate: false,
      invitationReference: INVITATION_REFERENCE,
      acceptorName: "Accepting Org",
      edits,
      inputSource: workFile,
      transport: { channel: "filedrop" },
      csvDelimiter: ";",
    });
    expect(config.csvDelimiter).toBe(";");
  });

  test("holds none when the operator named none", () => {
    expect(configFor().csvDelimiter).toBeUndefined();
  });
});

describe("acceptorServerJobConfig", () => {
  test("threads a console workFile reference through as the input source verbatim", () => {
    const reference = {
      ...workFile,
      sizeBytes: 4096,
      modifiedAt: 1_700_000_000_000,
    };
    const config = acceptorServerJobConfig({
      deduplicate: false,
      invitationReference: INVITATION_REFERENCE,
      acceptorName: "Accepting Org",
      edits,
      inputSource: reference,
      transport: { channel: "filedrop" },
    });
    expect(config.inputSource).toEqual(reference);
  });

  test("has the operator's authored metadata and standardization edits", () => {
    const config = configFor();
    expect(config.metadata).toEqual(editedMetadata);
    expect(config.standardization).toEqual(editedStandardization);
  });

  test("an operator-ignored column is NOT disclosed on the server-job path", () => {
    const disclosed = disclosedColumnNames(configFor().metadata ?? []);
    expect(disclosed).toContain("notes");
    expect(disclosed).not.toContain("secret");
  });

  test.each([
    ["filedrop", { channel: "filedrop" }],
    ["sftp", { channel: "sftp" }],
    ["webrtc", { channel: "webrtc" }],
  ] as const)(
    "a %s transport is an acceptance of the invitation the console holds, with no terms or secret",
    (channel, transport) => {
      const intent = jobExchangeIntentSchema.parse(
        acceptanceIntentFor(
          acceptorServerJobConfig({
            deduplicate: true,
            invitationReference: INVITATION_REFERENCE,
            acceptorName: "Accepting Org",
            edits: { ...edits, allowedBlankColumns: ["last_name"] },
            inputSource: workFile,
            transport,
            csvDelimiter: ";",
          }),
        ),
      );
      expect(intent).toMatchObject({
        channel,
        side: "acceptor",
        invitationReference: INVITATION_REFERENCE,
        identity: "Accepting Org",
        deduplicate: true,
        inputFile: { name: "clients.csv" },
        metadata: editedMetadata,
        standardization: editedStandardization,
        csvDelimiter: ";",
        allowedBlankColumns: ["last_name"],
      });
      for (const absent of [
        "linkageTerms",
        "sharedSecret",
        "expectedPartnerDeduplicate",
        "signalingServer",
        "allowedRelays",
        "inputCsv",
      ])
        expect(intent).not.toHaveProperty(absent);
    },
  );

  test("an acceptance with no name states no label, so alcove accept takes a kept alcove.yaml's", () => {
    const intent = jobExchangeIntentSchema.parse(
      acceptanceIntentFor(
        acceptorServerJobConfig({
          deduplicate: false,
          invitationReference: INVITATION_REFERENCE,
          edits,
          inputSource: workFile,
          transport: { channel: "filedrop" },
        }),
      ),
    );
    expect(intent).not.toHaveProperty("identity");
  });

  test("only a webrtc acceptance names the relays the run may use", () => {
    const intent = acceptanceIntentFor(
      configFor({ channel: "webrtc", allowedRelays: ["relay.example.org"] }),
    );
    expect(intent).toMatchObject({ allowedRelays: ["relay.example.org"] });
  });

  test.each(["filedrop", "sftp", "webrtc"] as const)(
    "a %s transport over inline input is refused, since the console reads a mounted file",
    (channel) => {
      expect(() =>
        acceptorServerJobConfig({
          deduplicate: false,
          invitationReference: INVITATION_REFERENCE,
          acceptorName: "Accepting Org",
          edits,
          inputSource: { kind: "inline", csv: "first_name\nAlice\n" },
          transport: { channel },
        }),
      ).toThrow(/mounted input file/);
    },
  );
});

describe("the accepting party's cleaning settings in the accepted configuration", () => {
  // The console sets the Cleaning tab's rules in the alcove.yaml `alcove
  // accept` wrote, so what the tab holds is what the command line reads back.
  const { scratchDir, cleanup } = trackScratchDirs();
  afterEach(() => {
    cleanup();
  });

  async function acceptedFrom(
    settingsOverrides: AcceptorColumnsState["settingsOverrides"],
  ) {
    const columns = ["first_name", "last_name"];
    const editorState = acceptorColumnsEditorState(
      {
        ...acceptorInitialColumnsState(columns),
        settingsOverrides,
      },
      inviterTerms,
      [{ first_name: "Mary", last_name: "Roe" }],
    );
    const { edits: launched } = acceptorLaunchPayload(editorState);
    const intent = jobExchangeIntentSchema.parse(
      acceptanceIntentFor(
        acceptorServerJobConfig({
          deduplicate: false,
          invitationReference: INVITATION_REFERENCE,
          acceptorName: "Accepting Org",
          edits: launched,
          inputSource: workFile,
          transport: { channel: "filedrop" },
        }),
      ),
    );
    if (intent.channel !== "filedrop" || !("invitationReference" in intent))
      throw new Error("expected a filedrop acceptance");
    const configPath = path.join(scratchDir("accepted-terms"), "alcove.yaml");
    fs.writeFileSync(
      configPath,
      acceptedConfigDocument({
        connection: { channel: "filedrop", path: "/rendezvous" },
        linkageTerms: inviterTerms,
      }),
    );
    expect(
      await editOwnSettings(
        configPath,
        acceptanceEdit(intent, {
          channel: "filedrop",
          rendezvousPath: "/rendezvous",
        }),
      ),
    ).toEqual({ kind: "set", warnings: [] });
    const document = fs.readFileSync(configPath, "utf8");
    return {
      launched: launched.standardization,
      document,
      read: parseExchangeSpec(parseYaml(document)).standardization,
    };
  }

  test("a limit and last-name rule set on the tab are written and read back unchanged", async () => {
    const { launched, document, read } = await acceptedFrom(
      new Map([
        [
          "firstName",
          {
            maxPeoplePerValue: 2,
            nullIfLastName: { values: ["MARY"], lastNames: ["ROE", "DOE"] },
          },
        ],
      ]),
    );
    expect(document).toContain("max_people_per_value: 2");
    expect(document).toContain("null_if_last_name:");
    expect(read).toEqual(launched);
    expect(read?.find((t) => t.output === "firstName")).toMatchObject({
      maxPeoplePerValue: 2,
      nullIfLastName: { values: ["MARY"], lastNames: ["ROE", "DOE"] },
    });
  });

  test("settings cleared on the tab are left out of the file", async () => {
    const { document, read } = await acceptedFrom(new Map([["firstName", {}]]));
    expect(document).not.toContain("null_if_last_name");
    expect(read?.find((t) => t.output === "firstName")).not.toHaveProperty(
      "nullIfLastName",
    );
  });
});
