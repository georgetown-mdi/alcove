import fs from "node:fs";
import path from "node:path";

import {
  PEM_MAPPING_KEY,
  pemBodyPartsIn,
} from "@alcove/untrusted-text/testing/pemMappingKey";
import {
  SIGNING_IDENTITY_V2_VERSION,
  SIGNING_IDENTITY_VERSION,
  generateSigningIdentity,
} from "@alcove/signing/signingIdentity";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { saveSigningIdentity } from "@alcove/party-files/signingIdentityFile";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { editOwnSettings, statedSettings } from "@jobs/ownSettingsEdit";

import { acceptedConfigDocument } from "../../utils/jobFixtures";

import type * as SigningIdentityModule from "@alcove/signing/signingIdentity";
import type { MlDsa87Support } from "@alcove/signing/mlDsa87";
import type { OwnSettingValues } from "@jobs/ownSettingsEdit";

// This runtime signs with ML-DSA-87; a test puts the loader on one that
// verifies it and cannot sign with it.
const runtime = vi.hoisted((): { mlDsa87?: MlDsa87Support } => ({}));
vi.mock("@alcove/signing/signingIdentity", async (importActual) => {
  const actual = await importActual<typeof SigningIdentityModule>();
  return {
    ...actual,
    parseSigningIdentity: (raw: unknown) =>
      actual.parseSigningIdentity(raw, runtime),
  };
});

const { scratchDir, cleanup } = trackScratchDirs();

let dir: string;
let configPath: string;
let stated: string;
let given: string;

beforeEach(async () => {
  dir = scratchDir("own-settings-edit");
  configPath = path.join(dir, "alcove.yaml");
  stated = path.join(dir, "stated.json");
  given = path.join(dir, "given.json");
  saveSigningIdentity(stated, await generateSigningIdentity("County Health"));
  writeConfiguration();
});

afterEach(() => {
  delete runtime.mlDsa87;
  cleanup();
});

function writeConfiguration(): void {
  fs.writeFileSync(
    configPath,
    acceptedConfigDocument({
      connection: { channel: "filedrop", path: "/rendezvous" },
    }) +
      stringifyYaml({
        signing: { mode: "certificate", identity_file: stated },
      }),
  );
}

async function writeIdentity(
  file: string,
  change: Record<string, unknown> = {},
): Promise<void> {
  const identity = await generateSigningIdentity("County Health", {
    format: "v2",
  });
  fs.writeFileSync(file, JSON.stringify({ ...identity, ...change }), {
    mode: 0o600,
  });
}

const formatVersion = (number: number): string =>
  SIGNING_IDENTITY_V2_VERSION.replace(/[0-9]+$/, String(number));

const REPLACE_STEP =
  "Under Receipts and record keeping, choose another file, or replace this " +
  "one as 'About your signing key' shows. Then try again.";

/** Each way no identity loads from a file: how to make one, why it did not
 * load, and the operator's next step. */
const UNLOADED: ReadonlyArray<{
  kind: string;
  make: (file: string) => Promise<void> | void;
  reason: string;
  step: string;
}> = [
  {
    kind: "a missing file",
    make: () => undefined,
    reason: "is not there",
    step: "Create or show your fingerprint under Receipts and record keeping, then try again.",
  },
  {
    kind: "a newer format",
    make: (file) => writeIdentity(file, { version: formatVersion(99) }),
    reason: "was made by a newer version of Alcove",
    step: "Update Alcove, then try again.",
  },
  {
    kind: "an older format",
    make: (file) => writeIdentity(file, { version: formatVersion(0) }),
    reason: "is in an older format",
    step: REPLACE_STEP,
  },
  {
    kind: "an older format that does not move to this one",
    make: (file) => writeIdentity(file, { version: SIGNING_IDENTITY_VERSION }),
    reason: "is in an older format",
    step: REPLACE_STEP,
  },
  {
    kind: "a file that cannot be read",
    make: (file) => fs.mkdirSync(file),
    reason: "cannot be read",
    step: "Check that it is a file Alcove is allowed to read, then try again.",
  },
  {
    kind: "a file that is not JSON",
    make: (file) => fs.writeFileSync(file, "not json", { mode: 0o600 }),
    reason: "is damaged or is not one Alcove made",
    step: REPLACE_STEP,
  },
  {
    kind: "a file that is no identity",
    make: (file) => writeIdentity(file, { certificate: {} }),
    reason: "is damaged or is not one Alcove made",
    step: REPLACE_STEP,
  },
];

