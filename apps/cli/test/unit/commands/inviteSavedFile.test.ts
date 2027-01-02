import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import { decodeInvitation } from "@alcove/exchange-file/invitation";

// Only runOnlineBootstrap is mocked, so an online invite opens no connection.
vi.mock("../../../src/onlineBootstrap", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/onlineBootstrap")
  >("../../../src/onlineBootstrap");
  return { ...actual, runOnlineBootstrap: vi.fn() };
});

import { handler as inviteHandler } from "../../../src/commands/invite";
import { readInvitation } from "../../../src/invitationDecode";
import { runOnlineBootstrap } from "../../../src/onlineBootstrap";
import { captureProcessExit } from "../../exitCapture";
import {
  captureStdio,
  snapshotDiagnosticSinkAndLevel,
} from "../../loggingTestSupport";
import { setStdoutTerminal } from "../../stdoutTerminal";
import { currentWindowsUser, isOwnerOnly } from "../../windowsAcl";

snapshotDiagnosticSinkAndLevel();

const MADE_AT = new Date("2027-01-02T09:05:03.250Z");
const SAVED_NAME = "invitation-20270102T090503Z.txt";

let dir: string;
let configFile: string;
let keyFile: string;
let input: string;
let restoreStdout: () => void;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-saved-"));
  configFile = path.join(dir, "alcove.yaml");
  keyFile = path.join(dir, ".alcove.key");
  input = path.join(dir, "input.csv");
  fs.writeFileSync(
    input,
    "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n",
  );
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(MADE_AT);
  restoreStdout = setStdoutTerminal(true);
});

