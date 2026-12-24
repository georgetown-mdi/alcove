import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { MAX_ENCODED_TERMS_UPDATE_LENGTH } from "@alcove/core/config/termsUpdate";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { waitFor } from "@alcove/testkit/waitFor";

import {
  CONFIGURATION_TERMS_UPDATE_MESSAGE,
  JobManager,
} from "@jobs/jobManager";
import {
  ConsoleShuttingDownError,
  TermsUpdateBusyError,
} from "@jobs/jobErrors";
import {
  runTermsUpdateChild,
  termsUpdateArgv,
  termsUpdateOf,
} from "@jobs/termsUpdateChild";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  STUB_CLI_PATH,
  STUB_TERMS_UPDATE_FILE,
  VALID_SHARED_SECRET,
  termsUpdateJsonLine,
  validIntent,
  validLinkageTerms,
  validWebrtcInvitationRequest,
} from "../../utils/jobFixtures";

import type { JobFiledropExchangeIntent } from "@alcove/console-job-api/intentSchemas";
import type { JobRecord } from "@jobs/jobManager";

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();
const managers: Array<JobManager> = [];

afterEach(() => {
  for (const manager of managers.splice(0)) manager.shutdown();
  removeScratchDirs();
});

/** A made update: one line of base64url BODY.MAC. */
const UPDATE = "eyJraW5kIjoidGVybXMtdXBkYXRlIn0.bWFjLXRhZw";

/** What `alcove terms update --json` prints for {@link UPDATE} saved to its
 * file. */
const SAVED_LINE = termsUpdateJsonLine(UPDATE, STUB_TERMS_UPDATE_FILE);

const SAVED_FILE = { name: STUB_TERMS_UPDATE_FILE, written: true } as const;

/** What `alcove terms update --log-level=warn` writes on stderr where it fills
 * an unset payload.send. */
const FILLED_SEND_WARNING =
  "[2026-12-10T09:05:03.250Z] [WARN] [update] linkage_terms.payload.send " +
  "in /data/alcove.yaml was not set, so it was written with the columns " +
  "your metadata discloses.";

/** What `alcove terms update --log-level=warn` writes on stderr where it
 * replaces a stated payload.send, and nothing else on a 0 exit. */
const REPLACED_SEND_WARNING =
  "[2026-12-08T20:08:25.997Z] [WARN] [update] linkage_terms.payload.send " +
  "in /data/alcove.yaml named other columns than its metadata sends. The " +
  "terms update states the columns the metadata sends, and payload.send in " +
  "/data/alcove.yaml is rewritten to match.";

function documentText(payloadSend?: Array<string>): string {
  const terms = validLinkageTerms();
  return stringifyYaml(
    snakeizeKeys({
      connection: { channel: "filedrop", path: "/srv/exchange" },
      linkageTerms:
        payloadSend === undefined
          ? terms
          : {
              ...terms,
              payload: { send: payloadSend.map((name) => ({ name })) },
            },
    }),
  );
}

/** A mounted working folder holding a filedrop configuration and its key. */
function mountedRoot(): string {
  const root = scratchDir("terms-update");
  fs.writeFileSync(path.join(root, "alcove.yaml"), documentText());
  fs.writeFileSync(
    path.join(root, ".alcove.key"),
    JSON.stringify({ sharedSecret: VALID_SHARED_SECRET }),
    { mode: 0o600 },
  );
  return root;
}

function managerFor(root: string, stub: NodeJS.ProcessEnv = {}): JobManager {
  const manager = new JobManager({
    dataRoot: root,
    binaryPath: STUB_CLI_PATH,
    jobRendezvousDir: scratchDir("rvz"),
    childEnv: { STUB_UPDATE_STDOUT: SAVED_LINE, ...stub },
  });
  managers.push(manager);
  return manager;
}

function openedIntent(): JobFiledropExchangeIntent {
  const { sharedSecret: _omitted, ...intent } = validIntent();
  return { ...intent, mountedConfigurationOpened: true };
}

