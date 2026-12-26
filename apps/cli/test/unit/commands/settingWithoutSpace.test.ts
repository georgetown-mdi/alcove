import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import YAML from "yaml";
import { SPACE_AFTER_COLON_STEP } from "@alcove/document-schema/unreadKeys";

import { buildCli } from "../../../src/cliParser";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";
import { saveKeyFile } from "../../../src/keyFile";

/**
 * YAML reads `password:VALUE`, typed with no space, as one key, so a refusal
 * that names the key must not repeat what follows its colon. The value holds
 * an underscore and a capital, which the case conversions rewrite.
 */

const VALUE = "typed_sftp_passWord_value";
const TYPED = `password:${VALUE}`;
/** What of the value either case conversion leaves as it is. */
const VALUE_PART = /typed|sftp_pass|sftpPass/;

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

const SFTP = {
  connection: {
    channel: "sftp",
    server: {
      host: "server.example.org",
      username: "a",
      provision: {
        host: "api.example.org",
        auth: { username: "b", password: "@./provision" },
      },
    },
  },
  linkage_terms: LINKAGE_TERMS,
  authentication: { token_max_age_days: 90 },
  signing: { mode: "none" },
};

const KEY_STORE = {
  ...SFTP,
  key_store: {
    backend: "vault",
    address: "https://vault.example.org:8200",
    path: "alcove/agency-b",
    auth: { method: "kubernetes", role: "alcove-agency-b" },
  },
};

const WEBRTC = {
  connection: {
    channel: "webrtc",
    server: { host: "peers.example.org" },
    turn: [
      { provider: "cloudflare", key_id: "key-id", api_token: "@./turn" },
      { url: "turn:relay.example.org" },
    ],
    invitation_relay: { turn: ["turn:relay.example.org"] },
    relay_registrar: { url: "https://relay.example.org", exchange_id: "abc" },
  },
  linkage_terms: LINKAGE_TERMS,
};

const BLOCKS: Array<[string, object, Array<string | number>]> = [
  ["a provisioning block", SFTP, ["connection", "server", "provision"]],
  ["key_store", KEY_STORE, ["key_store"]],
  ["key_store.auth", KEY_STORE, ["key_store", "auth"]],
  ["linkage_terms", SFTP, ["linkage_terms"]],
  ["a webrtc connection", WEBRTC, ["connection"]],
  ["a turn entry naming a provider", WEBRTC, ["connection", "turn", 0]],
  ["the relay an invitation named", WEBRTC, ["connection", "invitation_relay"]],
  ["relay_registrar", WEBRTC, ["connection", "relay_registrar"]],
];
/** Blocks whose unread keys `alcove invite` leaves to the run. */
const LEFT_BY_INVITE: Array<[string, object, Array<string | number>]> = [
  ["the top level", SFTP, []],
  ["connection.server", SFTP, ["connection", "server"]],
  [
    "a provisioning auth block",
    SFTP,
    ["connection", "server", "provision", "auth"],
  ],
  ["an sftp connection", SFTP, ["connection"]],
  ["signing", SFTP, ["signing"]],
  ["a webrtc server", WEBRTC, ["connection", "server"]],
  ["authentication", SFTP, ["authentication"]],
];

const WHOLE_FILE_COMMANDS = ["check", "config show", "exchange"];

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-no-space-"));
  fs.writeFileSync(path.join(dir, "in.csv"), "ssn\n123456789\n");
});

