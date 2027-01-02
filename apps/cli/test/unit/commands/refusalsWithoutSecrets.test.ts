import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { encodeInvitation } from "@alcove/exchange-file/invitation";

import { buildCli } from "../../../src/cliParser";
import { saveKeyFile } from "../../../src/keyFile";
import { captureFd3 } from "../../eventStreamTestSupport";
import { captureProcessExit } from "../../exitCapture";
import { FUTURE, sampleToken } from "../../invitationDisplayTestSupport";
import { captureStdio } from "../../loggingTestSupport";

// A made-up secret in each argument and setting a refusal could repeat: no
// part of it is on stderr, on stdout, in `--json`, or on the event stream.

const SECRET = "S3cretPw";
const UNREADABLE_ADDRESS = `sftp://user:${SECRET}@host:99999999/x`;
const UNREADABLE_WITH_HASH = `sftp://user:S3#${SECRET}@host/x`;
const PASSWORD_WITH_AT_AND_HASH = `sftp://user:P@ss#${SECRET}@host/x`;
const EXAMPLE_ADDRESS = "e.g. sftp://user@host/path --server-password";
const NOT_AN_ADDRESS = "The first argument is not an address Alcove can read.";

let dir: string;
let previousDirectory: string;

beforeEach(() => {
  dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "alcove-without-secrets-")),
  );
  previousDirectory = process.cwd();
  process.chdir(dir);
  fs.writeFileSync(
    "in.csv",
    "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n",
  );
  fs.mkdirSync("share");
  fs.writeFileSync("alcove.yaml", configuration(`@${SECRET}`));
});

