// A Vault secret whose `key_file` field no run can read, met by each command
// that reads it: what the command says to do, and that taking the step lets
// the same command finish.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { encodeInvitation } from "@alcove/core/config/invitation";
import { serializeKeyFile } from "@alcove/core/config/keyFile";

import { buildCli } from "../../../src/cliParser";
import { saveKeyFile } from "../../../src/keyFile";
import { captureProcessExit } from "../../exitCapture";
import { fakeVault, type FakeVault } from "../../fakeVault";
import { FUTURE, sampleToken } from "../../invitationDisplayTestSupport";
import { captureStdio } from "../../loggingTestSupport";

const HELD_SECRET = "A".repeat(43);

const NEWER_VERSION = 987654321;

type Problem = "not JSON" | "malformed" | "newer";

const STORED: { readonly [P in Problem]: string } = {
  "not JSON": `{"sharedSecret": ${HELD_SECRET}`,
  malformed: JSON.stringify({ sharedSecret: `${HELD_SECRET}?` }),
  newer: JSON.stringify({ version: NEWER_VERSION, sharedSecret: HELD_SECRET }),
};

const PROBLEMS = Object.keys(STORED) as Problem[];

const LOCATION =
  "the Vault secret secret/alcove/agency-b at https://vault.example.org:8200";

const FACTS: { readonly [P in Problem]: string } = {
  "not JSON": `the key_file field of ${LOCATION} is not JSON`,
  malformed:
    `the key stored in ${LOCATION} is not a key file this version of Alcove ` +
    "can read",
  newer:
    `the key stored in ${LOCATION} was written by a newer version of Alcove, ` +
    "in a format this version cannot read",
};

const STORE_STEP =
  "Store the key file's contents in the secret's key_file field, as " +
  "key_file=@.alcove.key";
const REPAIR_STEP =
  "Repair the key in the secret's key_file field (do not put an older copy " +
  "in its place)";
const LOST_STEP =
  "If you cannot, have the secret's current version deleted in Vault, then " +
  "run 'alcove exchange --invitation INVITATION' with a new invitation from " +
  "your partner, which writes the key to the secret.";

let dir: string;
let configFile: string;
let keyFile: string;
let input: string;
let vault: FakeVault;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-unreadable-key-"));
  configFile = path.join(dir, "alcove.yaml");
  keyFile = path.join(dir, ".alcove.key");
  input = path.join(dir, "input.csv");
  fs.writeFileSync(
    input,
    "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,123456789\n",
  );
  fs.writeFileSync(
    path.join(dir, "sa-token"),
    "eyJfake-service-account-token\n",
  );
  vault = fakeVault();
  vi.stubGlobal("fetch", vault.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeConfig(connection: Record<string, unknown>): void {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection,
      linkage_terms: {
        version: "1.0.0",
        identity: "Agency A",
        date: "2025-01-01",
        algorithm: "psi",
        linkage_strategy: "cascade",
        output: { expects_output: true, share_with_partner: false },
        deduplicate: false,
        linkage_fields: [{ name: "ssn", type: "ssn" }],
        linkage_keys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
      },
      key_store: {
        backend: "vault",
        address: vault.address,
        path: vault.path,
        auth: {
          method: "kubernetes",
          role: vault.role,
          service_account_token: "@sa-token",
        },
      },
    }),
  );
}

const vaultFlags = (): string[] => [
  "--vault-address",
  vault.address,
  "--vault-path",
  vault.path,
  "--vault-role",
  vault.role,
  "--vault-service-account-token",
  `@${path.join(dir, "sa-token")}`,
];

/** Run `alcove ARGS`, returning how it exited ("" for no exit) and all it
 * printed. */
async function run(
  args: readonly string[],
): Promise<{ exit: string; output: string }> {
  const printed: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...lines) => {
    printed.push(lines.map(String).join(" "));
  });
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  let exit = "";
  try {
    await buildCli([...args]).parseAsync();
  } catch (err) {
    exit = err instanceof Error ? err.message : String(err);
  } finally {
    stdio.restore();
    exitSpy.mockRestore();
  }
  return {
    exit,
    output: [...stdio.stdoutWrites, ...stdio.stderrWrites, ...printed].join(""),
  };
}

