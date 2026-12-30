import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { changeableSettings } from "@alcove/party-files/changeableSettings";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  CARD_SETTING_KEYS,
  RELAY_FIELD_SETTINGS,
  WEBRTC_CARD_SETTINGS,
} from "@jobs/cardSettings";
import { JobManager, handBackSettings } from "@jobs/jobManager";
import { otherSettings } from "@jobs/otherSettings";

import {
  STUB_CLI_PATH,
  VALID_SHARED_SECRET,
  validLinkageTerms,
} from "../../utils/jobFixtures";

import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { OpenedChannel } from "@alcove/console-job-api/disclosedConfiguration";
import type { OtherSettingValues } from "@alcove/console-job-api/otherSettings";

const { scratchDir, cleanup } = trackScratchDirs();
const managers: Array<JobManager> = [];

afterEach(() => {
  for (const manager of managers.splice(0)) manager.shutdown();
  cleanup();
});

const CHANNELS: ReadonlyArray<OpenedChannel> = ["sftp", "filedrop", "webrtc"];
const PEER_SERVER_KEY = "a-coordination-server-key";

const CONNECTIONS = {
  filedrop: { channel: "filedrop", path: "/srv/exchange" },
  webrtc: {
    channel: "webrtc",
    server: { host: "signal.example", key: PEER_SERVER_KEY },
    stun: ["stun:stun.example"],
    turn: [
      {
        url: "turn:relay.example",
        username: "county",
        credential: "a-relay-credential",
      },
    ],
  },
};

/** The names shown on `channel`. */
function shownOn(channel: OpenedChannel): Array<string> {
  return otherSettings()
    .filter(({ channels }) => channels.includes(channel))
    .map(({ name }) => name);
}

/** An opened configuration of `channel` with `lines` under it. */
function opened(
  channel: keyof typeof CONNECTIONS,
  lines = "",
): { root: string; manager: JobManager } {
  const root = scratchDir("other-settings");
  fs.writeFileSync(
    path.join(root, "alcove.yaml"),
    "# agreed with the county in March\n" +
      stringifyYaml(
        snakeizeKeys({
          connection: CONNECTIONS[channel],
          linkageTerms: validLinkageTerms(),
        }),
      ) +
      lines,
  );
  fs.writeFileSync(
    path.join(root, ".alcove.key"),
    JSON.stringify({ sharedSecret: VALID_SHARED_SECRET }),
    { mode: 0o600 },
  );
  const manager = new JobManager({
    dataRoot: root,
    binaryPath: STUB_CLI_PATH,
    jobRendezvousDir: scratchDir("rvz"),
    childEnv: {},
  });
  managers.push(manager);
  manager.openMountedConfiguration();
  return { root, manager };
}

function fileText(root: string): string {
  return fs.readFileSync(path.join(root, "alcove.yaml"), "utf8");
}

function saveOver(
  channel: keyof typeof CONNECTIONS,
  manager: JobManager,
  values: OtherSettingValues,
) {
  return channel === "webrtc"
    ? manager.handBackOpenedConfiguration({
        signing: { mode: "none" },
        otherSettings: values,
      })
    : manager.saveOpenedConfigurationSettings({ otherSettings: values });
}