async function settledRun(manager: JobManager, id: string): Promise<JobRecord> {
  const record = manager.getJob(id)!;
  await waitFor(() => record.terminal !== null, {
    timeoutMs: 5000,
    message: "the child did not exit",
  });
  return record;
}

describe("the alcove terms update child", () => {
  test("its argv is the fixed template over the server's two paths", () => {
    expect(
      termsUpdateArgv({
        binaryPath: "/opt/alcove/index.js",
        configPath: "/data/alcove.yaml",
        keyPath: "/data/.alcove.key",
      }),
    ).toEqual([
      "/opt/alcove/index.js",
      "terms",
      "update",
      "--log-level=warn",
      "--json",
      "--config-file=/data/alcove.yaml",
      "--key-file=/data/.alcove.key",
    ]);
  });

  test("takes one update line, with or without its line break, and the file it names or that it names none", () => {
    expect(termsUpdateOf(SAVED_LINE)).toEqual({
      update: UPDATE,
      file: SAVED_FILE,
    });
    expect(termsUpdateOf(SAVED_LINE.slice(0, -1))).toEqual({
      update: UPDATE,
      file: SAVED_FILE,
    });
    expect(termsUpdateOf(termsUpdateJsonLine(UPDATE))).toEqual({
      update: UPDATE,
      file: { written: false },
    });
  });

  test("takes nothing else as an update line", () => {
    const longest = `${"A".repeat(MAX_ENCODED_TERMS_UPDATE_LENGTH - 2)}.B`;
    expect(termsUpdateOf(termsUpdateJsonLine(longest))?.update).toBe(longest);
    const line = (fields: Record<string, unknown>) =>
      JSON.stringify({ version: 1, update: UPDATE, ...fields });
    for (const stdout of [
      "",
      "\n",
      `${UPDATE}\n`,
      termsUpdateJsonLine(`A${longest}`),
      termsUpdateJsonLine("eyJraW5kIjoidCJ9.bWFj="),
      termsUpdateJsonLine("a.b.c"),
      `${SAVED_LINE}${SAVED_LINE}`,
      `${SAVED_LINE}\n`,
      "[]",
      "null",
      line({ version: 2 }),
      line({ update: undefined }),
      line({ updateFile: null }),
      line({ updateFile: "../alcove.yaml" }),
      line({ updateFile: ".alcove.key" }),
      line({ updateFile: "terms-update.txt" }),
      line({ updateFile: `sub/${STUB_TERMS_UPDATE_FILE}` }),
    ])
      expect(termsUpdateOf(stdout), JSON.stringify(stdout)).toBeUndefined();
  });

  test("maps each way the child ends", async () => {
    const root = mountedRoot();
    const run = (childEnv: NodeJS.ProcessEnv) =>
      runTermsUpdateChild({
        binaryPath: STUB_CLI_PATH,
        configPath: path.join(root, "alcove.yaml"),
        keyPath: path.join(root, ".alcove.key"),
        cwd: root,
        childEnv,
      });
    expect(await run({ STUB_UPDATE_STDOUT: SAVED_LINE })).toEqual({
      kind: "made",
      update: UPDATE,
      file: SAVED_FILE,
      stderrTail: null,
    });
    const warned = await run({
      STUB_UPDATE_STDOUT: SAVED_LINE,
      STUB_UPDATE_STDERR: `${REPLACED_SEND_WARNING}\n`,
    });
    expect(warned.kind === "made" ? warned.update : undefined).toBe(UPDATE);
    expect(warned.kind === "made" ? String(warned.stderrTail) : "").toContain(
      "is rewritten to match",
    );
    expect(await run({ STUB_UPDATE_STDOUT: "not an update\n" })).toEqual({
      kind: "failed",
    });
    for (const code of ["64", "1"]) {
      const refused = await run({
        STUB_UPDATE_EXIT_CODE: code,
        STUB_UPDATE_STDERR: "the shared secret in .alcove.key has expired\n",
      });
      expect(refused.kind).toBe("refused");
      expect(
        refused.kind === "refused" ? String(refused.stderrTail) : "",
      ).toContain("has expired");
    }
    expect(await run({ STUB_UPDATE_EXIT_CODE: "64" })).toEqual({
      kind: "refused",
      stderrTail: null,
    });
  });

  test("a child stopped before it exits is a failure, not a refusal", async () => {
    const root = mountedRoot();
    const stop = new AbortController();
    const running = runTermsUpdateChild({
      binaryPath: STUB_CLI_PATH,
      configPath: path.join(root, "alcove.yaml"),
      keyPath: path.join(root, ".alcove.key"),
      cwd: root,
      childEnv: { STUB_UPDATE_DELAY_MS: "5000" },
      stop: { signal: stop.signal, sigkillGraceMs: 100 },
    });
    stop.abort();
    expect(await running).toEqual({ kind: "failed" });
  });
});