afterEach(() => {
  process.chdir(previousDirectory);
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

function configuration(password: string): string {
  return YAML.stringify({
    connection: {
      channel: "sftp",
      server: { host: "sftp.example.org", username: "alice", password },
    },
    linkage_terms: {
      version: "1.0.0",
      identity: "Test Party",
      date: "2025-01-01",
      algorithm: "psi",
      linkage_strategy: "cascade",
      output: { expects_output: true, share_with_partner: false },
      deduplicate: false,
      linkage_fields: [{ name: "ssn", type: "ssn" }],
      linkage_keys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
    },
  });
}

/** Run `alcove ARGS`, returning its exit and all it wrote, the event stream
 * apart. */
async function run(
  args: readonly string[],
): Promise<{ exit: string; output: string; events: string }> {
  const printed: string[] = [];
  const keep = (...line: unknown[]) => {
    printed.push(line.map(String).join(" "));
  };
  vi.spyOn(console, "log").mockImplementation(keep);
  vi.spyOn(console, "error").mockImplementation(keep);
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  let exit = "";
  let events = "";
  try {
    const { lines } = await captureFd3(async () => {
      try {
        await buildCli([...args]).parseAsync();
      } catch (err) {
        exit = err instanceof Error ? err.message : String(err);
      }
    });
    events = JSON.stringify(lines);
  } finally {
    stdio.restore();
    exitSpy.mockRestore();
  }
  return {
    exit,
    output: [...stdio.stderrWrites, ...stdio.stdoutWrites, ...printed].join(
      "\n",
    ),
    events,
  };
}

const QUICK = ["--identity", "Test Party", "--event-stream"];

test.each<[string, string[], number, string]>([
  [
    "a quick exchange's address with a port out of range",
    [UNREADABLE_ADDRESS, "in.csv", ...QUICK],
    64,
    NOT_AN_ADDRESS,
  ],
  [
    "a quick exchange's address with one slash",
    [`sftp:/user:${SECRET}@host/x`, "in.csv", ...QUICK],
    64,
    "sftp URL must include a host",
  ],
  [
    "a quick exchange's password holding a #",
    [`sftp://user:12#${SECRET}@host/x`, "in.csv", ...QUICK],
    64,
    "write a ? or # in the directory or the password as %3F or %23",
  ],
  [
    "a quick exchange's password holding a %",
    [`sftp://user:50%${SECRET}@host/x`, "in.csv", ...QUICK],
    64,
    "malformed percent-encoding in the URL; write a % sign as %25",
  ],
  [
    "a folder address naming a host",
    [`file://${SECRET}/x`, "in.csv", ...QUICK],
    64,
    "file:// URLs must use three slashes",
  ],
  [
    "a quick exchange's input that is an address",
    ["SHARE", UNREADABLE_ADDRESS, ...QUICK],
    66,
    "The input given is not the name of a file Alcove can read.",
  ],
  [
    "a quick exchange's password that starts with @",
    [
      "sftp://user@host/x",
      "in.csv",
      "--server-password",
      `@${SECRET}`,
      ...QUICK,
    ],
    64,
    "there is no file at the path given for the SFTP password.",
  ],
  [
    "invite's address",
    ["invite", UNREADABLE_ADDRESS, "in.csv", "--identity", "Test Party"],
    64,
    NOT_AN_ADDRESS,
  ],
  [
    "invite's address whose password holds a #",
    ["invite", UNREADABLE_WITH_HASH, "in.csv", "--identity", "Test Party"],
    64,
    NOT_AN_ADDRESS,
  ],
  [
    "invite's input that is an address",
    ["invite", UNREADABLE_ADDRESS, "--identity", "Test Party"],
    66,
    "The input given is not the name of a file Alcove can read.",
  ],
  [
    "accept's address",
    ["accept", UNREADABLE_ADDRESS, "INVITATION", "in.csv", "--event-stream"],
    64,
    NOT_AN_ADDRESS,
  ],
  [
    "accept's address whose password holds a #",
    ["accept", UNREADABLE_WITH_HASH, "INVITATION", "in.csv", "--event-stream"],
    64,
    NOT_AN_ADDRESS,
  ],
  [
    "init's address",
    ["init", UNREADABLE_ADDRESS, "--config-file", "new.yaml"],
    64,
    "could not read the URL.",
  ],
  [
    "doctor host-key's address, with --json",
    ["doctor", "host-key", UNREADABLE_ADDRESS, "--json"],
    64,
    "could not read the URL; expected sftp://host[:port]",
  ],
  [
    "a configured password that starts with @",
    ["exchange", "in.csv", "--event-stream"],
    64,
    "there is no file at the path given for connection.server.password.",
  ],
  [
    "a number setting",
    ["config", "set", `connection.options.poll_interval_ms=${SECRET}`],
    64,
    "connection.options.poll_interval_ms takes a number, such as 5000.",
  ],
  [
    "a true-or-false setting",
    ["config", "set", `connection.options.retain_files=${SECRET}`],
    64,
    "connection.options.retain_files takes true or false.",
  ],
  [
    "a setting with a fixed set of values",
    ["config", "set", `signing.mode=${SECRET}`],
    64,
    'expected one of "none"|"certificate"',
  ],
  [
    "a setting argument with no =",
    ["config", "set", SECRET],
    64,
    'NAME=VALUE argument 1 has no "=" after a name.',
  ],
  [
    "a setting name no setting has",
    ["config", "set", `${SECRET}=3`],
    64,
    "NAME=VALUE argument 1 names no setting.",
  ],
  [
    "init's input that is an address after a space",
    ["init", ` ${UNREADABLE_ADDRESS}`, "--config-file", "new.yaml"],
    64,
    "The input given is not the name of a file Alcove can read.",
  ],
  [
    "init's input that is an address in angle brackets",
    ["init", `<sftp://user:${SECRET}@host/x>`, "--config-file", "new.yaml"],
    64,
    "The input given is not the name of a file Alcove can read.",
  ],
  [
    "init's input that is an address in quotes",
    ["init", `"sftp://user:${SECRET}@host/x"`, "--config-file", "new.yaml"],
    64,
    "The input given is not the name of a file Alcove can read.",
  ],
  [
    "init's input that is a second address",
    [
      "init",
      "sftp://user@host/x",
      UNREADABLE_ADDRESS,
      "--config-file",
      "new.yaml",
    ],
    64,
    "The input given is not the name of a file Alcove can read.",
  ],
  [
    "init's input that is an address without its colon",
    ["init", `sftp//user:${SECRET}@host/x`, "--config-file", "new.yaml"],
    64,
    "The input given is not the name of a file Alcove can read.",
  ],
  [
    "init's input that is an address without its scheme",
    ["init", `user:${SECRET}@host/x`, "--config-file", "new.yaml"],
    64,
    "The input given is not the name of a file Alcove can read.",
  ],
  [
    "a quick exchange's input that is an address without its colon",
    ["SHARE", `sftp//user:${SECRET}@host/x`, ...QUICK],
    66,
    "The input given is not the name of a file Alcove can read.",
  ],
  [
    "a quick exchange's input that is an address without its scheme",
    ["SHARE", `user:${SECRET}@host/x`, ...QUICK],
    66,
    "The input given is not the name of a file Alcove can read.",
  ],
  [
    "a quick exchange's password holding an @ and a #",
    [PASSWORD_WITH_AT_AND_HASH, "in.csv", ...QUICK],
    64,
    EXAMPLE_ADDRESS,
  ],
  [
    "invite's password holding an @ and a #",
    ["invite", PASSWORD_WITH_AT_AND_HASH, "in.csv", "--identity", "Test Party"],
    64,
    EXAMPLE_ADDRESS,
  ],
  [
    "accept's password holding an @ and a #",
    ["accept", PASSWORD_WITH_AT_AND_HASH, "@invitation.txt", "in.csv"],
    64,
    EXAMPLE_ADDRESS,
  ],
  [
    "doctor host-key's password holding an @ and a #",
    ["doctor", "host-key", PASSWORD_WITH_AT_AND_HASH],
    64,
    "write a ? or # in the directory or the password as %3F or %23",
  ],
  [
    "record verify's record that is an address",
    ["record", "verify", `sftp://user:${SECRET}@host/x`],
    64,
    "The record file given is not the name of a file Alcove can read.",
  ],
  [
    "an output folder that is an address",
    ["SHARE", "in.csv", `in.csv/user:${SECRET}@host/x`, ...QUICK],
    64,
    "the output folder cannot be checked (not a directory, ENOTDIR).",
  ],
])(
  "%s is refused with no part of it repeated",
  async (_, args, code, message) => {
    const given = args.map((arg) =>
      arg === "SHARE" ? `file://${path.join(dir, "share")}` : arg,
    );
    const { exit, output, events } = await run(given);
    expect(exit).toBe(`exit:${code}`);
    expect(output).toContain(message);
    expect(output).not.toContain(SECRET);
    expect(events).not.toContain(SECRET);
  },
);

test("the event stream's error ends an exchange whose password starts with @, without it", async () => {
  const { events } = await run(["exchange", "in.csv", "--event-stream"]);
  const [error] = (JSON.parse(events) as Array<Record<string, unknown>>).slice(
    -1,
  );
  expect(error).toMatchObject({ type: "error", exitCode: 64 });
  expect(error?.message).toBe(
    "A value that starts with @ names a file, and there is no file at the " +
      "path given for connection.server.password. Check that path, then run " +
      `again. A relative path starts at ${dir}.`,
  );
});

describe("an invitation given after an @", () => {
  const consent = ["--identity", "Test Party", "--consent-to-terms"];

  test.each<[string, (reference: string) => string[]]>([
    ["accept", (reference) => ["accept", reference, ...consent]],
    ["accept --review-only", (r) => ["accept", "--review-only", r]],
    [
      "exchange --invitation",
      (r) => ["exchange", "in.csv", "--invitation", r, "--event-stream"],
    ],
    ["terms apply", (r) => ["terms", "apply", r, "--consent-to-terms"]],
  ])(
    "is not repeated by %s, whole or short enough to be a file's name",
    async (command, argsOf) => {
      fs.writeFileSync("password.txt", "password\n");
      fs.writeFileSync("alcove.yaml", configuration("@password.txt"));
      if (command === "terms apply")
        saveKeyFile(".alcove.key", { sharedSecret: generateSharedSecret() });
      const whole = await encodeInvitation(sampleToken(FUTURE()));
      for (const invitation of [whole, whole.slice(0, 120)]) {
        const { exit, output, events } = await run(argsOf(`@${invitation}`));
        expect(exit).toBe("exit:64");
        expect(output).toContain(
          "Check the path, or leave out the @ if you gave the text itself",
        );
        for (const shown of [output, events]) {
          expect(shown).not.toContain(invitation.slice(0, 24));
          expect(shown).not.toContain(invitation.slice(-24));
        }
      }
    },
  );

  test("a file that is not there, is a folder, or is empty is named", async () => {
    fs.writeFileSync("empty.txt", "\n");
    const refusal = async (reference: string) =>
      (await run(["accept", reference, ...consent])).output;
    expect(await refusal("@invitation.txt")).toContain(
      "There is no file named invitation.txt in this folder. Check the " +
        "name, then run again.",
    );
    expect(await refusal("@share/invitation.txt")).toContain(
      "There is no file at share/invitation.txt. Check the path, then run " +
        "again.",
    );
    expect(await refusal("@share")).toContain(
      "The file share could not be read (illegal operation on a directory, " +
        "EISDIR). Name a file you can read, then run again.",
    );
    expect(await refusal("@empty.txt")).toContain(
      "The file empty.txt is empty. Save the text your partner sent in it, " +
        "then run again.",
    );
  });
});
