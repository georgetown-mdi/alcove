import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import { z } from "zod";
import {
  CONFIG_DESCRIBE_OUTPUT_VERSION,
  CONFIG_SETTING_TYPES,
  type ConfigDescribeOutput,
  type ConfigDescribeSetting,
} from "@alcove/cli-contract";
import { ExchangeSpecSchema } from "@alcove/core/config/exchangeSpec";
import { snakeizeKey } from "@alcove/document-schema/camelizeKeys";

import { buildCli } from "../../../src/cliParser";
import { describedSettings } from "../../../src/commands/configDescribe";
import { SETTING_HELP } from "../../../src/config/settingHelp";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-config-describe-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Run `alcove config ...args`, returning its exit and what it printed. */
async function runConfig(
  args: readonly string[],
): Promise<{ exit: string; stdout: string; stderr: string }> {
  const consoleErrors: string[] = [];
  const errorSpy = vi
    .spyOn(console, "error")
    .mockImplementation((...parts: unknown[]) => {
      consoleErrors.push(parts.map(String).join(" "));
    });
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  let exit = "";
  try {
    await buildCli(["config", ...args]).parseAsync();
  } catch (err) {
    exit = err instanceof Error ? err.message : String(err);
  } finally {
    stdio.restore();
    exitSpy.mockRestore();
    errorSpy.mockRestore();
  }
  return {
    exit,
    stdout: stdio.stdoutWrites.join(""),
    stderr: [...consoleErrors, ...stdio.stderrWrites].join("\n"),
  };
}

interface SchemaNode {
  properties?: Record<string, SchemaNode>;
  anyOf?: SchemaNode[];
  oneOf?: SchemaNode[];
}

/** Every dotted name of the schema outside a list, the refused ones included. */
function schemaNames(node: SchemaNode, prefix = ""): string[] {
  return [
    ...(node.anyOf ?? node.oneOf ?? []).flatMap((option) =>
      schemaNames(option, prefix),
    ),
    ...Object.entries(node.properties ?? {}).flatMap(([key, value]) => {
      const name = `${prefix}${snakeizeKey(key)}`;
      return [name, ...schemaNames(value, `${name}.`)];
    }),
  ];
}

test("the listing has exactly the settings config set accepts", async () => {
  const names = new Set(
    schemaNames(
      z.toJSONSchema(ExchangeSpecSchema, {
        io: "input",
        unrepresentable: "any",
      }) as SchemaNode,
    ),
  );
  // A name is refused before the file is read, so only an accepted one reaches
  // the refusal of a file that is not there.
  const missing = path.join(dir, "not-there.yaml");
  const accepted: string[] = [];
  for (const name of names) {
    const { exit, stderr } = await runConfig([
      "set",
      "--config-file",
      missing,
      "--unset",
      name,
    ]);
    expect(exit).toBe("exit:64");
    if (stderr.includes("not-there.yaml")) accepted.push(name);
  }
  expect(accepted).toContain("connection.options.poll_interval_ms");
  expect(accepted).not.toContain("authentication.shared_secret");
  expect(accepted).not.toContain("linkage_terms.identity");
  expect(
    describedSettings()
      .map(({ key }) => key)
      .sort(),
  ).toEqual(accepted.sort());
});

test("every listed setting has help, and no help is for another", () => {
  expect(Object.keys(SETTING_HELP).sort()).toEqual(
    describedSettings()
      .map(({ key }) => key)
      .sort(),
  );
  for (const help of Object.values(SETTING_HELP)) {
    expect(help).toMatch(/^[A-Z][ -~]*\.$/);
    expect(help).not.toMatch(/--|'alcove |\bRun '/);
  }
});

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

const FINGERPRINT = "iWD-ZB69Oz6gOpaX_OoC7sD8ohIZj2lETC9qbl-IbPg";

/** A configuration of each channel, with every block a setting needs whole. */
const CONFIGURATIONS = [
  {
    connection: {
      channel: "sftp",
      server: {
        host: "sftp.example.org",
        username: "agency-a",
        password: "@./password",
        provision: { host: "wake.example.org", auth: { bearer: "@./token" } },
      },
      options: { timestamp_in_filename: true, lockless_rendezvous: true },
    },
    linkage_terms: LINKAGE_TERMS,
    signing: {
      mode: "none",
      partner_fingerprint: FINGERPRINT,
      partner_predecessor: {
        fingerprint: FINGERPRINT,
        replaced_on: "2026-01-02",
      },
    },
    key_store: {
      backend: "vault",
      address: "https://vault.example.org:8200",
      path: "alcove/agency-b",
      auth: { method: "kubernetes", role: "alcove-agency-b" },
    },
  },
  {
    connection: { channel: "filedrop", path: "/mnt/share" },
    linkage_terms: LINKAGE_TERMS,
  },
  {
    connection: {
      channel: "webrtc",
      server: { host: "peers.example.org" },
      role: "inviter",
      turn: [{ url: "turn:relay.example.org:3478" }],
      relay_registrar: {
        url: "https://registrar.example.org",
        exchange_id: "exchange-1",
      },
      invitation_relay: {
        turn: ["turn:relay.example.net:3478"],
        websocket: "wss://relay.example.net/relay",
      },
    },
    linkage_terms: LINKAGE_TERMS,
  },
];

