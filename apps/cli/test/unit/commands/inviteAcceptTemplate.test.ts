import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

import { resolveAcceptPositionals } from "../../../src/commands/accept";
import { partnerAcceptInstructions } from "../../../src/commands/invite";
import {
  BOOTSTRAP_CREDENTIAL_FLAGS,
  commandLineLiteralCredentials,
} from "../../../src/literalCredentials";

const TEMPLATES = [
  { name: "offline", online: undefined },
  {
    name: "web app link",
    online: { url: new URL("https://app.example.org/"), channel: "webrtc" },
  },
  {
    name: "WebRTC",
    online: { url: new URL("wss://peers.example.org/psi"), channel: "webrtc" },
  },
  {
    name: "SFTP server",
    online: { url: new URL("sftp://host/drop"), channel: "sftp" },
  },
  {
    name: "shared folder",
    online: { url: new URL("file:///srv/drop"), channel: "filedrop" },
  },
] as const;

/** The template's accept command with each placeholder filled in as a partner
 * would fill it. */
function filledAcceptCommand(instructions: string): string {
  const command = instructions
    .split("\n")
    .find((line) => line.startsWith("  alcove accept "));
  expect(command).toBeDefined();
  const filled = (command ?? "")
    .trim()
    .replace("<YOUR NAME, YOUR ORGANIZATION>", '"Agency B"')
    .replace("<YOUR PATH TO THE SHARED FOLDER>", "/srv/drop")
    .replace("<INVITATION FILE>", "invitation.txt")
    .replace("<INPUT_FILE>", "input.csv");
  expect(filled).not.toMatch(/[<>]/);
  return filled;
}

/** The split-pair template's accept command with each placeholder filled in
 * as a partner would fill it. */
function filledSplitCommand(instructions: string): string {
  const command = instructions
    .split("\n")
    .find((line) => line.startsWith("  alcove accept "));
  expect(command).toBeDefined();
  const filled = (command ?? "")
    .trim()
    .replace("<YOUR NAME, YOUR ORGANIZATION>", '"Agency B"')
    .replace("<YOUR PATH TO THE FOLDER YOU WRITE TO>", "/srv/out")
    .replace("<YOUR PATH TO THE FOLDER YOU READ FROM>", "/srv/in")
    .replace("<INVITATION FILE>", "invitation.txt")
    .replace("<INPUT_FILE>", "input.csv");
  expect(filled).not.toMatch(/[<>]/);
  return filled;
}

/** The words a POSIX shell hands `alcove` for `command`, from a stand-in
 * printing each argument it receives on a line of its own. */
function shellWords(command: string): Array<string> {
  const run = spawnSync(
    "sh",
    [
      "-c",
      `alcove() { for argument in "$@"; do printf '%s\\n' "$argument"; done; }; ${command}`,
    ],
    { encoding: "utf8" },
  );
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.split("\n").filter((line) => line.length > 0);
}

test.each(TEMPLATES)(
  "the $name accept template tells the partner to save the invitation in the file it names",
  ({ online }) => {
    const instructions = partnerAcceptInstructions(online);
    expect(instructions).toContain(' "@<INVITATION FILE>" <INPUT_FILE>\n');
    expect(instructions).toMatch(
      /after saving the (invitation|link) printed above in <INVITATION FILE>\./,
    );
  },
);

test
  .skipIf(process.platform === "win32")
  .each(TEMPLATES.filter(({ name }) => name !== "web app link"))(
  "the $name accept template names the file a saved invitation is in",
  ({ online }) => {
    const saved = "invitation-20270102T090503Z-2.txt";
    const instructions = partnerAcceptInstructions(online, saved);
    expect(instructions).toContain(` "@${saved}" <INPUT_FILE>\n`);
    expect(instructions).toContain("in the folder where they saved the file.");
    expect(instructions).not.toMatch(/printed above|INVITATION FILE/);
    const words = shellWords(filledAcceptCommand(instructions));
    const resolved = resolveAcceptPositionals(words.slice(3));
    expect(resolved.invitation).toBe(`@${saved}`);
  },
);

