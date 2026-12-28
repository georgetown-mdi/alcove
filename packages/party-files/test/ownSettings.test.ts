import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";
import { UsageError } from "@alcove/errors/errors";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
} from "@alcove/core/records/signingIdentity";
import { settingKinds } from "@alcove/core/config/settingKinds";
import YAML from "yaml";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";

import {
  changeOwnSettings,
  ownSetting,
  ownSettingNames,
  settingToChange,
  warnOfIdentityChange,
} from "../src/ownSettings.ts";
import { takeInjectedAuth } from "../src/configAsWritten.ts";
import { localPathsNamed } from "../src/configFilePaths.ts";
import { saveSigningIdentity } from "../src/signingIdentityFile.ts";
import type { EditWords } from "../src/editWords.ts";
import type { OwnSettingName } from "../src/ownSettings.ts";
import type { SettingValue } from "../src/settingsEdit.ts";

const FILEDROP = `# Agency A's exchange with Agency B
connection:
  channel: filedrop # the folder both agencies mount
  path: /mnt/share/drop
  options:
    peer_timeout_ms: 60000 # an hour is too long
linkage_terms:
  version: 1.0.0
  identity: Test Party
  date: "2025-01-01"
  algorithm: psi
  linkage_strategy: cascade
  output:
    expects_output: true
    share_with_partner: false
  deduplicate: false
  linkage_fields:
    - name: ssn
      type: ssn
  linkage_keys:
    - name: SSN
      elements:
        - field: ssn
`;

const WORDS: EditWords = {
  editor: "The test",
  again: "try again",
  unloadedIdentity: () => new UsageError("no identity file"),
  reconcileIdentity: "make the names match",
  rekeyIdentity: "make a new identity",
  partnerTrusts: "trust it",
  shownPath: (filePath) => filePath,
  shownName: (name) => name,
};

let dir: string;
let configPath: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-own-settings-"));
  configPath = path.join(dir, "alcove.yaml");
  fs.writeFileSync(configPath, FILEDROP);
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const read = (): string => fs.readFileSync(configPath, "utf8");

const request = (name: OwnSettingName, value: SettingValue | undefined) => ({
  setting: ownSetting(name),
  label: name,
  value,
});

test("the schema has a setting at every own setting's name", () => {
  const names = (["sftp", "filedrop", "webrtc"] as const).flatMap((channel) =>
    ownSettingNames(channel),
  );
  expect(
    names.filter((name) => settingKinds(name.split(".")).size === 0),
  ).toEqual([]);
});

test("every setting a configuration reads as an @path is changed as one", () => {
  const auth = { bearer: "@bearer", password: "@wake-password" };
  const terms = YAML.parse(FILEDROP) as Record<string, unknown>;
  const provision = { host: "wake.example.org", auth };
  const read = [
    {
      channel: "sftp",
      server: {
        host: "sftp.example.org",
        username: "agency-a",
        password: "@password",
        privateKey: "@key",
        privateKeyPassphrase: "@passphrase",
        hostKeyFingerprint: "@pin",
        provision,
      },
    },
    { channel: "webrtc", server: { host: "peers.example.org", provision } },
  ].flatMap((connection) =>
    localPathsNamed({
      ...terms,
      connection,
      signing: { mode: "certificate", identityFile: "id.json" },
      keyStore: { auth: { serviceAccountToken: "@token" } },
    } as unknown as ExchangeSpec),
  );
  expect(new Set(read.map(({ setting }) => setting)).size).toBe(8);
  for (const { setting, shown } of read)
    expect([setting, settingToChange(setting).localPath]).toEqual([
      setting,
      shown.startsWith("@") ? "reference" : "path",
    ]);
});

test("an edit changes its own line and keeps every other byte", async () => {
  await changeOwnSettings({
    configPath,
    requests: [request("connection.options.peer_timeout_ms", 120_000)],
  });
  expect(read()).toBe(
    FILEDROP.replace("peer_timeout_ms: 60000", "peer_timeout_ms: 120000"),
  );
});

test("two edits started together both reach the file", async () => {
  await Promise.all([
    changeOwnSettings({
      configPath,
      requests: [request("connection.options.peer_timeout_ms", 120_000)],
    }),
    changeOwnSettings({
      configPath,
      requests: [request("csv_delimiter", ";")],
    }),
  ]);
  expect(read()).toContain("peer_timeout_ms: 120000");
  expect(read()).toContain("csv_delimiter: ;\n");
});

