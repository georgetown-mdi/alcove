import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import { z } from "zod";
import { ExchangeSpecSchema } from "@alcove/core/config/exchangeSpec";
import { snakeizeKey } from "@alcove/document-schema/camelizeKeys";
import {
  changeableSettings,
  type ChangeableSetting,
} from "@alcove/party-files/changeableSettings";

import { buildCli } from "../../../src/cliParser";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-config-set-list-"));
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

test("the shared list has exactly the settings config set accepts", async () => {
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
    changeableSettings()
      .map(({ name }) => name)
      .sort(),
  ).toEqual(accepted.sort());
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
  // The schema takes a port of 0 on webrtc, which no run can dial.
  "connection.server.port": "2022",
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

function sampleValue({ name, forms: [first] }: ChangeableSetting): string {
  if (Object.hasOwn(SAMPLES, name)) return SAMPLES[name];
  if (first.kind === "boolean") return "true";
  if (first.kind === "integer") return String(first.minimum);
  return first.values?.[0] ?? "sample";
}

describe("a setting marked editable", () => {
  test.each(
    changeableSettings()
      .filter(({ editable }) => editable)
      .map((setting) => ({ name: setting.name, setting })),
  )("$name is given a value by config set", async ({ name, setting }) => {
    const configFile = path.join(dir, "alcove.yaml");
    const refusals: string[] = [];
    let taken = false;
    for (const configuration of CONFIGURATIONS) {
      fs.writeFileSync(configFile, YAML.stringify(configuration));
      const { exit, stderr } = await runConfig([
        "set",
        "--config-file",
        configFile,
        `${name}=${sampleValue(setting)}`,
        ...(BESIDE[name] ?? []),
      ]);
      if (exit !== "") {
        refusals.push(stderr);
        continue;
      }
      taken = true;
      expect(setting.channels).toContain(configuration.connection.channel);
      expect(
        YAML.parseDocument(fs.readFileSync(configFile, "utf8")).hasIn(
          name.split("."),
        ),
      ).toBe(true);
    }
    expect(taken, refusals.join("\n")).toBe(true);
  });
});

test("the list's credentials are exactly those config set refuses as typed", async () => {
  const missing = path.join(dir, "not-there.yaml");
  const refusedAsTyped: string[] = [];
  const editable = changeableSettings().filter((setting) => setting.editable);
  for (const { name } of editable) {
    const { stderr } = await runConfig([
      "set",
      "--config-file",
      missing,
      `${name}=typed`,
    ]);
    if (stderr.includes(`${name} is a credential`)) refusedAsTyped.push(name);
  }
  const credentials = editable
    .filter(({ credential }) => credential)
    .map(({ name }) => name);
  expect(credentials).toContain("connection.server.password");
  expect(credentials).toContain("key_store.auth.service_account_token");
  expect(credentials).toEqual(refusedAsTyped);
});