describe("making a terms update from the opened configuration", () => {
  test("runs alcove terms update in the working folder on its two files", async () => {
    const root = mountedRoot();
    const record = path.join(scratchDir("record"), "update.json");
    const manager = managerFor(root, { STUB_UPDATE_RECORD_FILE: record });
    manager.openMountedConfiguration();
    expect(await manager.makeTermsUpdate()).toEqual({
      kind: "made",
      update: UPDATE,
      stderrTail: null,
      file: SAVED_FILE,
    });
    const { argv, cwd } = JSON.parse(fs.readFileSync(record, "utf8")) as {
      argv: Array<string>;
      cwd: string;
    };
    expect(argv).toEqual([
      "terms",
      "update",
      "--log-level=warn",
      "--json",
      `--config-file=${path.join(root, "alcove.yaml")}`,
      `--key-file=${path.join(root, ".alcove.key")}`,
    ]);
    expect(fs.realpathSync(cwd)).toBe(fs.realpathSync(root));
  });

  test("opens the file again where the command filled payload.send, so a later save is not refused, and answers its warning", async () => {
    const root = mountedRoot();
    const filled = documentText(["program_code"]);
    const manager = managerFor(root, {
      STUB_UPDATE_CONTENT: filled,
      STUB_UPDATE_STDERR: `${FILLED_SEND_WARNING}\n`,
    });
    manager.openMountedConfiguration();
    const result = await manager.makeTermsUpdate();
    expect(result.kind).toBe("made");
    expect(result.kind === "made" ? String(result.stderrTail) : "").toContain(
      "was not set, so it was written with the columns",
    );
    expect(fs.readFileSync(path.join(root, "alcove.yaml"), "utf8")).toBe(
      filled,
    );
    expect(
      await manager.saveOpenedConfigurationSettings({ peerTimeoutMs: 60_000 }),
    ).toEqual({ kind: "unchanged" });
    expect((await manager.makeTermsUpdate()).kind).toBe("made");
  });

  test("where the command replaced payload.send, the made update answers its warning", async () => {
    const root = mountedRoot();
    fs.writeFileSync(path.join(root, "alcove.yaml"), documentText(["county"]));
    const replaced = documentText(["program_code"]);
    const manager = managerFor(root, {
      STUB_UPDATE_CONTENT: replaced,
      STUB_UPDATE_STDERR: `${REPLACED_SEND_WARNING}\n`,
    });
    manager.openMountedConfiguration();
    const result = await manager.makeTermsUpdate();
    expect(result.kind).toBe("made");
    expect(result.kind === "made" ? String(result.stderrTail) : "").toContain(
      "named other columns than its metadata sends",
    );
    expect(fs.readFileSync(path.join(root, "alcove.yaml"), "utf8")).toBe(
      replaced,
    );
    expect(
      await manager.saveOpenedConfigurationSettings({ peerTimeoutMs: 60_000 }),
    ).toEqual({ kind: "unchanged" });
  });

  test("a refusal by the command answers its stderr and leaves the file as opened", async () => {
    const root = mountedRoot();
    const before = fs.readFileSync(path.join(root, "alcove.yaml"));
    const manager = managerFor(root, {
      STUB_UPDATE_EXIT_CODE: "64",
      STUB_UPDATE_STDERR: "linkage_terms.identity is a placeholder\n",
    });
    manager.openMountedConfiguration();
    const result = await manager.makeTermsUpdate();
    expect(result.kind).toBe("refused");
    expect(
      result.kind === "refused" ? String(result.stderrTail) : "",
    ).toContain("placeholder");
    expect(fs.readFileSync(path.join(root, "alcove.yaml"))).toEqual(before);
  });

  test("runs nothing where the console restarted or the file changed since it was opened", async () => {
    const root = mountedRoot();
    const record = path.join(scratchDir("record"), "update.json");
    const manager = managerFor(root, { STUB_UPDATE_RECORD_FILE: record });
    expect(await manager.makeTermsUpdate()).toEqual({
      kind: "configuration-changed",
    });
    manager.openMountedConfiguration();
    fs.appendFileSync(path.join(root, "alcove.yaml"), "# edited by hand\n");
    expect(await manager.makeTermsUpdate()).toEqual({
      kind: "configuration-changed",
    });
    expect(fs.existsSync(record)).toBe(false);
  });

  test("runs nothing while a run of the opened configuration is in progress", async () => {
    const root = mountedRoot();
    const record = path.join(scratchDir("record"), "update.json");
    const manager = managerFor(root, {
      STUB_UPDATE_RECORD_FILE: record,
      STUB_DELAY_MS: "5000",
    });
    manager.openMountedConfiguration();
    await manager.createJob(openedIntent());
    expect(await manager.makeTermsUpdate()).toEqual({
      kind: "exchange-running",
    });
    expect(fs.existsSync(record)).toBe(false);
  });

  test("is refused once the console is shutting down", async () => {
    const root = mountedRoot();
    const manager = managerFor(root);
    manager.openMountedConfiguration();
    void manager.shutdown();
    await expect(manager.makeTermsUpdate()).rejects.toBeInstanceOf(
      ConsoleShuttingDownError,
    );
  });
});