describe("the settings no card edits", () => {
  test.each(CHANNELS)(
    "on %s, each setting config set changes is on a card or listed, never both",
    (channel) => {
      const listed = shownOn(channel);
      const onCards = new Set<string>(
        channel === "webrtc"
          ? [
              ...WEBRTC_CARD_SETTINGS.map((name) => CARD_SETTING_KEYS[name]),
              ...RELAY_FIELD_SETTINGS,
            ]
          : Object.values(CARD_SETTING_KEYS),
      );
      expect(listed.filter((name) => onCards.has(name))).toEqual([]);
      const all = changeableSettings();
      const missing = all
        .filter(({ name, channels }) => {
          const holdsOthers = all.some((other) =>
            other.name.startsWith(`${name}.`),
          );
          return (
            channels.includes(channel) &&
            !holdsOthers &&
            !onCards.has(name) &&
            !listed.includes(name)
          );
        })
        .map(({ name }) => name);
      expect(missing).toEqual([
        "format_version",
        "connection.channel",
        ...(channel === "sftp"
          ? [
              "connection.server.host",
              "connection.server.port",
              "connection.server.path",
              "connection.server.username",
              "connection.server.inbound_path",
              "connection.server.outbound_path",
              "connection.server.password",
              "connection.server.private_key",
              "connection.server.private_key_passphrase",
              "connection.server.keyboard_interactive",
              "connection.server.host_key_fingerprint",
            ]
          : []),
      ]);
    },
  );

  test("the webrtc cards are the settings a hand-back writes", () => {
    const written = handBackSettings(
      {
        signing: { mode: "none" },
        csvDelimiter: ";",
        allowedBlankColumns: ["ssn"],
        includeMatchingKey: true,
        includeOwnColumns: "all",
        retentionDisposition: "deleted after a year",
      },
      { signing: { mode: "certificate" } } as ExchangeSpec,
    );
    expect(Object.keys(written).sort()).toEqual(
      [...WEBRTC_CARD_SETTINGS].sort(),
    );
  });

  test("each entry says what it takes and what it is for", () => {
    for (const setting of otherSettings()) {
      expect(setting.help, setting.name).not.toBe("");
      expect(setting.forms.length, setting.name).toBeGreaterThan(0);
    }
    expect(
      otherSettings()
        .filter(({ readOnly }) => readOnly !== undefined)
        .map(({ name, removeOnly }) => [name, removeOnly === true]),
    ).toEqual([
      ["about", true],
      ["connection.invitation_relay.turn", true],
      ["connection.invitation_relay.stun", true],
      ["connection.provider_options", true],
      ["signing.identity_file", false],
    ]);
  });
});