const files = (): string[] => [
  "--config-file",
  configFile,
  "--key-file",
  keyFile,
];

const invite = (extra: readonly string[]) =>
  run([
    "invite",
    "--identity",
    "Agency A",
    "--no-record",
    ...files(),
    ...extra,
  ]);

const accept = async (extra: readonly string[]) =>
  run([
    "accept",
    await encodeInvitation(sampleToken(FUTURE())),
    input,
    "--identity",
    "Agency B",
    "--consent-to-terms",
    "--no-record",
    ...files(),
    ...extra,
  ]);

/** Eight characters of the stored secret are a part of it. */
function expectNothingRead(output: string): void {
  expect(output).not.toContain(HELD_SECRET.slice(0, 8));
  expect(output).not.toContain(String(NEWER_VERSION));
}

const FILEDROP = { channel: "filedrop", path: "/mnt/share/drop" };
const WEBRTC = {
  channel: "webrtc",
  server: { host: "peers.example.org" },
  role: "inviter",
  turn: [{ url: "turns:relay.example.org:443?transport=tcp" }],
  relay_registrar: {
    url: "https://registrar.example.org",
    exchange_id: "exchange-1",
  },
};

describe.each<{
  command: string;
  connection: Record<string, unknown>;
  args: () => string[] | Promise<string[]>;
}>([
  { command: "exchange", connection: FILEDROP, args: () => [input] },
  {
    command: "exchange --invitation",
    connection: FILEDROP,
    args: async () => [await encodeInvitation(sampleToken(FUTURE())), input],
  },
  { command: "terms update", connection: FILEDROP, args: () => [] },
  { command: "terms apply", connection: FILEDROP, args: () => ["AN-UPDATE"] },
  { command: "relay check", connection: WEBRTC, args: () => [] },
  { command: "check --relay", connection: WEBRTC, args: () => [] },
  { command: "relay enroll", connection: WEBRTC, args: () => [] },
])("alcove $command over a stored key", ({ command, connection, args }) => {
  test.each(PROBLEMS)("that is %s names a run's steps", async (problem) => {
    writeConfig(connection);
    vault.seed(STORED[problem]);
    const { exit, output } = await run([
      ...command.split(" "),
      ...(await args()),
      ...files(),
    ]);
    expect(exit).toBe("exit:64");
    const steps = {
      "not JSON": `${STORE_STEP}. ${LOST_STEP}`,
      malformed: `${REPAIR_STEP}. ${LOST_STEP}`,
      newer: "Run the newer version of Alcove that wrote the key.",
    };
    expect(output).toContain(`${FACTS[problem]}. ${steps[problem]}`);
    expectNothingRead(output);
    expect(vault.stored()).toBe(STORED[problem]);
  });
});

describe("alcove config move-key over a stored key", () => {
  const moveKey = () => run(["config", "move-key", ...files()]);
  let moved: string;

  beforeEach(() => {
    writeConfig(FILEDROP);
    saveKeyFile(keyFile, { sharedSecret: generateSharedSecret() });
    moved = fs.readFileSync(keyFile, "utf8");
  });

  test.each(["not JSON", "malformed"] as const)(
    "that is %s says to store the key file over it, which the next run finishes",
    async (problem) => {
      vault.seed(STORED[problem]);
      const { exit, output } = await moveKey();
      expect(exit).toBe("exit:64");
      expect(output).toContain(
        `${FACTS[problem]}, and the key file at ${keyFile} was left in ` +
          `place. ${STORE_STEP}, then run this command again.`,
      );
      expect(output).not.toContain("Repair");
      expectNothingRead(output);
      expect(vault.stored()).toBe(STORED[problem]);
      expect(fs.readFileSync(keyFile, "utf8")).toBe(moved);

      vault.seed(moved);
      expect((await moveKey()).exit).toBe("");
      expect(vault.stored()).toBe(moved);
      expect(fs.existsSync(keyFile)).toBe(false);
    },
  );

  test("that a newer Alcove wrote asks for the move with that version", async () => {
    vault.seed(STORED.newer);
    const { exit, output } = await moveKey();
    expect(exit).toBe("exit:64");
    expect(output).toContain(
      `${FACTS.newer}, and the key file at ${keyFile} was left in place. Run ` +
        "this command again with the newer version of Alcove that wrote the " +
        "key in the secret.",
    );
    expectNothingRead(output);
    expect(vault.stored()).toBe(STORED.newer);
    expect(fs.readFileSync(keyFile, "utf8")).toBe(moved);
  });
});

