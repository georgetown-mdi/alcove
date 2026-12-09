import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { snakeizeKeys } from "@alcove/core";
import { waitFor } from "@alcove/testkit/waitFor";

import {
  ConsoleShuttingDownError,
  JobManager,
  TermsApplyBusyError,
} from "@jobs/jobManager";
import {
  pastedTermsApplyArgv,
  runPastedTermsApply,
} from "@jobs/pastedTermsApply";

import {
  STUB_CLI_PATH,
  VALID_SHARED_SECRET,
  trackScratchDirs,
  validIntent,
  validLinkageTerms,
} from "../../utils/jobFixtures";

import type { JobFiledropExchangeIntent } from "@jobContract/intentSchemas";

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();
const managers: Array<JobManager> = [];

afterEach(() => {
  for (const manager of managers.splice(0)) manager.shutdown();
  removeScratchDirs();
});

/** An update as a partner pastes it from an email: wrapped, indented, and
 * ending in line breaks. The console passes it on as it is. */
const PASTED = "\n  eyJraW5kIjoidGVybXMtdXBkYXRlIn0\n  .bWFjLXRhZw\r\n\n";

/** What `alcove apply --log-level=warn` writes on stderr for an altered
 * update before it exits 64. */
const MAC_REFUSAL =
  "[2026-12-09T15:53:50.402Z] [ERROR] [apply] the terms update was refused " +
  "by the MAC check: it names this partnership, but its content was changed " +
  "after your partner made it. Nothing was changed. Ask your partner to " +
  "send it again.\n";

function documentText(date = "2026-01-01"): string {
  return stringifyYaml(
    snakeizeKeys({
      connection: { channel: "filedrop", path: "/srv/exchange" },
      linkageTerms: { ...validLinkageTerms(), date },
    }),
  );
}

function mountedRoot(): string {
  const root = scratchDir("pasted-apply");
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
    childEnv: stub,
  });
  managers.push(manager);
  return manager;
}

function openedIntent(): JobFiledropExchangeIntent {
  const { sharedSecret: _omitted, ...intent } = validIntent();
  return { ...intent, mountedConfigurationOpened: true };
}

interface ApplyRecord {
  argv: Array<string>;
  cwd: string;
  update: string | null;
}

function readRecord(recordPath: string): ApplyRecord {
  return JSON.parse(fs.readFileSync(recordPath, "utf8")) as ApplyRecord;
}

/** The file the child was handed the update in, from its `@path` argument. */
function updateFileOf(record: ApplyRecord): string {
  const argument = record.argv.at(-1) ?? "";
  expect(argument.startsWith("@")).toBe(true);
  return argument.slice(1);
}

describe("the pasted terms apply child", () => {
  test("its argv is the fixed template over the server's paths, the update an @path", () => {
    expect(
      pastedTermsApplyArgv({
        binaryPath: "/app/cli.js",
        configPath: "/data/alcove.yaml",
        keyPath: "/data/.alcove.key",
        updatePath: "/tmp/alcove-apply-x/update",
      }),
    ).toEqual([
      "/app/cli.js",
      "apply",
      "--log-level=warn",
      "--consent-to-terms",
      "--config-file=/data/alcove.yaml",
      "--key-file=/data/.alcove.key",
      "@/tmp/alcove-apply-x/update",
    ]);
  });

  test("writes nothing it cannot remove: a temporary root it cannot use runs no child", async () => {
    const record = path.join(scratchDir("record"), "apply.json");
    const result = await runPastedTermsApply({
      binaryPath: STUB_CLI_PATH,
      configPath: "/data/alcove.yaml",
      keyPath: "/data/.alcove.key",
      update: PASTED,
      cwd: scratchDir("cwd"),
      tempRoot: path.join(scratchDir("missing"), "not-a-directory"),
      childEnv: { STUB_APPLY_RECORD_FILE: record },
    });
    expect(result).toEqual({ kind: "failed" });
    expect(fs.existsSync(record)).toBe(false);
  });

  test("removes the update's file after the child exits", async () => {
    const tempRoot = scratchDir("temp-root");
    const record = path.join(scratchDir("record"), "apply.json");
    const result = await runPastedTermsApply({
      binaryPath: STUB_CLI_PATH,
      configPath: path.join(scratchDir("data"), "alcove.yaml"),
      keyPath: "/data/.alcove.key",
      update: PASTED,
      cwd: scratchDir("cwd"),
      tempRoot,
      childEnv: { STUB_APPLY_RECORD_FILE: record },
    });
    expect(result).toEqual({ kind: "applied" });
    const updateFile = updateFileOf(readRecord(record));
    expect(path.dirname(path.dirname(updateFile))).toBe(tempRoot);
    expect(fs.readdirSync(tempRoot)).toEqual([]);
  });
});