/** A value for each setting whose types do not give one. */
const SAMPLES: Record<string, string> = {
  "connection.allowed_relays": "[relay.example.org]",
  "connection.inbound_path": "/mnt/from-partner",
  "connection.invitation_relay.registrar": "https://registrar.example.net",
  "connection.invitation_relay.websocket": "wss://other.example.net/relay",
  "connection.outbound_path": "/mnt/to-partner",
  "connection.path": "/mnt/other",
  "connection.relay_registrar.url": "https://other.example.org",
  "connection.server.host_key_fingerprint": `SHA256:${"A".repeat(43)}`,
  "connection.server.password": "@./other-password",
  "connection.server.private_key": "@./key",
  "connection.server.private_key_passphrase": "@./passphrase",
  "connection.server.provision.auth.bearer": "@./other-token",
  "connection.server.provision.auth.password": "@./service-password",
  "connection.sftp_relay": "wss://relay.example.org/sftp",
  "connection.stun": "[stun:stun.example.org]",
  "connection.websocket_relay": "wss://relay.example.org/relay",
  csv_delimiter: "|",
  "key_store.address": "https://other.example.org:8200",
  "key_store.auth.service_account_token": "@./service-account-token",
  "signing.partner_fingerprint": FINGERPRINT,
  "signing.partner_predecessor.fingerprint": FINGERPRINT,
  "signing.partner_predecessor.replaced_on": "2026-02-03",
};

const SPLIT_FOLDERS = ["connection.options.retain_files=true"];

/** What a setting needs changed beside it. */
const BESIDE: Record<string, string[]> = {
  "connection.inbound_path": [
    ...SPLIT_FOLDERS,
    "connection.outbound_path=/mnt/to-partner",
    "--unset",
    "connection.path",
  ],
  "connection.outbound_path": [
    ...SPLIT_FOLDERS,
    "connection.inbound_path=/mnt/from-partner",
    "--unset",
    "connection.path",
  ],
  "connection.server.inbound_path": [
    ...SPLIT_FOLDERS,
    "connection.server.outbound_path=to-partner",
  ],
  "connection.server.outbound_path": [
    ...SPLIT_FOLDERS,
    "connection.server.inbound_path=from-partner",
  ],
  "connection.server.private_key": ["--unset", "connection.server.password"],
  "connection.server.private_key_passphrase": [
    "connection.server.private_key=@./key",
    "--unset",
    "connection.server.password",
  ],
  "connection.server.provision.auth.password": [
    "connection.server.provision.auth.username=agency-a",
    "--unset",
    "connection.server.provision.auth.bearer",
  ],
  "connection.server.provision.auth.username": [
    "connection.server.provision.auth.password=@./service-password",
    "--unset",
    "connection.server.provision.auth.bearer",
  ],
};

function sampleValue({ key, types: [first] }: ConfigDescribeSetting): string {
  if (Object.hasOwn(SAMPLES, key)) return SAMPLES[key];
  if (first.type === "boolean") return "true";
  if (first.type === "integer") return String(first.minimum);
  return first.values?.[0] ?? "sample";
}

describe("a setting marked editable", () => {
  test.each(
    describedSettings()
      .filter(({ editable }) => editable)
      .map((setting) => ({ ...setting, setting })),
  )("$key is given a value by config set", async ({ key, setting }) => {
    const configFile = path.join(dir, "alcove.yaml");
    const refusals: string[] = [];
    let taken = false;
    for (const configuration of CONFIGURATIONS) {
      fs.writeFileSync(configFile, YAML.stringify(configuration));
      const { exit, stderr } = await runConfig([
        "set",
        "--config-file",
        configFile,
        `${key}=${sampleValue(setting)}`,
        ...(BESIDE[key] ?? []),
      ]);
      if (exit !== "") {
        refusals.push(stderr);
        continue;
      }
      taken = true;
      expect(
        YAML.parseDocument(fs.readFileSync(configFile, "utf8")).hasIn(
          key.split("."),
        ),
      ).toBe(true);
    }
    expect(taken, refusals.join("\n")).toBe(true);
  });
});

test("a fileReference is exactly a setting config set refuses as typed", async () => {
  const missing = path.join(dir, "not-there.yaml");
  const refusedAsTyped: string[] = [];
  const references: string[] = [];
  for (const { key, types, editable } of describedSettings()) {
    if (!editable) continue;
    if (types.some(({ type }) => type === "fileReference")) {
      expect(types).toEqual([{ type: "fileReference" }]);
      references.push(key);
    }
    const { stderr } = await runConfig([
      "set",
      "--config-file",
      missing,
      `${key}=typed`,
    ]);
    if (stderr.includes(`${key} is a credential`)) refusedAsTyped.push(key);
  }
  expect(references).toContain("connection.server.password");
  expect(references).toContain("key_store.auth.service_account_token");
  expect(references).toEqual(refusedAsTyped);
});