describe("the file a made terms update is saved to", () => {
  /** The terms update files in `root`. */
  const updateFilesIn = (root: string) =>
    fs.readdirSync(root).filter((name) => name.startsWith("terms-update"));

  test("is the file the command reports, and the console writes none of its own", async () => {
    const root = mountedRoot();
    const manager = managerFor(root);
    manager.openMountedConfiguration();
    expect(await manager.makeTermsUpdate()).toMatchObject({
      kind: "made",
      update: UPDATE,
      file: SAVED_FILE,
    });
    expect(updateFilesIn(root)).toEqual([]);
  });

  test("where the command saved none, the update is made and answers its warning", async () => {
    const root = mountedRoot();
    const manager = managerFor(root, {
      STUB_UPDATE_STDOUT: termsUpdateJsonLine(UPDATE),
      STUB_UPDATE_STDERR:
        "[WARN] [update] The terms update was not saved to a file: " +
        "refusing to overwrite /data/terms-update-20261210T090503Z.txt: it " +
        "already exists.\n",
    });
    manager.openMountedConfiguration();
    const result = await manager.makeTermsUpdate();
    expect(result).toMatchObject({
      kind: "made",
      update: UPDATE,
      file: { written: false },
    });
    expect(result.kind === "made" ? String(result.stderrTail) : "").toContain(
      "not saved to a file",
    );
    expect(updateFilesIn(root)).toEqual([]);
  });

  test("a refused update reports no file", async () => {
    const root = mountedRoot();
    const manager = managerFor(root, { STUB_UPDATE_EXIT_CODE: "64" });
    manager.openMountedConfiguration();
    expect(await manager.makeTermsUpdate()).toEqual({
      kind: "refused",
      stderrTail: null,
    });
    expect(updateFilesIn(root)).toEqual([]);
  });
});