describe("applying a pasted terms update to the opened configuration", () => {
  test("hands the pasted text to alcove apply unchanged, against the working folder's files", async () => {
    const root = mountedRoot();
    const record = path.join(scratchDir("record"), "apply.json");
    const manager = managerFor(root, { STUB_APPLY_RECORD_FILE: record });
    manager.openMountedConfiguration();
    expect(await manager.applyPastedTermsUpdate(PASTED)).toEqual({
      kind: "applied",
    });
    const applied = readRecord(record);
    expect(applied.update).toBe(PASTED);
    expect(applied.argv.slice(0, -1)).toEqual([
      "apply",
      "--log-level=warn",
      "--consent-to-terms",
      `--config-file=${path.join(root, "alcove.yaml")}`,
      `--key-file=${path.join(root, ".alcove.key")}`,
    ]);
    expect(fs.realpathSync(applied.cwd)).toBe(fs.realpathSync(root));
    const updateFile = updateFileOf(applied);
    expect(fs.existsSync(updateFile)).toBe(false);
    expect(fs.existsSync(path.dirname(updateFile))).toBe(false);
    expect(path.dirname(path.dirname(updateFile))).not.toBe(root);
  });

  test("opens the written file again, so the next run and a save start from the partner's terms", async () => {
    const root = mountedRoot();
    const written = documentText("2026-12-09");
    const manager = managerFor(root, {
      STUB_APPLY_CONTENT: written,
      STUB_DELAY_MS: "0",
    });
    manager.openMountedConfiguration();
    expect((await manager.applyPastedTermsUpdate(PASTED)).kind).toBe("applied");
    expect(fs.readFileSync(path.join(root, "alcove.yaml"), "utf8")).toBe(
      written,
    );
    expect(
      await manager.saveOpenedConfigurationSettings({ peerTimeoutMs: 60_000 }),
    ).toEqual({ kind: "unchanged" });
    const id = await manager.createJob({
      ...openedIntent(),
      linkageTerms: { ...validLinkageTerms(), date: "2026-12-09" },
    });
    const record = manager.getJob(id)!;
    await waitFor(() => record.terminal !== null, {
      timeoutMs: 5000,
      message: "the run did not end",
    });
    expect(record.terminal?.outcome).toBe("succeeded");
    expect(record.events.map(({ event }) => event.type)).toEqual(["result"]);
  });

  test("a refusal answers the command's reason, changes nothing, and removes the update's file", async () => {
    const root = mountedRoot();
    const before = fs.readFileSync(path.join(root, "alcove.yaml"));
    const record = path.join(scratchDir("record"), "apply.json");
    const manager = managerFor(root, {
      STUB_APPLY_RECORD_FILE: record,
      STUB_APPLY_EXIT_CODE: "64",
      STUB_APPLY_STDERR: MAC_REFUSAL,
    });
    manager.openMountedConfiguration();
    const result = await manager.applyPastedTermsUpdate(PASTED);
    expect(result.kind).toBe("refused");
    expect(
      result.kind === "refused" ? String(result.stderrTail) : "",
    ).toContain("refused by the MAC check");
    expect(fs.readFileSync(path.join(root, "alcove.yaml"))).toEqual(before);
    const updateFile = updateFileOf(readRecord(record));
    expect(fs.existsSync(path.dirname(updateFile))).toBe(false);
    expect(
      await manager.saveOpenedConfigurationSettings({ peerTimeoutMs: 60_000 }),
    ).toEqual({ kind: "unchanged" });
  });

  test("runs nothing while a run is in progress", async () => {
    const root = mountedRoot();
    const record = path.join(scratchDir("record"), "apply.json");
    const manager = managerFor(root, {
      STUB_APPLY_RECORD_FILE: record,
      STUB_DELAY_MS: "5000",
    });
    manager.openMountedConfiguration();
    await manager.createJob(openedIntent());
    expect(await manager.applyPastedTermsUpdate(PASTED)).toEqual({
      kind: "exchange-running",
    });
    expect(fs.existsSync(record)).toBe(false);
  });

  test("runs nothing where the console restarted or the file changed since it was opened", async () => {
    const root = mountedRoot();
    const record = path.join(scratchDir("record"), "apply.json");
    const manager = managerFor(root, { STUB_APPLY_RECORD_FILE: record });
    expect(await manager.applyPastedTermsUpdate(PASTED)).toEqual({
      kind: "configuration-changed",
    });
    manager.openMountedConfiguration();
    fs.appendFileSync(path.join(root, "alcove.yaml"), "# edited by hand\n");
    expect(await manager.applyPastedTermsUpdate(PASTED)).toEqual({
      kind: "configuration-changed",
    });
    expect(fs.existsSync(record)).toBe(false);
  });

  test("holds the working folder's files: a run, an update and another apply wait for it", async () => {
    const root = mountedRoot();
    const manager = managerFor(root, { STUB_APPLY_DELAY_MS: "300" });
    manager.openMountedConfiguration();
    const applying = manager.applyPastedTermsUpdate(PASTED);
    expect(await manager.applyPastedTermsUpdate(PASTED)).toEqual({
      kind: "busy",
    });
    expect(await manager.makeTermsUpdate()).toEqual({ kind: "busy" });
    await expect(manager.createJob(openedIntent())).rejects.toBeInstanceOf(
      TermsApplyBusyError,
    );
    expect((await applying).kind).toBe("applied");
  });

  test("waits for a terms update being made", async () => {
    const root = mountedRoot();
    const manager = managerFor(root, {
      STUB_UPDATE_DELAY_MS: "300",
      STUB_UPDATE_STDOUT: "eyJraW5kIjoidGVybXMtdXBkYXRlIn0.bWFjLXRhZw\n",
    });
    manager.openMountedConfiguration();
    const making = manager.makeTermsUpdate();
    expect(await manager.applyPastedTermsUpdate(PASTED)).toEqual({
      kind: "busy",
    });
    expect((await making).kind).toBe("made");
  });

  test("is refused once the console is shutting down", async () => {
    const root = mountedRoot();
    const manager = managerFor(root);
    manager.openMountedConfiguration();
    void manager.shutdown();
    await expect(manager.applyPastedTermsUpdate(PASTED)).rejects.toBeInstanceOf(
      ConsoleShuttingDownError,
    );
  });
});