afterEach(() => {
  restoreStdout();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.mocked(runOnlineBootstrap).mockReset();
  fs.chmodSync(dir, 0o700);
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Run `alcove invite` with `args`, returning each line it printed on stdout
 * and what it wrote to stderr. The run must not exit with a failure. */
async function runInvite(
  args: string[],
  extra: Record<string, unknown> = {},
): Promise<{ printed: string[]; stderr: string }> {
  const printed: string[] = [];
  const logSpy = vi.spyOn(console, "log").mockImplementation((...line) => {
    printed.push(line.map(String).join(" "));
  });
  const exit = captureProcessExit();
  const stdio = captureStdio();
  try {
    await inviteHandler({
      _: [],
      $0: "alcove",
      identity: "Agency A",
      args,
      "config-file": configFile,
      "key-file": keyFile,
      "log-level": "info",
      record: false,
      ...extra,
    } as unknown as Arguments);
    expect(exit).not.toHaveBeenCalled();
  } finally {
    stdio.restore();
    exit.mockRestore();
    logSpy.mockRestore();
  }
  expect(stdio.stdoutWrites).toEqual([]);
  return { printed, stderr: stdio.stderrWrites.join("") };
}

/** The names of the invitation files in `folder`. */
function invitationFiles(folder = dir): string[] {
  return fs
    .readdirSync(folder)
    .filter((name) => name.startsWith("invitation-"))
    .sort();
}

/** The log lines of `stderr` without the time each starts with. */
function withoutTimes(stderr: string): string {
  return stderr.replace(/^\[\d{4}-[^\]]*\] /gm, "");
}

const PRINTED_INSTRUCTIONS =
  "[INFO] [invite] Send this invitation to your partner over a channel you " +
  "trust, such as encrypted email:\n" +
  "[INFO] [invite] Your partner accepts with:\n" +
  "  alcove accept --identity <YOUR NAME, YOUR ORGANIZATION> " +
  '"@<INVITATION FILE>" <INPUT_FILE>\n' +
  "after saving the invitation printed above in <INVITATION FILE>.\n";

describe("alcove invite at a terminal", () => {
  test("saves the invitation to a file and prints the file's name, not the invitation", async () => {
    const { printed, stderr } = await runInvite([input]);

    expect(invitationFiles()).toEqual([SAVED_NAME]);
    const saved = path.join(dir, SAVED_NAME);
    expect(printed).toEqual([`Invitation saved to ${saved}`]);
    const invitation = fs.readFileSync(saved, "utf8");
    expect(invitation.endsWith("\n")).toBe(true);
    const token = await decodeInvitation(invitation.trimEnd());
    expect(stderr).not.toContain(invitation.trimEnd());
    expect(stderr).not.toContain(token.sharedSecret);
    expect(withoutTimes(stderr)).toContain(
      "[INFO] [invite] Send this file to your partner over a channel you " +
        "trust, then delete it. It holds a one-time secret: anyone who has " +
        "it can take your partner's place.\n" +
        "[INFO] [invite] Your partner accepts with:\n" +
        "  alcove accept --identity <YOUR NAME, YOUR ORGANIZATION> " +
        `"@${SAVED_NAME}" <INPUT_FILE>\n` +
        "in the folder where they saved the file.\n",
    );
    expect(stderr).not.toContain("printed above");
  });

  test.skipIf(process.platform === "win32")(
    "gives the file the key file's mode, which only its owner can read",
    async () => {
      const umask = process.umask(0);
      try {
        await runInvite([input]);
      } finally {
        process.umask(umask);
      }
      const saved = fs.statSync(path.join(dir, SAVED_NAME));
      expect(saved.mode & 0o777).toBe(0o600);
      expect(fs.statSync(keyFile).mode & 0o777).toBe(0o600);
    },
  );

  test.skipIf(process.platform !== "win32")(
    "gives the file an access list naming only its owner",
    async () => {
      await runInvite([input]);
      expect(
        isOwnerOnly(path.join(dir, SAVED_NAME), currentWindowsUser()),
      ).toBe(true);
    },
  );

  test("saves a file the accepting side reads by the name the command gives", async () => {
    await runInvite([input]);
    const { token } = await readInvitation(`@${path.join(dir, SAVED_NAME)}`);
    expect(fs.readFileSync(keyFile, "utf8")).toContain(
      JSON.stringify(token.sharedSecret),
    );
  });

  test.each(["error", "silent"])(
    "names the file at --log-level %s",
    async (level) => {
      const { printed, stderr } = await runInvite([input], {
        "log-level": level,
      });
      expect(printed).toEqual([
        `Invitation saved to ${path.join(dir, SAVED_NAME)}`,
      ]);
      expect(stderr).toBe("");
    },
  );

  test("leaves a file of that name alone and saves under another name", async () => {
    fs.writeFileSync(path.join(dir, SAVED_NAME), "kept\n");
    const { printed } = await runInvite([input]);

    const second = "invitation-20270102T090503Z-2.txt";
    expect(invitationFiles()).toEqual([second, SAVED_NAME].sort());
    expect(fs.readFileSync(path.join(dir, SAVED_NAME), "utf8")).toBe("kept\n");
    expect(printed).toEqual([`Invitation saved to ${path.join(dir, second)}`]);
    await readInvitation(`@${path.join(dir, second)}`);
  });

  test.skipIf(process.platform === "win32")(
    "writes through no link at the name, one naming nothing included",
    async () => {
      const outside = path.join(dir, "outside.txt");
      fs.writeFileSync(outside, "untouched");
      const missing = path.join(dir, "missing.txt");
      fs.symlinkSync(outside, path.join(dir, SAVED_NAME));
      fs.symlinkSync(
        missing,
        path.join(dir, "invitation-20270102T090503Z-2.txt"),
      );
      const { printed } = await runInvite([input]);

      expect(fs.readFileSync(outside, "utf8")).toBe("untouched");
      expect(fs.existsSync(missing)).toBe(false);
      const third = path.join(dir, "invitation-20270102T090503Z-3.txt");
      expect(printed).toEqual([`Invitation saved to ${third}`]);
      expect(fs.lstatSync(third).isFile()).toBe(true);
    },
  );

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "prints the invitation, and says it was not saved, where the folder cannot be written",
    async () => {
      // A first invitation writes the configuration the second is made from,
      // whose key goes to a folder that can still be written.
      await runInvite([input]);
      fs.rmSync(path.join(dir, SAVED_NAME));
      const keys = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-keys-"));
      try {
        fs.chmodSync(dir, 0o500);
        const { printed, stderr } = await runInvite([input], {
          identity: undefined,
          "key-file": path.join(keys, ".alcove.key"),
        });

        expect(invitationFiles()).toEqual([]);
        expect(printed).toHaveLength(1);
        await decodeInvitation(printed[0]!);
        const lines = withoutTimes(stderr);
        expect(lines).toMatch(
          /\[WARN\] \[invite\] The invitation was not saved to a file: EACCES: .*\. Send your partner the invitation printed below instead\.\n/,
        );
        expect(lines).toContain(PRINTED_INSTRUCTIONS);
      } finally {
        fs.rmSync(keys, { recursive: true, force: true });
      }
    },
  );

  test.each([
    {
      channel: "WebRTC",
      url: "wss://peers.example.org/psi",
      instructions:
        "  alcove accept --identity <YOUR NAME, YOUR ORGANIZATION> " +
        `"@${SAVED_NAME}" <INPUT_FILE>\n` +
        "run while this command is still waiting, in the folder where they " +
        "saved the file. A partner who uses the web app instead chooses " +
        '"Open an invitation file" on the app\'s start page, also while ' +
        "this command is still waiting.\n",
    },
    {
      channel: "SFTP",
      url: "sftp://host/drop",
      instructions:
        "  alcove accept --identity <YOUR NAME, YOUR ORGANIZATION> " +
        `sftp://host/drop "@${SAVED_NAME}" <INPUT_FILE>\n` +
        "in the folder where they saved the file.\n",
    },
  ])(
    "over $channel, saves the invitation before the wait starts",
    async ({ url, instructions }) => {
      let savedBeforeTheWait: string[] | undefined;
      vi.mocked(runOnlineBootstrap).mockImplementation(async (params) => {
        await params.issueInvitation?.();
        params.onSignalingRegistered?.();
        savedBeforeTheWait = invitationFiles();
        return { outcome: "completed" };
      });
      const { printed, stderr } = await runInvite([url, input]);

      expect(savedBeforeTheWait).toEqual([SAVED_NAME]);
      expect(printed).toEqual([
        `Invitation saved to ${path.join(dir, SAVED_NAME)}`,
      ]);
      await readInvitation(`@${path.join(dir, SAVED_NAME)}`);
      expect(stderr).toContain(instructions);
    },
  );

  test("prints a web app link, and saves no file", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        new Response(
          JSON.stringify({ signaling_server: "wss://signal.example.org/api/" }),
        ),
      ),
    );
    vi.mocked(runOnlineBootstrap).mockImplementation(async (params) => {
      await params.issueInvitation?.();
      params.onSignalingRegistered?.();
      return { outcome: "completed" };
    });
    const { printed, stderr } = await runInvite([
      "https://app.example.org/",
      input,
    ]);

    expect(printed).toHaveLength(1);
    expect(printed[0]).toMatch(/^https:\/\/app\.example\.org\/accept#/);
    expect(stderr).toContain("Send your partner the link printed above.");
    expect(invitationFiles()).toEqual([]);
  });
});

describe("alcove invite whose output is not a terminal", () => {
  test("prints the invitation alone on stdout, with the same log lines, and saves no file", async () => {
    restoreStdout();
    restoreStdout = setStdoutTerminal(false);
    const { printed, stderr } = await runInvite([input]);

    expect(invitationFiles()).toEqual([]);
    expect(printed).toHaveLength(1);
    await decodeInvitation(printed[0]!);
    const lines = withoutTimes(stderr);
    expect(lines).toContain(PRINTED_INSTRUCTIONS);
    expect(lines).not.toMatch(/saved to|was not saved|Send this file/);
  });
});