test.each([
  [
    "a wait that is not whole seconds",
    request("connection.options.peer_timeout_ms", 1500),
    "connection.options.peer_timeout_ms takes a whole number of seconds, at most about 24 days",
  ],
  [
    "a wait no timer can hold",
    request("connection.options.peer_timeout_ms", 2_147_484_000),
    "at most about 24 days",
  ],
  [
    "a setting of another channel",
    request("connection.allowed_relays", ["turn.example.org"]),
    "uses the filedrop channel, and connection.allowed_relays applies only to webrtc",
  ],
  [
    "a value the file would not load with",
    request("csv_delimiter", "ab"),
    "was left unchanged: with these settings it would not load",
  ],
])("%s is refused and nothing is written", async (_, refused, reason) => {
  await expect(
    changeOwnSettings({
      configPath,
      requests: [request("include_own_columns", true), refused],
    }),
  ).rejects.toThrow(reason);
  expect(read()).toBe(FILEDROP);
});

test("an identity file replacing the stated one warns of the partner's pin in the editor's words", async () => {
  const [before, after] = await Promise.all([
    generateSigningIdentity("Test Party"),
    generateSigningIdentity("Another Name"),
  ]);
  const old = path.join(dir, "old.json");
  const replacement = path.join(dir, "new.json");
  saveSigningIdentity(old, before);
  saveSigningIdentity(replacement, after);
  fs.appendFileSync(
    configPath,
    `signing:\n  mode: certificate\n  identity_file: ${old}\n`,
  );
  const warnings: string[] = [];
  const log = { warn: (message: string) => void warnings.push(message) };

  const change = await changeOwnSettings({
    configPath,
    requests: [request("signing.identity_file", replacement)],
    words: WORDS,
    log,
  });
  await warnOfIdentityChange(configPath, change, log, WORDS);

  const said = warnings.join("\n");
  expect(said).toContain(
    await computeCertificateFingerprint(before.certificate),
  );
  expect(said).toContain("trust it");
  expect(said).toContain("Another Name");
  expect(said).toContain("make the names match");
  expect(said).not.toContain("alcove ");
});

test("an identity file that is not there does not replace a stated one", async () => {
  const old = path.join(dir, "old.json");
  saveSigningIdentity(old, await generateSigningIdentity("Test Party"));
  fs.appendFileSync(
    configPath,
    `signing:\n  mode: certificate\n  identity_file: ${old}\n`,
  );
  const stated = read();
  await expect(
    changeOwnSettings({
      configPath,
      requests: [
        request("signing.identity_file", path.join(dir, "absent.json")),
      ],
      words: WORDS,
    }),
  ).rejects.toThrow("no identity file");
  expect(read()).toBe(stated);
});

const settingRequest = (name: string, value: SettingValue | undefined) => ({
  setting: settingToChange(name),
  label: name,
  value,
});

const writeConnection = (connection: object): void =>
  fs.writeFileSync(
    configPath,
    YAML.stringify({ connection }) +
      FILEDROP.slice(FILEDROP.indexOf("linkage_terms:")),
  );

test("an unusable STUN url is refused under the list's name where the edit writes it, and else warned of", async () => {
  writeConnection({
    channel: "webrtc",
    server: { host: "a.example.org" },
    stun: ["stun:s.example.org:0"],
  });
  await expect(
    changeOwnSettings({
      configPath,
      requests: [settingRequest("connection.stun", ["stun:t.example.org:0"])],
      words: WORDS,
    }),
  ).rejects.toThrow("Correct connection.stun, then try again. ");
  const { unusable } = await changeOwnSettings({
    configPath,
    requests: [settingRequest("connection.server.port", 9000)],
    words: WORDS,
  });
  expect(unusable).toEqual([expect.stringMatching(/^connection\.stun\.0: /)]);
});

test.each([
  [
    "a value the file states already",
    { peer_id: "a/b", timestamp_in_filename: true },
    ["connection.options.peer_id", "a/b"],
    "connection.options.peer_id",
  ],
  [
    "a mode that puts an unusable host to use",
    undefined,
    ["connection.server.provision.mode", undefined],
    "connection.server.provision.host",
  ],
] as const)(
  "an edit is refused over %s",
  async (_, options, [name, value], refused) => {
    writeConnection({
      channel: "sftp",
      server: {
        host: "sftp.example.org",
        provision: { mode: "create", host: "https://wake.example.org" },
      },
      ...(options !== undefined && { options }),
    });
    const before = read();
    await expect(
      changeOwnSettings({
        configPath,
        requests: [settingRequest(name, value)],
        words: WORDS,
      }),
    ).rejects.toThrow(`Correct ${refused}, then try again. `);
    expect(read()).toBe(before);
  },
);

