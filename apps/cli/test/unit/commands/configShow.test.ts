import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import YAML from "yaml";
import {
  CONFIG_SETTING_PROBLEMS,
  CONFIG_SETTING_SOURCES,
  CONFIG_SHOW_OUTPUT_VERSION,
  type ConfigShowOutput,
  type ConfigShowSetting,
} from "@alcove/cli-contract";

import { buildCli } from "../../../src/cliParser";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";

const LINKAGE_TERMS = {
  version: "1.0.0",
  identity: "Test Party",
  date: "2025-01-01",
  algorithm: "psi",
  output: { expects_output: true, share_with_partner: false },
  deduplicate: false,
  linkage_fields: [{ name: "ssn", type: "ssn" }],
  linkage_keys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

const TYPED_PASSWORD = "typed-sftp-password-value";
const TYPED_SHARED_SECRET = "typed-shared-secret-value";
const TURN_CREDENTIAL = "turn-static-credential-value";
const TURN_API_TOKEN = "turn-provider-api-token-value";
const SERVER_KEY = "coordination-server-key-value";
const PROVIDER_OPTION = "provider-option-value";

/** An sftp configuration stating a setting of every top-level block. */
const SFTP_CONFIG = {
  connection: {
    channel: "sftp",
    server: {
      host: "sftp.example.org",
      port: 2222,
      path: "/exchange",
      username: "REPLACE_WITH_SFTP_USERNAME",
      password: TYPED_PASSWORD,
      host_key_fingerprint: `SHA256:${"A".repeat(43)}`,
    },
    options: { poll_interval_ms: 30000, retain_files: false },
  },
  linkage_terms: LINKAGE_TERMS,
  metadata: [
    { name: "ssn", type: "ssn", role: "linkage", is_payload: false },
    {
      name: "case_id",
      type: "identifier",
      role: "identifier",
      is_payload: false,
    },
  ],
  standardization: [
    { output: "ssn", input: "SSN", steps: [{ function: "trim" }] },
  ],
  authentication: {
    token_max_age_days: 90,
    shared_secret: TYPED_SHARED_SECRET,
  },
  signing: { mode: "none", identity_file: "./identity.json" },
  key_store: {
    backend: "vault",
    address: "https://vault.example.org:8200",
    path: "alcove/agency-b",
    auth: { method: "kubernetes", role: "alcove-agency-b" },
  },
  retention_disposition: "Filed for seven years.",
  include_own_columns: "disclosed",
  include_matching_key: false,
  csv_delimiter: "|",
  expected_partner_deduplicate: true,
};

/** A webrtc configuration holding each other kind of credential. */
const WEBRTC_CONFIG = {
  connection: {
    channel: "webrtc",
    server: { host: "broker.example.org", key: SERVER_KEY },
    role: "acceptor",
    turn: [
      {
        url: "turn:turn.example.org:3478",
        username: "alcove",
        credential: TURN_CREDENTIAL,
      },
      { provider: "cloudflare", key_id: "key-id", api_token: TURN_API_TOKEN },
    ],
    invitation_relay: { turn: ["turn:relay.example.org:3478"] },
    allowed_relays: ["turn.example.org", "relay.example.org"],
    provider_options: { anything: PROVIDER_OPTION },
  },
  linkage_terms: LINKAGE_TERMS,
};

const SECRETS = [
  TYPED_PASSWORD,
  TYPED_SHARED_SECRET,
  TURN_CREDENTIAL,
  TURN_API_TOKEN,
  SERVER_KEY,
  PROVIDER_OPTION,
];

let dir: string;
let configFile: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-config-show-"));
  configFile = path.join(dir, "alcove.yaml");
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

async function show(
  ...args: string[]
): Promise<{ exit: string; stdout: string; stderr: string }> {
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  let exit = "";
  try {
    await buildCli([
      "config",
      "show",
      "--config-file",
      configFile,
      ...args,
    ]).parseAsync();
  } catch (err) {
    exit = err instanceof Error ? err.message : String(err);
  } finally {
    stdio.restore();
    exitSpy.mockRestore();
  }
  return {
    exit,
    stdout: stdio.stdoutWrites.join(""),
    stderr: stdio.stderrWrites.join(""),
  };
}

async function showJson(): Promise<ConfigShowOutput> {
  const { exit, stdout } = await show("--json");
  expect(exit).toBe("");
  expect(stdout.endsWith("\n")).toBe(true);
  expect(stdout.trimEnd().split("\n")).toHaveLength(1);
  return JSON.parse(stdout) as ConfigShowOutput;
}

function settingAt(
  output: ConfigShowOutput,
  key: string,
): ConfigShowSetting | undefined {
  return output.settings.find((setting) => setting.key === key);
}

function writeConfig(config: object): void {
  fs.writeFileSync(configFile, YAML.stringify(config));
}

describe("alcove config show --json", () => {
  test("lists a setting of every block, each with its value and source", async () => {
    writeConfig(SFTP_CONFIG);
    const output = await showJson();
    expect(output.version).toBe(CONFIG_SHOW_OUTPUT_VERSION);
    const expected: Array<[string, Omit<ConfigShowSetting, "key">]> = [
      ["connection.channel", { source: "file", value: "sftp" }],
      ["connection.server.port", { source: "file", value: 2222 }],
      [
        "connection.server.host_key_fingerprint",
        { source: "file", value: `SHA256:${"A".repeat(43)}` },
      ],
      ["connection.options.poll_interval_ms", { source: "file", value: 30000 }],
      ["connection.options.peer_id", { source: "default" }],
      ["linkage_terms.identity", { source: "file", value: "Test Party" }],
      [
        "linkage_terms.linkage_strategy",
        { source: "default", value: "cascade" },
      ],
      [
        "linkage_terms.linkage_keys[0].elements[0].field",
        { source: "file", value: "ssn" },
      ],
      ["metadata[1].role", { source: "file", value: "identifier" }],
      [
        "standardization[0].steps[0].function",
        { source: "file", value: "trim" },
      ],
      ["authentication.token_max_age_days", { source: "file", value: 90 }],
      ["signing.mode", { source: "file", value: "none" }],
      ["signing.partner_fingerprint", { source: "default" }],
      [
        "key_store.address",
        { source: "file", value: "https://vault.example.org:8200" },
      ],
      [
        "retention_disposition",
        { source: "file", value: "Filed for seven years." },
      ],
      ["include_own_columns", { source: "file", value: "disclosed" }],
      ["include_matching_key", { source: "file", value: false }],
      ["csv_delimiter", { source: "file", value: "|" }],
      ["expected_partner_deduplicate", { source: "invitation", value: true }],
    ];
    for (const [key, setting] of expected)
      expect(settingAt(output, key), key).toEqual({ key, ...setting });
    const keys = output.settings.map((setting) => setting.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test("marks the relay an acceptance recorded as from the invitation", async () => {
    writeConfig(WEBRTC_CONFIG);
    const output = await showJson();
    expect(settingAt(output, "connection.invitation_relay.turn")).toEqual({
      key: "connection.invitation_relay.turn",
      source: "invitation",
      value: ["turn:relay.example.org:3478"],
    });
    expect(settingAt(output, "connection.allowed_relays")?.source).toBe("file");
  });

  test("states each problem on the setting it belongs to, and none on a setting the file does not state", async () => {
    writeConfig(SFTP_CONFIG);
    const output = await showJson();
    const withProblems = Object.fromEntries(
      output.settings
        .filter((setting) => setting.problems !== undefined)
        .map((setting) => [setting.key, setting.problems]),
    );
    expect(withProblems).toEqual({
      "connection.server.username": ["placeholder"],
      "connection.server.password": ["typedCredential"],
      "authentication.shared_secret": ["ignored"],
      "signing.identity_file": ["unread"],
    });
  });

  test("uses only the sources and problems the contract declares", async () => {
    const seen = { sources: new Set<string>(), problems: new Set<string>() };
    for (const config of [SFTP_CONFIG, WEBRTC_CONFIG]) {
      writeConfig(config);
      for (const setting of (await showJson()).settings) {
        seen.sources.add(setting.source);
        for (const problem of setting.problems ?? [])
          seen.problems.add(problem);
        expect(
          setting.value === undefined || setting.secret === undefined,
          setting.key,
        ).toBe(true);
      }
    }
    expect([...seen.sources].sort()).toEqual(
      [...CONFIG_SETTING_SOURCES].sort(),
    );
    expect([...seen.problems].sort()).toEqual(
      [...CONFIG_SETTING_PROBLEMS].sort(),
    );
  });
});

describe("alcove config show, the listing", () => {
  test("names the file and lists each setting the JSON form does, once", async () => {
    writeConfig(SFTP_CONFIG);
    const { exit, stdout, stderr } = await show();
    expect(exit).toBe("");
    expect(stderr).toBe("");
    const lines = stdout.trimEnd().split("\n");
    expect(lines[0]).toBe(`Settings in config file ${configFile}:`);
    for (const setting of (await showJson()).settings)
      expect(
        lines.filter((line) => line.startsWith(`  ${setting.key}: `)),
        setting.key,
      ).toHaveLength(1);
  });

  test("shows each value, its source where it is not the file, and each problem under its setting", async () => {
    writeConfig(SFTP_CONFIG);
    const lines = (await show()).stdout.split("\n");
    expect(lines).toContain('  connection.server.host: "sftp.example.org"');
    expect(lines).toContain(
      '  linkage_terms.linkage_strategy: "cascade" (default)',
    );
    expect(lines).toContain(
      "  expected_partner_deduplicate: true (recorded from your partner's invitation)",
    );
    expect(lines).toContain("  connection.options.peer_id: (not set)");
    expect(lines).toContain("  signing.partner_fingerprint: (not set)");
    const username = lines.indexOf(
      '  connection.server.username: "REPLACE_WITH_SFTP_USERNAME"',
    );
    expect(lines[username + 1]).toBe(
      "    Problem: This is still a REPLACE_WITH_... placeholder. Replace it " +
        "with this exchange's value.",
    );
  });

  test("states what to do under a setting a run does not read", async () => {
    writeConfig(SFTP_CONFIG);
    const lines = (await show()).stdout.split("\n");
    const identityFile = lines.indexOf(
      '  signing.identity_file: "./identity.json"',
    );
    expect(identityFile).toBeGreaterThan(-1);
    expect(lines[identityFile + 1]).toBe(
      "    Problem: A run with this configuration's other settings does not " +
        "read it. Remove it, or change the setting that makes a run skip it.",
    );
  });

  test("lists the template alcove init writes, its placeholders as problems", async () => {
    const exitSpy = captureProcessExit();
    const stdio = captureStdio();
    try {
      await buildCli([
        "init",
        "--config-file",
        configFile,
        "--identity",
        "Test Party",
      ]).parseAsync();
    } finally {
      stdio.restore();
      exitSpy.mockRestore();
    }
    const output = await showJson();
    expect(settingAt(output, "connection.server.host")?.problems).toEqual([
      "placeholder",
    ]);
  });
});

describe("alcove config show, the value a run uses", () => {
  test("shows csv_delimiter: tab as the tab, escaped once in the listing", async () => {
    writeConfig({ ...SFTP_CONFIG, csv_delimiter: "tab" });
    expect(settingAt(await showJson(), "csv_delimiter")).toEqual({
      key: "csv_delimiter",
      source: "file",
      value: "\t",
    });
    expect((await show()).stdout.split("\n")).toContain(
      '  csv_delimiter: "\\t"',
    );
  });

  test("escapes a backslash and a character outside printable ASCII once in the listing", async () => {
    writeConfig({
      ...SFTP_CONFIG,
      retention_disposition: "C:\\data \u00e9",
    });
    expect((await show()).stdout.split("\n")).toContain(
      '  retention_disposition: "C:\\\\data \\u00e9"',
    );
    expect(settingAt(await showJson(), "retention_disposition")?.value).toBe(
      "C:\\data \u00e9",
    );
  });
});

describe("alcove config show, the shared secret and its expiry", () => {
  const orderedKeys = async (): Promise<string[]> =>
    (await showJson()).settings.map((setting) => setting.key);

  test("a block holding only those lists no setting of its own, the secret where the block is", async () => {
    writeConfig({
      ...SFTP_CONFIG,
      authentication: { shared_secret: TYPED_SHARED_SECRET },
    });
    const keys = await orderedKeys();
    expect(keys).not.toContain("authentication");
    const at = keys.indexOf("authentication.shared_secret");
    expect(at).toBeGreaterThan(-1);
    expect(keys[at - 1]).toMatch(/^standardization\[/);
    expect(keys[at + 1]).toBe("signing.mode");
    const output = await showJson();
    expect(settingAt(output, "authentication.shared_secret")).toEqual({
      key: "authentication.shared_secret",
      source: "file",
      secret: "present",
      problems: ["ignored"],
    });
    expect(output.settings.filter((s) => s.problems?.length)).toHaveLength(4);
    const lines = (await show()).stdout.split("\n");
    expect(lines).toContain(
      "  authentication.shared_secret: present (value not shown)",
    );
    expect(lines.some((line) => line.startsWith("  authentication:"))).toBe(
      false,
    );
  });

  test("a block with a setting of its own lists the secret among them", async () => {
    writeConfig({
      ...SFTP_CONFIG,
      authentication: {
        shared_secret: TYPED_SHARED_SECRET,
        expires: "2030-01-01",
        token_max_age_days: 90,
      },
    });
    const keys = await orderedKeys();
    const at = keys.indexOf("authentication.token_max_age_days");
    expect(keys.slice(at, at + 3)).toEqual([
      "authentication.token_max_age_days",
      "authentication.shared_secret",
      "authentication.expires",
    ]);
    expect(keys).not.toContain("authentication");
  });

  test("a file stating both spellings of the secret lists it once, as ignored", async () => {
    fs.writeFileSync(
      configFile,
      YAML.stringify({ ...SFTP_CONFIG, authentication: undefined }) +
        `authentication:\n  sharedSecret: ${TYPED_SHARED_SECRET}\n` +
        `  shared_secret: ${TYPED_SHARED_SECRET}\n`,
    );
    const output = await showJson();
    expect(
      output.settings.filter(
        (setting) => setting.key === "authentication.shared_secret",
      ),
    ).toEqual([
      {
        key: "authentication.shared_secret",
        source: "file",
        secret: "present",
        problems: ["ignored"],
      },
    ]);
    const lines = (await show()).stdout.split("\n");
    expect(
      lines.filter((line) => line.startsWith("  authentication.shared_secret")),
    ).toHaveLength(1);
  });
});

describe("alcove config show, a credential", () => {
  test.each([
    ["sftp", SFTP_CONFIG],
    ["webrtc", WEBRTC_CONFIG],
  ])(
    "the %s configuration's credentials appear in neither form",
    async (_channel, config) => {
      writeConfig(config);
      const listing = await show();
      const json = await show("--json");
      for (const output of [listing, json])
        for (const secret of SECRETS) {
          expect(output.stdout).not.toContain(secret);
          expect(output.stderr).not.toContain(secret);
        }
    },
  );

  test("is shown as present or absent", async () => {
    writeConfig(SFTP_CONFIG);
    const sftp = await showJson();
    expect(settingAt(sftp, "connection.server.password")).toMatchObject({
      source: "file",
      secret: "present",
    });
    expect(settingAt(sftp, "connection.server.private_key")).toEqual({
      key: "connection.server.private_key",
      source: "default",
      secret: "absent",
    });
    expect(settingAt(sftp, "authentication.shared_secret")).toMatchObject({
      secret: "present",
    });
    writeConfig(WEBRTC_CONFIG);
    const webrtc = await showJson();
    for (const key of [
      "connection.server.key",
      "connection.turn[0].credential",
      "connection.turn[1].api_token",
      "connection.provider_options",
    ])
      expect(settingAt(webrtc, key), key).toEqual({
        key,
        source: "file",
        secret: "present",
      });
    const listing = (await show()).stdout.split("\n");
    expect(listing).toContain(
      "  connection.turn[0].credential: present (value not shown)",
    );
    writeConfig(SFTP_CONFIG);
    expect((await show()).stdout.split("\n")).toContain(
      "  connection.server.private_key: absent",
    );
  });
});

describe("alcove config show, a list read to other entries than it wrote", () => {
  const webrtcWithTurn = (turn: object[]) => ({
    connection: {
      channel: "webrtc",
      server: { host: "broker.example.org" },
      turn,
    },
    linkage_terms: LINKAGE_TERMS,
  });
  const turnSettings = (output: ConfigShowOutput, index: number) =>
    output.settings.filter((setting) =>
      setting.key.startsWith(`connection.turn[${index}].`),
    );

  test("each entry split from a comma-joined turn url takes its settings' sources from the entry it was read from", async () => {
    writeConfig(
      webrtcWithTurn([
        {
          url: "turn:a.example.org:3478,turn:b.example.org:3478",
          username: "alcove",
          credential: "@./turn.txt",
        },
      ]),
    );
    const output = await showJson();
    for (const [index, url] of [
      "turn:a.example.org:3478",
      "turn:b.example.org:3478",
    ].entries()) {
      expect(turnSettings(output, index)).toEqual([
        { key: `connection.turn[${index}].url`, source: "file", value: url },
        {
          key: `connection.turn[${index}].username`,
          source: "file",
          value: "alcove",
        },
        {
          key: `connection.turn[${index}].credential`,
          source: "file",
          secret: "present",
        },
      ]);
    }
    expect(turnSettings(output, 2)).toEqual([]);
  });

  test("shows the problem of a setting so read on each entry", async () => {
    writeConfig(
      webrtcWithTurn([
        {
          url: "turn:a.example.org:3478,turn:b.example.org:3478",
          username: "alcove",
          credential: "REPLACE_WITH_TURN_CREDENTIAL",
        },
      ]),
    );
    const output = await showJson();
    for (const index of [0, 1])
      expect(settingAt(output, `connection.turn[${index}].credential`)).toEqual(
        {
          key: `connection.turn[${index}].credential`,
          source: "file",
          secret: "present",
          problems: ["placeholder"],
        },
      );
    const lines = (await show()).stdout.split("\n");
    expect(
      lines.filter(
        (line) =>
          line ===
          "    Problem: This is still a REPLACE_WITH_... placeholder. " +
            "Replace it with this exchange's value.",
      ),
    ).toHaveLength(2);
  });

  test("a url of a joined entry that is not valid refuses the file, naming the url by position and never its text", async () => {
    writeConfig(
      webrtcWithTurn([
        {
          url: "turn:a.example.org:3478,ftp:SECRETHOST,turn:c.example.org:3478",
          username: "first",
          credential: "@./first.txt",
        },
      ]),
    );
    for (const args of [[], ["--json"]]) {
      const { exit, stdout, stderr } = await show(...args);
      expect(exit).toBe("exit:64");
      expect(stdout).toBe("");
      expect(stderr).toContain(
        "connection.turn.0.url: the 2nd turn url in the 1st entry must " +
          "begin with turn: or turns:",
      );
      expect(stderr).not.toContain("SECRETHOST");
    }
  });

  test("a field the written entry does not state is not listed as the file's, and a default stays a default", async () => {
    writeConfig(
      webrtcWithTurn([
        { url: "turn:a.example.org:3478,turn:b.example.org:3478" },
      ]),
    );
    const output = await showJson();
    expect(turnSettings(output, 1).map(({ key }) => key)).toEqual([
      "connection.turn[1].url",
    ]);
    expect(settingAt(output, "linkage_terms.linkage_strategy")).toEqual({
      key: "linkage_terms.linkage_strategy",
      source: "default",
      value: "cascade",
    });
  });

  test("a payload column kept past a repeated one takes its source from the entry that states it", async () => {
    writeConfig({
      ...webrtcWithTurn([]),
      connection: WEBRTC_CONFIG.connection,
      linkage_terms: {
        ...LINKAGE_TERMS,
        payload: {
          send: [
            { name: "program" },
            { name: "program" },
            { name: "cohort", description: "the year entered" },
          ],
        },
      },
    });
    const output = await showJson();
    expect(
      settingAt(output, "linkage_terms.payload.send[1].description"),
    ).toEqual({
      key: "linkage_terms.payload.send[1].description",
      source: "file",
      value: "the year entered",
    });
  });
});

describe("alcove config show, a create-mode server with no host yet", () => {
  const PROVISION = {
    mode: "create",
    host: "api.example.org",
    path: "/create",
    auth: { bearer: "@./provision.token" },
  };
  const hostless: Array<[string, object]> = [
    ["sftp", { port: 2222, username: "alice", provision: PROVISION }],
    ["webrtc", { provision: PROVISION }],
  ];

  test.each(hostless)(
    "lists a %s file's host as not set, with no problem, and its other settings as with a host",
    async (channel, server) => {
      const config = (stated: object) => ({
        connection: { channel, server: { ...stated, ...server } },
        linkage_terms: LINKAGE_TERMS,
      });
      writeConfig(config({ host: "made.example.org" }));
      const filled = await showJson();
      writeConfig(config({}));
      const output = await showJson();

      const key = "connection.server.host";
      expect(output.version).toBe(CONFIG_SHOW_OUTPUT_VERSION);
      expect(output.settings.filter((shown) => shown.key === key)).toEqual([
        { key, source: "default" },
      ]);
      expect(output.settings.filter((shown) => shown.key !== key)).toEqual(
        filled.settings.filter((shown) => shown.key !== key),
      );
      expect(output.settings.flatMap((shown) => shown.problems ?? [])).toEqual(
        [],
      );

      const { exit, stdout, stderr } = await show();
      expect(exit).toBe("");
      expect(stderr).toBe("");
      expect(stdout.split("\n")).toContain(
        "  connection.server.host: (not set)",
      );
      expect(stdout).toContain(
        '  connection.server.provision.host: "api.example.org"\n',
      );
      expect(stdout).not.toContain("Problem:");
    },
  );
});

describe("alcove config show refuses", () => {
  const refusals: Array<[string, () => void, RegExp]> = [
    ["a missing configuration", () => undefined, /does not exist/],
    [
      "an unreadable configuration",
      () => fs.mkdirSync(configFile),
      /could not be read \(EISDIR\)/,
    ],
    [
      "a configuration that is not YAML",
      () => fs.writeFileSync(configFile, "connection: [unclosed\n"),
      /could not be parsed as YAML/,
    ],
    [
      "an invalid configuration",
      () =>
        writeConfig({
          ...SFTP_CONFIG,
          connection: { ...SFTP_CONFIG.connection, channel: "ftp" },
        }),
      /is not a valid exchange spec: connection/,
    ],
    [
      "an sftp server with no host and no create-mode provision",
      () =>
        writeConfig({
          connection: { channel: "sftp", server: { username: "alice" } },
          linkage_terms: LINKAGE_TERMS,
        }),
      /connection\.server\.host/,
    ],
  ];

  test.each(refusals)(
    "%s, naming the file and the cause, with nothing on stdout",
    async (_name, arrange, cause) => {
      arrange();
      for (const args of [[], ["--json"]]) {
        const { exit, stdout, stderr } = await show(...args);
        expect(exit).toBe("exit:64");
        expect(stdout).toBe("");
        expect(stderr).toContain(configFile);
        expect(stderr).toMatch(cause);
      }
    },
  );
});

test("two names cut to one key are both listed, and a placeholder is reported on its own", async () => {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...WEBRTC_CONFIG,
      about: {
        "http://a.example": "REPLACE_WITH_NOTE",
        "http://b.example": "a note",
      },
    }),
  );
  const { stdout } = await show("--json");
  const { settings } = JSON.parse(stdout) as ConfigShowOutput;
  expect(settings.filter(({ key }) => key.startsWith("about"))).toEqual([
    {
      key: "about.http:",
      source: "file",
      value: "REPLACE_WITH_NOTE",
      problems: ["placeholder"],
    },
    { key: "about.http:", source: "file", value: "a note" },
  ]);
  const listing = await show();
  expect(listing.stdout.match(/^ {2}about\.http:: /gm)).toHaveLength(2);
});