describe.each([
  { command: "invite", setUp: () => invite([input, ...vaultFlags()]) },
  { command: "accept", setUp: () => accept(vaultFlags()) },
])("alcove $command with the Vault flags over a stored key", ({ setUp }) => {
  test.each(PROBLEMS)(
    "that is %s asks for another secret or, unused elsewhere, its delete",
    async (problem) => {
      vault.seed(STORED[problem]);
      const { exit, output } = await setUp();
      expect(exit).toBe("exit:64");
      expect(output).toContain(
        `${FACTS[problem]}, so nothing was written. Change --vault-path to ` +
          "a secret that holds no key and that your Vault policy covers, " +
          "or, if no other exchange uses the key this secret holds, have " +
          "this secret's current version deleted in Vault. Then run the " +
          "command again.",
      );
      expectNothingRead(output);
      expect(vault.stored()).toBe(STORED[problem]);
      expect(fs.existsSync(configFile)).toBe(false);

      vault.deleteCurrent();
      expect((await setUp()).exit).toBe("");
      expect(vault.stored()).toBeDefined();
    },
  );

  test("over a secret with no key_file field, the delete is offered only where nothing else uses the secret", async () => {
    vi.stubGlobal("fetch", (async (url: string | URL, init?: RequestInit) =>
      new URL(String(url)).pathname.includes("/data/")
        ? new Response(
            JSON.stringify({
              data: { data: { other: "x" }, metadata: { version: 1 } },
            }),
            { status: 200 },
          )
        : vault.fetch(url, init)) as typeof fetch);
    const { exit, output } = await setUp();
    expect(exit).toBe("exit:64");
    expect(output).toContain(
      `${LOCATION} holds no key_file field, so nothing was written. `,
    );
    expect(output).toContain(
      "or, if nothing else uses this secret, have this secret's current " +
        "version deleted in Vault. Then run the command again.",
    );
    expect(fs.existsSync(configFile)).toBe(false);
  });
});

test.each(PROBLEMS)(
  "alcove invite from a configuration whose stored key is %s names the steps to start over",
  async (problem) => {
    expect((await invite([input, ...vaultFlags()])).exit).toBe("");
    vault.seed(STORED[problem]);
    const { exit, output } = await invite([]);
    expect(exit).toBe("exit:64");
    expect(output).toContain(
      `${FACTS[problem]}, so nothing was written. To start this exchange over ` +
        `with a new invitation, set key_store.path in ${configFile} to a ` +
        "secret that holds no key and that your Vault policy covers, or have " +
        "this secret's current version deleted in Vault, then run the " +
        "command again.",
    );
    expectNothingRead(output);
    expect(vault.stored()).toBe(STORED[problem]);

    vault.deleteCurrent();
    expect((await invite([])).exit).toBe("");
    expect(vault.stored()).toBeDefined();
  },
);

test.each(PROBLEMS)(
  "alcove accept into a configuration whose stored key is %s names the step to take the invitation",
  async (problem) => {
    expect((await accept(vaultFlags())).exit).toBe("");
    vault.seed(STORED[problem]);
    const { exit, output } = await accept([]);
    expect(exit).toBe("exit:64");
    const ifNot =
      ", or, if you cannot, have the secret's current version deleted in Vault";
    const steps = {
      "not JSON": `${STORE_STEP}${ifNot}`,
      malformed: `${REPAIR_STEP}${ifNot}`,
      newer: "Run the newer version of Alcove that wrote the key",
    };
    expect(output).toContain(
      `${FACTS[problem]}, so this invitation cannot be taken into the ` +
        `secret. ${steps[problem]}, then accept the invitation again.`,
    );
    expectNothingRead(output);
    expect(vault.stored()).toBe(STORED[problem]);

    if (problem === "newer") return;
    vault.deleteCurrent();
    expect((await accept([])).exit).toBe("");
    expect(vault.stored()).toBeDefined();

    vault.seed(serializeKeyFile({ sharedSecret: generateSharedSecret() }));
    expect((await accept([])).exit).toBe("");
  },
);