test.each(["sftp", "webrtc"])(
  "on %s, provision mode create is refused, and a file holding it is still edited",
  async (channel) => {
    writeConnection({
      channel,
      server: {
        host: "server.example.org",
        provision: { mode: "create", host: "wake.example.org" },
      },
    });
    const before = read();
    await expect(
      changeOwnSettings({
        configPath,
        requests: [
          settingRequest("connection.server.provision.mode", "create"),
        ],
        words: WORDS,
      }),
    ).rejects.toThrow(
      "connection.server.provision.mode cannot be create: no command calls " +
        "the endpoint of such a block. Use start, which wakes a server at a " +
        "fixed address. Nothing was written.",
    );
    expect(read()).toBe(before);
    const { unusable } = await changeOwnSettings({
      configPath,
      requests: [request("connection.options.peer_timeout_ms", 90000)],
      words: WORDS,
    });
    expect(unusable).toEqual([]);
    expect(read()).toContain("mode: create");
    expect(read()).toContain("peer_timeout_ms: 90000");
  },
);

const cleaning = (output: string) => ({
  output,
  input: output.toUpperCase(),
  steps: [{ function: "trim" }],
});

const UNKNOWN_STEP = YAML.stringify({ standardization: [cleaning("ssn")] });

test("a cleaning step no run can use is warned of, and refuses no edit", async () => {
  fs.appendFileSync(configPath, UNKNOWN_STEP);
  const { unusable } = await changeOwnSettings({
    configPath,
    requests: [request("connection.options.poll_interval_ms", 5000)],
    words: WORDS,
  });
  expect(unusable).toEqual([
    expect.stringMatching(/^standardization\.0\.steps\.0\.function: .*\.$/),
  ]);
  expect(read()).toContain("poll_interval_ms: 5000");
});

test.each([
  ["a usable peer_id", "good"],
  ["an unusable one", "a/b"],
])(
  "replacing %s with another unusable one is refused, naming it alone",
  async (_, stated) => {
    fs.writeFileSync(
      configPath,
      FILEDROP.replace(
        "  options:\n",
        `  options:\n    timestamp_in_filename: true\n    peer_id: ${stated}\n`,
      ) + UNKNOWN_STEP,
    );
    const before = read();
    const refusal = changeOwnSettings({
      configPath,
      requests: [request("connection.options.peer_id", "c/d")],
      words: WORDS,
    });
    await expect(refusal).rejects.toThrow(
      "Correct connection.options.peer_id, then try again. ",
    );
    await expect(refusal).rejects.not.toThrow("standardization");
    expect(read()).toBe(before);
  },
);

test.each(["ssn", "dob"])(
  "removing one of two unusable cleaning steps goes through, keeping %s",
  async (kept) => {
    const terms = YAML.parse(FILEDROP) as {
      linkage_terms: { linkage_fields: object[] };
    };
    terms.linkage_terms.linkage_fields.push({
      name: "dob",
      type: "date_of_birth",
    });
    fs.writeFileSync(
      configPath,
      YAML.stringify({
        ...terms,
        standardization: [cleaning("ssn"), cleaning("dob")],
      }),
    );
    const { unusable } = await changeOwnSettings({
      configPath,
      requests: [],
      blocks: { standardization: [cleaning(kept)] },
      words: WORDS,
    });
    expect(unusable).toEqual([
      expect.stringMatching(/^standardization\.0\.steps\.0\.function: /),
    ]);
    expect(
      (YAML.parse(read()) as Record<string, unknown>).standardization,
    ).toEqual([cleaning(kept)]);
  },
);

test("a shared secret and expiry no run reads are passed over, kept and named without their values", async () => {
  const lines =
    "authentication:\n" +
    "  sharedSecret: hunter2-not-a-secret # kept by hand\n" +
    "  expires: hunter2-not-a-date\n" +
    "  token_max_age_days: 30\n";
  fs.writeFileSync(configPath, FILEDROP + lines);
  const change = await changeOwnSettings({
    configPath,
    requests: [request("connection.options.peer_timeout_ms", 120_000)],
  });
  expect(change.ignoredAuthentication).toEqual([
    { key: "shared_secret", written: "sharedSecret" },
    { key: "expires", written: "expires" },
  ]);
  expect(change.changes).toHaveLength(1);
  expect(change.spec.authentication).toEqual({ tokenMaxAgeDays: 30 });
  expect(JSON.stringify(change)).not.toContain("hunter2");
  expect(read()).toBe((FILEDROP + lines).replace("60000", "120000"));
});

test("an expiry stays refused where an alias repeats the authentication block at another setting", () => {
  const document: unknown = YAML.parse(
    "authentication: &a { expires: x }\n" +
      "connection: { channel: filedrop, options: *a }\n",
  );
  expect(takeInjectedAuth(document)).toHaveLength(1);
  expect(document).toEqual({
    authentication: {},
    connection: { channel: "filedrop", options: { expires: "x" } },
  });
});