afterEach(() => {
  process.exitCode = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

async function run(command: string): Promise<{
  exit: string;
  stdout: string;
  stderr: string;
}> {
  // An invitation creates the key file, and refuses one already there.
  if (command !== "invite") {
    saveKeyFile(path.join(dir, ".alcove.key"), {
      sharedSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM",
    });
  }
  const input = path.join(dir, "in.csv");
  const args = {
    check: ["check"],
    "check --json": ["check", "--json"],
    "config show": ["config", "show"],
    "config show --json": ["config", "show", "--json"],
    exchange: ["exchange", input],
    invite: ["invite", "--identity=Test Party", input],
  }[command]!;
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  let exit = "";
  try {
    await buildCli([
      ...args,
      `--config-file=${path.join(dir, "alcove.yaml")}`,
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

/** `config` with {@link TYPED} on a line, or between commas, of its own in the
 * block at `at`. */
function written(
  config: object,
  at: ReadonlyArray<string | number>,
  style: "flow" | "block",
): string {
  const document = structuredClone(config);
  const block = at.reduce<Record<string | number, unknown>>(
    (node, key) => node[key] as Record<string | number, unknown>,
    document as Record<string | number, unknown>,
  );
  block["PLACEHOLDER"] = null;
  return style === "flow"
    ? JSON.stringify(document).replace('"PLACEHOLDER":null', TYPED)
    : YAML.stringify(document).replace("PLACEHOLDER: null", TYPED);
}

describe.each([
  ...BLOCKS.map((block) => [...block, ["invite"]] as const),
  ...LEFT_BY_INVITE.map((block) => [...block, []] as const),
])("a password typed with no space in %s", (_block, config, at, invite) => {
  test.each([...WHOLE_FILE_COMMANDS, ...invite])(
    "alcove %s names it up to its colon and says a space is needed",
    async (command) => {
      fs.writeFileSync(
        path.join(dir, "alcove.yaml"),
        written(config, at, "flow"),
      );
      const { exit, stdout, stderr } = await run(command);
      expect(exit).toBe("exit:64");
      expect(stderr).toMatch(/\bkey:? "?password:"?[.;]/);
      expect(stderr).toContain(SPACE_AFTER_COLON_STEP);
      expect(stderr).not.toContain("If the spelling is intended");
      expect(`${stdout}${stderr}`).not.toMatch(VALUE_PART);
    },
  );

  test("alcove invite prints none of it", async () => {
    fs.writeFileSync(
      path.join(dir, "alcove.yaml"),
      written(config, at, "flow"),
    );
    const { stdout, stderr } = await run("invite");
    expect(stderr).toContain("[invite]");
    expect(`${stdout}${stderr}`).not.toMatch(VALUE_PART);
  });

  // A line of a block mapping with no space after its colon is a syntax error.
  test.each([...WHOLE_FILE_COMMANDS, "invite"])(
    "alcove %s names the place of the line in a block mapping, and none of it",
    async (command) => {
      fs.writeFileSync(
        path.join(dir, "alcove.yaml"),
        written(config, at, "block"),
      );
      const { exit, stdout, stderr } = await run(command);
      expect(exit).toBe("exit:64");
      expect(stderr).toMatch(/could not be parsed as YAML: .* at line \d+/);
      expect(`${stdout}${stderr}`).not.toMatch(VALUE_PART);
    },
  );
});

/** A block two spellings of one key stand in, under {@link TYPED} as its key. */
const COLLIDING: Array<[string, (document: object) => string]> = [
  [
    "block form",
    (document) => `${YAML.stringify(document)}${TYPED}:\n  a_b: 1\n  aB: 2\n`,
  ],
  [
    "flow form",
    (document) =>
      JSON.stringify(document).replace(/\}$/, `, ${TYPED}: {a_b: 1, aB: 2}}`),
  ],
  [
    "an explicit key",
    (document) => `${YAML.stringify(document)}? ${TYPED}\n: {a_b: 1, aB: 2}\n`,
  ],
];

describe.each(COLLIDING)(
  "two spellings of one key under a key holding a value, %s",
  (_form, text) => {
    test.each(WHOLE_FILE_COMMANDS)(
      "alcove %s names the block up to its colon",
      async (command) => {
        fs.writeFileSync(path.join(dir, "alcove.yaml"), text(SFTP));
        const { exit, stdout, stderr } = await run(command);
        expect(exit).toBe("exit:64");
        expect(stderr).toContain('"a_b" and "aB"');
        expect(stderr).toContain("password:");
        expect(`${stdout}${stderr}`).not.toMatch(VALUE_PART);
      },
    );

    test("alcove invite prints none of the value", async () => {
      fs.writeFileSync(path.join(dir, "alcove.yaml"), text(SFTP));
      const { stdout, stderr } = await run("invite");
      expect(stderr).not.toBe("");
      expect(`${stdout}${stderr}`).not.toMatch(VALUE_PART);
    });
  },
);

test.each(["check", "check --json", "exchange"])(
  "alcove %s names a provider option's file by the key up to its colon",
  async (command) => {
    const connection = {
      channel: "sftp",
      server: { host: "server.example.org", username: "a" },
      provider_options: { [TYPED]: "@./absent-option" },
    };
    fs.writeFileSync(
      path.join(dir, "alcove.yaml"),
      YAML.stringify({ ...SFTP, connection }),
    );
    const { stdout, stderr } = await run(command);
    expect(`${stdout}${stderr}`).toContain(
      "connection.provider_options.password:",
    );
    expect(`${stdout}${stderr}`).not.toMatch(VALUE_PART);
  },
);

test.each(["config show", "config show --json"])(
  "alcove %s lists a key of the about block up to its colon",
  async (command) => {
    fs.writeFileSync(
      path.join(dir, "alcove.yaml"),
      YAML.stringify({ ...SFTP, about: { [TYPED]: "a note" } }),
    );
    const { stdout, stderr } = await run(command);
    expect(stdout).toContain("about.password:");
    expect(`${stdout}${stderr}`).not.toMatch(VALUE_PART);
  },
);