describe("a terms update holds the working folder's files", () => {
  test("while it runs, another update, a save, a hand-back, a run and a mint are refused", async () => {
    const root = mountedRoot();
    const before = fs.readFileSync(path.join(root, "alcove.yaml"));
    const manager = managerFor(root, { STUB_UPDATE_DELAY_MS: "300" });
    manager.openMountedConfiguration();
    const making = manager.makeTermsUpdate();
    expect(await manager.makeTermsUpdate()).toEqual({ kind: "busy" });
    expect(
      await manager.saveOpenedConfigurationSettings({ pollIntervalMs: 100 }),
    ).toEqual({ kind: "refused", message: CONFIGURATION_TERMS_UPDATE_MESSAGE });
    expect(
      await manager.handBackOpenedConfiguration({
        linkageTerms: validLinkageTerms(),
        signing: { mode: "certificate" },
      }),
    ).toEqual({ kind: "refused", message: CONFIGURATION_TERMS_UPDATE_MESSAGE });
    await expect(manager.createJob(openedIntent())).rejects.toBeInstanceOf(
      TermsUpdateBusyError,
    );
    await expect(
      manager.mintInvitation(validWebrtcInvitationRequest()),
    ).rejects.toBeInstanceOf(TermsUpdateBusyError);
    expect(manager.occupiedSlotId()).toBeNull();
    expect((await making).kind).toBe("made");
    expect(fs.readFileSync(path.join(root, "alcove.yaml"))).toEqual(before);
  });

  test("is refused while a settings save or a terms apply runs", async () => {
    const root = mountedRoot();
    const record = path.join(scratchDir("record"), "update.json");
    const manager = managerFor(root, {
      STUB_UPDATE_RECORD_FILE: record,
      STUB_CONFIG_SET_DELAY_MS: "300",
      STUB_EXIT_CODE: "64",
      STUB_TERMS_PROPOSAL: "proposal",
      STUB_APPLY_DELAY_MS: "300",
      STUB_APPLY_EXIT_CODE: "0",
      STUB_FD3_EVENTS: JSON.stringify([
        {
          v: 1,
          type: "error",
          category: "config",
          message: "this run is not attended.",
          termsChange: { proposalWritten: true, otherTerms: [] },
        },
      ]),
    });
    manager.openMountedConfiguration();

    const saving = manager.saveOpenedConfigurationSettings({
      pollIntervalMs: 100,
    });
    expect(await manager.makeTermsUpdate()).toEqual({ kind: "busy" });
    await saving;

    const id = await manager.createJob(openedIntent());
    await settledRun(manager, id);
    const applying = manager.applyTermsProposal(id);
    expect(await manager.makeTermsUpdate()).toEqual({ kind: "busy" });
    await applying;
    expect(fs.existsSync(record)).toBe(false);
  });

  test("an apply waits for a terms update", async () => {
    const root = mountedRoot();
    const manager = managerFor(root, {
      STUB_UPDATE_DELAY_MS: "300",
      STUB_EXIT_CODE: "64",
      STUB_TERMS_PROPOSAL: "proposal",
      STUB_FD3_EVENTS: JSON.stringify([
        {
          v: 1,
          type: "error",
          category: "config",
          message: "this run is not attended.",
          termsChange: { proposalWritten: true, otherTerms: [] },
        },
      ]),
    });
    manager.openMountedConfiguration();
    const id = await manager.createJob(openedIntent());
    await settledRun(manager, id);
    const making = manager.makeTermsUpdate();
    expect(await manager.applyTermsProposal(id)).toEqual({ kind: "busy" });
    expect((await making).kind).toBe("made");
  });
});