const NO_COMMAND = /command|below|config set|--[a-z]/;

describe("an identity file no identity loads from", () => {
  test.each(UNLOADED)(
    "$kind does not replace a stated one, and the reason names a console step",
    async ({ make, reason, step }) => {
      await make(given);
      const before = fs.readFileSync(configPath, "utf8");
      const result = await editOwnSettings(configPath, {
        settings: {},
        identityFile: given,
      });
      expect(result).toEqual({
        kind: "refused",
        reason: `the signing key file at ${given} ${reason}. Nothing was written. ${step}`,
      });
      expect(JSON.stringify(result)).not.toMatch(NO_COMMAND);
      expect(fs.readFileSync(configPath, "utf8")).toBe(before);
    },
  );

  test("one this runtime cannot sign with does not replace a stated one", async () => {
    await writeIdentity(given);
    runtime.mlDsa87 = {
      verifies: () => Promise.resolve(true),
      signs: () => Promise.resolve(false),
    };
    expect(
      await editOwnSettings(configPath, { settings: {}, identityFile: given }),
    ).toEqual({
      kind: "refused",
      reason: `the signing key file at ${given} is one Alcove cannot sign with on this computer. Nothing was written. ${REPLACE_STEP}`,
    });
  });

  test.each(UNLOADED)(
    "$kind that is replaced is named in the notice by its short reason",
    async ({ make, reason }) => {
      fs.rmSync(stated);
      await make(stated);
      await writeIdentity(given);
      const result = await editOwnSettings(configPath, {
        settings: {},
        identityFile: given,
      });
      expect(result).toEqual({
        kind: "set",
        warnings: expect.arrayContaining([
          expect.stringContaining(
            `The key it named before, at ${stated}, ${reason}, so the ` +
              "two cannot be shown to be the same key.",
          ),
        ]),
      });
      expect(JSON.stringify(result)).not.toContain("command below");
    },
  );
});