describe("saving them", () => {
  test("a filedrop save writes each, keeps the file's other lines, and answers the reopened file", async () => {
    const { root, manager } = opened("filedrop", "signing:\n  mode: none\n");
    const pin = "B".repeat(42) + "A";
    const result = await saveOver("filedrop", manager, {
      "connection.path": "/srv/other",
      "signing.partner_fingerprint": pin,
    });
    expect(result).toMatchObject({
      kind: "saved",
      warnings: [],
      reopened: {
        present: true,
        document: { signing: { partnerFingerprint: pin } },
      },
    });
    expect(fileText(root)).toContain("# agreed with the county in March");
    expect(parseYaml(fileText(root))).toMatchObject({
      connection: { channel: "filedrop", path: "/srv/other" },
      signing: { partner_fingerprint: pin },
    });
  });

  test("a webrtc hand-back writes them, and its answer holds no credential of the file", async () => {
    const { root, manager } = opened("webrtc");
    const result = await saveOver("webrtc", manager, {
      "connection.options.peer_timeout_ms": 120_000,
      "connection.server.secure": false,
      "connection.stun": ["stun:other.example"],
      "authentication.token_max_age_days": 30,
    });
    expect(result).toMatchObject({
      kind: "saved",
      reopened: { document: { signalingServer: "ws://signal.example/" } },
    });
    expect(JSON.stringify(result)).not.toContain(PEER_SERVER_KEY);
    expect(JSON.stringify(result)).not.toContain("a-relay-credential");
    expect(parseYaml(fileText(root))).toMatchObject({
      connection: {
        server: { host: "signal.example", secure: false },
        stun: ["stun:other.example"],
        options: { peer_timeout_ms: 120_000 },
      },
      authentication: { token_max_age_days: 30 },
    });
  });

  test("null puts a setting back to its default, a list of entries included", async () => {
    const { root, manager } = opened(
      "webrtc",
      "signing:\n  mode: none\n  partner_fingerprint: " +
        `${"B".repeat(42)}A\n`,
    );
    expect(
      await saveOver("webrtc", manager, {
        "connection.stun": null,
        "signing.partner_fingerprint": null,
      }),
    ).toMatchObject({ kind: "saved" });
    const saved = parseYaml(fileText(root)) as Record<string, unknown>;
    expect(saved.connection).not.toHaveProperty("stun");
    expect(saved.signing).toEqual({ mode: "none" });
  });

  test("a save with none of them answers no reopened file", async () => {
    const { manager } = opened("filedrop");
    expect(
      await manager.saveOpenedConfigurationSettings({ csvDelimiter: ";" }),
    ).toEqual({ kind: "saved", warnings: [] });
  });

  test("a key store is written with its token's path from the file's folder, saying the secret was not moved", async () => {
    const { root, manager } = opened("filedrop");
    const added = await saveOver("filedrop", manager, {
      "key_store.backend": "vault",
      "key_store.address": "https://vault.example",
      "key_store.path": "alcove/county",
      "key_store.auth.method": "kubernetes",
      "key_store.auth.role": "alcove",
      "key_store.auth.service_account_token": "@secrets/token",
    });
    expect(added).toMatchObject({
      kind: "saved",
      warnings: [expect.stringContaining("alcove config move-key")],
    });
    const { key_store: stored } = parseYaml(fileText(root)) as {
      key_store: { auth: { service_account_token: string } };
    };
    expect(path.resolve(root, stored.auth.service_account_token.slice(1))).toBe(
      path.join(root, "secrets", "token"),
    );
    for (const [name, value] of [
      ["key_store.mount", "secret"],
      ["key_store.address", "https://vault.example/"],
      ["key_store.address", "https://vault.example:443"],
    ])
      expect(
        await saveOver("filedrop", manager, { [name]: value }),
      ).toMatchObject({
        kind: "saved",
        warnings: [],
      });
    expect(
      await saveOver("filedrop", manager, {
        "key_store.path": "alcove/other",
      }),
    ).toMatchObject({
      kind: "saved",
      warnings: [expect.stringContaining("The secret was not moved")],
    });
  });

  test("a save warns of an unusable setting it leaves alone, and one that writes it is refused", async () => {
    const { root, manager } = opened("webrtc");
    fs.writeFileSync(
      path.join(root, "alcove.yaml"),
      fileText(root).replace(
        "    host: signal.example\n",
        "    host: signal.example:9000\n    path: peers\n",
      ),
    );
    manager.openMountedConfiguration();
    expect(
      await saveOver("webrtc", manager, { "connection.server.path": "/peers" }),
    ).toMatchObject({
      kind: "saved",
      warnings: [
        expect.stringMatching(
          /^No run can use the configuration until you correct connection\.server\.host: /,
        ),
      ],
    });
    expect(
      await saveOver("webrtc", manager, {
        "connection.server.host": "other.example:9000",
      }),
    ).toMatchObject({
      kind: "edit-refused",
      detail: expect.stringContaining(
        "Correct connection.server.host, then try again. ",
      ) as string,
    });
  });

  test.each<[string, "filedrop" | "webrtc", OtherSettingValues, string]>([
    [
      "a provision mode that does nothing",
      "webrtc",
      { "connection.server.provision.mode": "create" },
      "no command calls the endpoint of such a block",
    ],
    [
      "a credential given as itself, which the refusal does not repeat",
      "webrtc",
      { "connection.server.provision.auth.bearer": "typed-secret" },
      "connection.server.provision.auth.bearer is a credential",
    ],
    [
      "the shared secret",
      "filedrop",
      { "authentication.shared_secret": "typed-secret" },
      "one of the settings sent",
    ],
    [
      "a term",
      "filedrop",
      { "linkage_terms.algorithm": "psi-c" },
      "one of the settings sent",
    ],
    [
      "the signing key file",
      "filedrop",
      { "signing.identity_file": "/elsewhere/key.json" },
      "Receipts and record keeping",
    ],
    [
      "a value for a block of the file",
      "filedrop",
      { about: "a note" },
      "Edit it in alcove.yaml",
    ],
    [
      "a value of another type",
      "webrtc",
      { "connection.options.peer_timeout_ms": "soon" },
      "peer_timeout_ms",
    ],
    [
      "a setting of another channel",
      "filedrop",
      { "connection.stun": ["stun:stun.example"] },
      "stun",
    ],
  ])("refuses %s, writing nothing", async (_, channel, values, reason) => {
    const { root, manager } = opened(channel);
    const before = fileText(root);
    const result = await saveOver(channel, manager, values);
    expect(result).toMatchObject({
      kind: "edit-refused",
      detail: expect.stringContaining(reason) as string,
    });
    expect(JSON.stringify(result)).not.toContain("typed-secret");
    expect(fileText(root)).toBe(before);
  });
});
