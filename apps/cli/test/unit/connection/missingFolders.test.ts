import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import type { Arguments } from "yargs";

import { handler as acceptHandler } from "../../../src/commands/accept";
import { handler as exchangeHandler } from "../../../src/commands/exchange";
import { handler as inviteHandler } from "../../../src/commands/invite";
import { handler as zeroSetupHandler } from "../../../src/commands/zeroSetup";
import { saveConfig } from "../../../src/config";
import { folderSourceOf } from "../../../src/connection/folderSources";
import {
  refuseMissingFolders,
  refuseMissingUrlFolders,
} from "../../../src/connection/missingFolders";
import { captureStdio } from "../../loggingTestSupport";
import { captureProcessExit } from "../../exitCapture";
import { sharedFolderAsOpened } from "../../platformPaths";

let dir: string;
let present: string;
let absent: string;
/** `absent` as the run opens it, which is how a refusal names it. */
let shownAbsent: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-missing-folder-"));
  present = path.join(dir, "present");
  absent = path.join(dir, "absent");
  shownAbsent = sharedFolderAsOpened(absent);
  fs.mkdirSync(present);
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const raised = async (run: Promise<unknown>): Promise<unknown> =>
  run.then(
    () => undefined,
    (error: unknown) => error,
  );

describe("refuseMissingFolders", () => {
  test("refuses each folder that is not there, naming what named it", async () => {
    for (const connection of [
      { channel: "filedrop", path: absent },
      { channel: "filedrop", inboundPath: absent, outboundPath: present },
      { channel: "filedrop", inboundPath: present, outboundPath: absent },
    ] as const) {
      const error = await raised(
        refuseMissingFolders(
          connection,
          new Map([[shownAbsent, "the source"]]),
        ),
      );
      expect(failureCauseOf(error)).toMatchObject({
        kind: "folder-missing",
        path: shownAbsent,
        code: "ENOENT",
      });
      expect(folderSourceOf(error)).toBe("the source");
    }
  });

  test("passes folders that are there, and every other channel", async () => {
    await refuseMissingFolders(
      { channel: "filedrop", path: present },
      new Map(),
    );
    await refuseMissingFolders(
      { channel: "sftp", server: { host: "sftp.example.org", path: absent } },
      new Map(),
    );
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "leaves a folder this account cannot open to the run, which retries it",
    async () => {
      fs.chmodSync(present, 0o000);
      try {
        await refuseMissingFolders(
          { channel: "filedrop", path: present },
          new Map(),
        );
      } finally {
        fs.chmodSync(present, 0o700);
      }
    },
  );

  test("names the URL and --outbound-path, and nothing for the invitation's own pair", async () => {
    expect(
      folderSourceOf(
        await raised(
          refuseMissingUrlFolders(
            { channel: "filedrop", path: absent },
            undefined,
          ),
        ),
      ),
    ).toBe("the file:// URL");
    const pair = {
      channel: "filedrop",
      inboundPath: present,
      outboundPath: absent,
    } as const;
    expect(
      folderSourceOf(await raised(refuseMissingUrlFolders(pair, absent))),
    ).toBe("--outbound-path");
    expect(
      folderSourceOf(await raised(refuseMissingUrlFolders(pair, undefined))),
    ).toBeUndefined();
  });
});

describe("a command given a folder that is not there", () => {
  /** What the command writes before it exits 66. */
  async function refusedOutput(run: () => Promise<void>): Promise<string> {
    const exit = captureProcessExit();
    const stdio = captureStdio();
    const printed = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await expect(run()).rejects.toThrow("exit:66");
      return [
        ...stdio.stderrWrites,
        ...printed.mock.calls.map((call) => String(call[0])),
      ].join("");
    } finally {
      stdio.restore();
      printed.mockRestore();
      exit.mockRestore();
    }
  }

  const input = (): string => {
    const file = path.join(dir, "in.csv");
    fs.writeFileSync(
      file,
      "first_name,last_name,date_of_birth,ssn\nAnn,Lee,1990-01-02,212345678\n",
    );
    return file;
  };
  const files = (): Record<string, unknown> => ({
    _: [],
    $0: "alcove",
    "config-file": path.join(dir, "alcove.yaml"),
    "key-file": path.join(dir, ".alcove.key"),
    record: false,
  });
  const url = (): string => `file://${absent}`;

  test("exchange says so before it shows its terms", async () => {
    const argv = files();
    saveConfig(argv["config-file"] as string, {
      connection: { channel: "filedrop", path: absent },
      linkageTerms: getDefaultLinkageTerms(
        "Agency A",
        inferMetadata(["first_name", "last_name", "date_of_birth", "ssn"], []),
      ),
    });
    fs.writeFileSync(
      argv["key-file"] as string,
      JSON.stringify({ sharedSecret: "A".repeat(43) }),
      { mode: 0o600 },
    );
    const output = await refusedOutput(() =>
      exchangeHandler({ ...argv, input: input() } as unknown as Arguments),
    );
    expect(output).toContain(
      `The folder ${shownAbsent} does not exist (ENOENT).`,
    );
    expect(output).toContain("correct connection.path");
    expect(output).not.toContain("linkage keys");
  });

  test("a quick exchange says so before it shows its terms", async () => {
    const output = await refusedOutput(() =>
      zeroSetupHandler({
        ...files(),
        _: [url(), input()],
      } as unknown as Arguments),
    );
    expect(output).toContain(
      `The folder ${shownAbsent} does not exist (ENOENT).`,
    );
    expect(output).toContain("correct the file:// URL");
    expect(output).not.toContain("linkage keys");
  });

  test("an online invite says so before its terms, and prints no invitation", async () => {
    const output = await refusedOutput(() =>
      inviteHandler({
        ...files(),
        identity: "Agency A",
        args: [url(), input()],
      } as unknown as Arguments),
    );
    expect(output).toContain(
      `The folder ${shownAbsent} does not exist (ENOENT).`,
    );
    expect(output).not.toContain("linkage keys");
    expect(output).not.toContain("eyJ");
  });

  test("an online accept says so before its terms", async () => {
    const invitation = await encodeInvitation({
      version: "1",
      linkageTerms: getDefaultLinkageTerms(
        "Agency A",
        inferMetadata(["first_name", "last_name", "date_of_birth", "ssn"], []),
      ),
      sharedSecret: "A".repeat(43),
      expires: new Date(Date.now() + 3_600_000).toISOString(),
    });
    const output = await refusedOutput(() =>
      acceptHandler({
        ...files(),
        "config-file": path.join(dir, "b.yaml"),
        "key-file": path.join(dir, "b.key"),
        identity: "Agency B",
        "consent-to-terms": true,
        args: [url(), invitation, input()],
      } as unknown as Arguments),
    );
    expect(output).toContain(
      `The folder ${shownAbsent} does not exist (ENOENT).`,
    );
    expect(output).not.toContain("linkage keys");
  });
});