test("an identity bound to another name is warned about with steps on the page", async () => {
  saveSigningIdentity(given, await generateSigningIdentity("Another Agency"));
  const result = await editOwnSettings(configPath, {
    settings: {},
    identityFile: given,
  });
  expect(result).toEqual({
    kind: "set",
    warnings: expect.arrayContaining([
      expect.stringMatching(
        /bound to "Another Agency".*Set 'Your name or agency' to the name the key is bound to, or replace the key as 'About your signing key' shows\./,
      ),
    ]),
  });
  expect(JSON.stringify(result)).not.toMatch(/'alcove |(?<![\w-])--[a-z]/);
});

test("a replaced key and one bound to another name are called a signing key throughout", async () => {
  await writeIdentity(stated);
  saveSigningIdentity(given, await generateSigningIdentity("Another Agency"));
  const result = await editOwnSettings(configPath, {
    settings: {},
    identityFile: given,
  });
  expect(result).toEqual({
    kind: "set",
    warnings: [
      expect.stringContaining("a different signing key from the one at"),
      expect.stringContaining('the signing key is bound to "Another Agency"'),
    ],
  });
  expect(JSON.stringify(result)).not.toMatch(/signing identity/i);
});

test("a file that does not load asks to try again, the step every caller offers", async () => {
  fs.appendFileSync(configPath, "no_such_setting: 1\n");
  expect(
    await editOwnSettings(configPath, { settings: { csvDelimiter: ";" } }),
  ).toEqual({
    kind: "refused",
    reason: expect.stringMatching(
      /still would not load .* in the file, then try again\.$/,
    ),
  });
});

test("a refusal naming a mapping key that holds private key material redacts it", async () => {
  fs.appendFileSync(
    configPath,
    stringifyYaml({ [PEM_MAPPING_KEY]: { a_b: 1, aB: 2 } }),
  );
  const result = await editOwnSettings(configPath, {
    settings: { csvDelimiter: ";" },
  });
  expect(result).toEqual({
    kind: "refused",
    reason: expect.stringContaining("[redacted private key]"),
  });
  expect(pemBodyPartsIn(JSON.stringify(result))).toEqual([]);
});

test("a changed SFTP server value starting with @ is a file path only for a credential", async () => {
  fs.writeFileSync(
    configPath,
    acceptedConfigDocument({
      connection: {
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          username: "linkage",
          path: "/drop",
        },
      },
    }),
  );
  expect(
    await editOwnSettings(configPath, {
      settings: {},
      server: {
        username: "@bob",
        path: "@drop2",
        password: "@credentials/password",
      },
    }),
  ).toMatchObject({ kind: "set" });
  expect(parseYaml(fs.readFileSync(configPath, "utf8"))).toMatchObject({
    connection: {
      server: {
        username: "@bob",
        path: "@drop2",
        password: `@${path.join(process.cwd(), "credentials/password")}`,
      },
    },
  });
});

test("an SFTP relay url is written in the accepted form, and a refused one is not written", async () => {
  const configuration = acceptedConfigDocument({
    connection: {
      channel: "sftp",
      server: { host: "sftp.example.org", username: "linkage", path: "/drop" },
    },
  });
  const relayAfter = async (typed: string) => {
    fs.writeFileSync(configPath, configuration);
    const result = await editOwnSettings(configPath, {
      settings: {},
      otherSettings: { "connection.sftp_relay": typed },
    });
    const { connection } = parseYaml(fs.readFileSync(configPath, "utf8")) as {
      connection: { sftp_relay?: string };
    };
    return { result, written: connection.sftp_relay };
  };
  for (const typed of [
    "wss://Relay.example.org/sftp",
    "wss://relay.example.org:443/sftp",
  ])
    expect(await relayAfter(typed)).toMatchObject({
      result: { kind: "set" },
      written: "wss://relay.example.org/sftp",
    });
  expect(await relayAfter("wss://Relay.example.org:443/sftp?x")).toEqual({
    result: {
      kind: "refused",
      reason: expect.stringContaining("sftp_relay cannot have ? in it"),
    },
    written: undefined,
  });
});

/** A value for every setting an edit writes to a shared-folder or SFTP
 * configuration, and for those only a webrtc one has. */
const FILE_SYNC_VALUES: Required<
  Omit<OwnSettingValues, "allowedRelays" | "serverSecure">
> = {
  pollIntervalMs: 7000,
  peerTimeoutMs: 60_000,
  inactivityTimeoutMs: 120_000,
  serverConnectTimeoutMs: 20_000,
  maxReconnectAttempts: 4,
  retainFiles: true,
  timestampInFilename: true,
  locklessRendezvous: true,
  peerId: "county-health",
  writeWithoutRenaming: true,
  connectionPerPoll: true,
  ignoreFilesOlderThanMs: "infinite",
  csvDelimiter: ";",
  includeMatchingKey: true,
  allowedBlankColumns: ["ssn, last four", " ssn "],
  includeOwnColumns: "all",
  retentionDisposition: "Destroyed after 30 days",
  tokenMaxAgeDays: 30,
  signingMode: "none",
  partnerFingerprint: "E".repeat(42) + "A",
};
const WEBRTC_VALUES: Required<
  Pick<OwnSettingValues, "allowedRelays" | "serverSecure">