test.each(["connection", "connection.server", "key_store.auth"])(
  "%s is listed, and its removal is refused where the configuration needs it",
  async (key) => {
    expect(describedSettings()).toContainEqual(
      expect.objectContaining({ key, editable: false }),
    );
    const configFile = path.join(dir, "alcove.yaml");
    fs.writeFileSync(configFile, YAML.stringify(CONFIGURATIONS[0]));
    const { exit } = await runConfig([
      "set",
      "--config-file",
      configFile,
      "--unset",
      key,
    ]);
    expect(exit).toBe("exit:64");
  },
);

test("a block and a list of entries are the settings marked not editable", () => {
  const removable = describedSettings().filter(({ editable }) => !editable);
  expect(removable.map(({ key }) => key)).toContain("key_store");
  expect(removable.map(({ key }) => key)).toContain("connection.turn");
  for (const { types } of removable)
    expect(["block", "entries"]).toContain(types[0].type);
});

test("--json prints one line holding each setting's types, bounds and values", async () => {
  const { exit, stdout, stderr } = await runConfig(["describe", "--json"]);
  expect(exit).toBe("");
  expect(stderr).toBe("");
  expect(stdout).toMatch(/^[ -~]+\n$/);
  const output = JSON.parse(stdout) as ConfigDescribeOutput;
  expect(Object.keys(output)).toEqual(["version", "settings"]);
  expect(output.version).toBe(CONFIG_DESCRIBE_OUTPUT_VERSION);
  for (const { types } of output.settings)
    for (const { type } of types) expect(CONFIG_SETTING_TYPES).toContain(type);
  const typesOf = (name: string) =>
    output.settings.find(({ key }) => key === name)?.types;
  expect(typesOf("connection.channel")).toEqual([
    { type: "text", values: ["webrtc", "sftp", "filedrop"] },
  ]);
  expect(typesOf("connection.options.ignore_files_older_than_ms")).toEqual([
    { type: "integer", minimum: 1, maximum: 2147483647 },
    { type: "text", values: ["infinite"] },
  ]);
  expect(typesOf("key_store.path")).toEqual([
    { type: "text", minLength: 1, maxLength: 1024 },
  ]);
  expect(typesOf("connection.server.host_key_fingerprint")).toEqual([
    { type: "text" },
    { type: "list" },
  ]);
  expect(typesOf("connection.server.private_key")).toEqual([
    { type: "fileReference" },
  ]);
  expect(typesOf("connection.turn")).toEqual([{ type: "entries" }]);
  expect(
    output.settings.find(({ key }) => key === "signing.mode"),
  ).toStrictEqual({
    key: "signing.mode",
    types: [{ type: "text", values: ["none", "certificate"] }],
    editable: true,
    help: SETTING_HELP["signing.mode"],
  });
});

test("the listing gives a name as config set takes it, what it takes, and its help", async () => {
  const { exit, stdout } = await runConfig(["describe"]);
  expect(exit).toBe("");
  const lines = stdout.split("\n");
  const under = (line: string) => lines[lines.indexOf(line) + 1];
  expect(lines[0]).toBe(
    "Settings to change with 'alcove config set NAME=VALUE':",
  );
  for (const [line, key] of [
    [
      "  connection.options.poll_interval_ms: a whole number from 1 to 2147483647",
      "connection.options.poll_interval_ms",
    ],
    ["  signing.mode: none or certificate", "signing.mode"],
    ["  connection.channel: webrtc, sftp, or filedrop", "connection.channel"],
    ["  include_matching_key: true or false", "include_matching_key"],
    ["  format_version: a whole number, at least 1", "format_version"],
    ["  key_store.path: text of at most 1024 characters", "key_store.path"],
    [
      "  connection.server.host_key_fingerprint: text, or a list, such as [a, b]",
      "connection.server.host_key_fingerprint",
    ],
    [
      "  connection.server.password: @ and the path of the file that holds it",
      "connection.server.password",
    ],
    ["  key_store: a block of settings", "key_store"],
    ["  connection.turn: a list of entries", "connection.turn"],
  ]) {
    expect(lines).toContain(line);
    expect(under(line)).toBe(`    ${SETTING_HELP[key]}`);
  }
  const removable = lines.indexOf(
    "Settings to remove whole with 'alcove config set --unset NAME', which is " +
      "refused where the configuration needs the setting, or to edit in " +
      "alcove.yaml:",
  );
  expect(removable).toBeGreaterThan(0);
  expect(lines.indexOf("  signing.mode: none or certificate")).toBeLessThan(
    removable,
  );
  expect(lines.indexOf("  key_store: a block of settings")).toBeGreaterThan(
    removable,
  );
});

test("takes no --config-file, since it reads no file", async () => {
  const { exit, stdout } = await runConfig([
    "describe",
    "--config-file",
    "alcove.yaml",
  ]);
  expect(exit).toBe("exit:64");
  expect(stdout).toBe("");
});