test.each(TEMPLATES)(
  "the $name accept template says mail may rewrite links only where it prints a link",
  ({ name, online }) => {
    const note =
      "Some email programs rewrite links. If yours does, send a file";
    expect(partnerAcceptInstructions(online).includes(note)).toBe(
      name === "web app link",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "a split shared-folder accept template has the partner give a path for each named folder",
  () => {
    const instructions = partnerAcceptInstructions({
      url: new URL("file:///srv/to-agency-a"),
      channel: "filedrop",
      endpoint: {
        channel: "filedrop",
        inboundPath: "to-agency-a",
        outboundPath: "to-agency-b",
      },
    });
    const command = instructions
      .split("\n")
      .find((line) => line.startsWith("  alcove accept "));
    // The partner reads from the folder this party writes to, and writes to
    // the one this party reads from.
    expect(command).toBe(
      "  alcove accept --identity <YOUR NAME, YOUR ORGANIZATION> " +
        "--outbound-path=<YOUR PATH TO THE FOLDER YOU WRITE TO> " +
        "--retain-files " +
        "file://<YOUR PATH TO THE FOLDER YOU READ FROM> " +
        '"@<INVITATION FILE>" <INPUT_FILE>',
    );
    expect(instructions.split("\n").slice(2)).toEqual([
      "after saving the invitation printed above in <INVITATION FILE>.",
      'They write to the folder named "to-agency-a" and read from the folder ' +
        'named "to-agency-b".',
    ]);
    const filled = filledSplitCommand(instructions);
    const words = shellWords(filled);
    expect(words.slice(0, 5)).toEqual([
      "accept",
      "--identity",
      "Agency B",
      "--outbound-path=/srv/out",
      "--retain-files",
    ]);
    const resolved = resolveAcceptPositionals(words.slice(5));
    expect(resolved.mode).toBe("online");
    if (resolved.mode !== "online") return;
    expect(resolved.url.pathname).toBe("/srv/in");
    expect(resolved.invitation).toBe("@invitation.txt");
  },
);

test.skipIf(process.platform === "win32").each([
  ["a$(touch PWNED)", "b`touch PWNED`"],
  ['x" ; touch PWNED ; echo "', "plain"],
  ["it's", "$HOME and $PATH"],
])(
  "a split shared-folder template keeps the inviter's folder names %j and %j out of the accept command",
  (inboundPath, outboundPath) => {
    const instructions = partnerAcceptInstructions({
      url: new URL("file:///srv/drop"),
      channel: "filedrop",
      endpoint: { channel: "filedrop", inboundPath, outboundPath },
    });
    const lines = instructions.split("\n");
    const command = lines.find((line) => line.startsWith("  alcove accept"));
    expect(command).toBeDefined();
    for (const forbidden of ["$(", "`", inboundPath, outboundPath])
      expect(command).not.toContain(forbidden);
    expect(
      lines.some(
        (line) =>
          line.includes(`"${inboundPath.replaceAll('"', '\\"')}"`) &&
          line.includes(`"${outboundPath.replaceAll('"', '\\"')}"`),
      ),
    ).toBe(true);

    const dir = mkdtempSync(join(tmpdir(), "alcove-accept-template-"));
    try {
      const run = spawnSync(
        "sh",
        ["-c", `alcove() { :; }; ${filledSplitCommand(instructions)}`],
        { cwd: dir, encoding: "utf8" },
      );
      expect(run.status, run.stderr).toBe(0);
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === "win32").each(TEMPLATES)(
  "following the $name accept template draws no command-line credential notice",
  ({ online }) => {
    const words = shellWords(
      filledAcceptCommand(partnerAcceptInstructions(online)),
    );
    expect(words.slice(0, 3)).toEqual(["accept", "--identity", "Agency B"]);
    const resolved = resolveAcceptPositionals(words.slice(3));
    expect(resolved.invitation).toBe("@invitation.txt");
    const url = resolved.mode === "online" ? resolved.url : undefined;
    const argv = { identity: "Agency B" };
    expect(
      commandLineLiteralCredentials(argv, url, BOOTSTRAP_CREDENTIAL_FLAGS, {
        value: resolved.invitation,
      }),
    ).toBeUndefined();
    // The same command with the invitation typed in place of its file does
    // draw the notice, so the check above is not vacuous.
    expect(
      commandLineLiteralCredentials(argv, url, BOOTSTRAP_CREDENTIAL_FLAGS, {
        value: "invitation.txt",
      }),
    ).toBeDefined();
  },
);

test("a split shared-folder template escapes a folder name's control characters and quotes on the folder line", () => {
  const instructions = partnerAcceptInstructions({
    url: new URL("file:///srv/drop"),
    channel: "filedrop",
    endpoint: {
      channel: "filedrop",
      inboundPath: "a\nforged line",
      outboundPath: 'x" and read from the folder named "y',
    },
  });
  expect(instructions).toContain(String.raw`"a\x0aforged line"`);
  expect(instructions).toContain(
    String.raw`"x\" and read from the folder named \"y"`,
  );
  expect(
    instructions.split("\n").some((line) => line.startsWith("forged line")),
  ).toBe(false);
});