> = { allowedRelays: ["relay.example.org"], serverSecure: false };

test.each([
  [
    "an SFTP",
    FILE_SYNC_VALUES,
    {
      channel: "sftp",
      server: { host: "sftp.example.org", username: "linkage", path: "/drop" },
    },
  ],
  ["a WebRTC", WEBRTC_VALUES, undefined],
])(
  "every setting an edit writes to %s configuration is read back as it was given",
  async (_, settings, connection) => {
    fs.writeFileSync(
      configPath,
      acceptedConfigDocument(connection !== undefined ? { connection } : {}),
    );
    expect(await editOwnSettings(configPath, { settings })).toMatchObject({
      kind: "set",
    });
    expect(
      statedSettings(
        parseExchangeSpec(parseYaml(fs.readFileSync(configPath, "utf8"))),
      ),
    ).toEqual(settings);
  },
);

test("a card's edit warns of an unusable setting it leaves alone, and is refused over one it writes", async () => {
  fs.writeFileSync(
    configPath,
    acceptedConfigDocument({
      connection: {
        channel: "sftp",
        server: {
          host: "sftp.example.org:22",
          username: "",
          private_key: "typed-key-value",
        },
      },
    }),
  );
  expect(
    await editOwnSettings(configPath, {
      settings: { pollIntervalMs: 5000 },
      server: { username: "agency-a" },
    }),
  ).toEqual({
    kind: "set",
    warnings: [
      expect.stringMatching(
        /^No run can use the configuration until you correct connection\.server\.host: /,
      ),
      expect.stringMatching(
        /^No run can use the configuration until you correct connection\.server\.private_key: (?!.*typed-key-value)/,
      ),
    ],
    serverIdentity: JSON.stringify(["sftp.example.org:22", null, "agency-a"]),
  });
  expect(
    await editOwnSettings(configPath, {
      settings: {},
      server: { host: "other.example.org:22" },
    }),
  ).toEqual({
    kind: "refused",
    reason: expect.stringContaining(
      "Correct connection.server.host, then try again. ",
    ) as string,
  });
});

test("a key store the edit drops is named only where the file said its place", async () => {
  const before = fs.readFileSync(configPath, "utf8");
  const block = (name: string, address: string, secret: string) =>
    stringifyYaml({
      [name]: {
        backend: "vault",
        address,
        path: secret,
        auth: { method: "kubernetes", role: "alcove" },
      },
    });
  const correct = (text: string) => {
    fs.writeFileSync(configPath, before + text);
    return editOwnSettings(configPath, {
      settings: {},
      otherSettings: { "key_store.address": "https://vault.example" },
    });
  };
  const mistyped = block("key_store", "vault.example", "alcove/a");
  expect(await correct(mistyped)).toMatchObject({
    kind: "set",
    warnings: [],
  });
  expect(
    await correct(
      mistyped + block("keyStore", "https://vault.example", "alcove/b"),
    ),
  ).toMatchObject({
    kind: "set",
    warnings: [
      "Runs now read the shared secret from the key store that key_store now " +
        "names. The file also named the Vault secret secret/alcove/b at " +
        "https://vault.example, and if the secret was kept there, it is still " +
        "there. To run with it again, set key_store back.",
    ],
  });
});

test("a cleaning step no run can use does not stop an edit, which warns of it", async () => {
  fs.appendFileSync(
    configPath,
    stringifyYaml({
      standardization: [
        { output: "ssn", input: "SSN", steps: [{ function: "trim" }] },
      ],
    }),
  );
  const result = await editOwnSettings(configPath, {
    settings: { pollIntervalMs: 5000 },
  });
  expect(result).toEqual({
    kind: "set",
    warnings: expect.arrayContaining([
      expect.stringMatching(
        /^No run can use the configuration until you correct standardization\.0\./,
      ),
    ]) as Array<string>,
  });
});
