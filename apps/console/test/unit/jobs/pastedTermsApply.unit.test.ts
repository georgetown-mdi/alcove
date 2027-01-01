import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import {
  DEFAULT_MAX_DISPLAY_LENGTH,
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  TERMS_SUMMARY_PARTS,
  TERMS_SUMMARY_PART_MAX_LENGTH,
} from "@alcove/cli-contract";
import { MAX_PAYLOAD_ENTRIES } from "@alcove/linkage-terms/linkageTermsSchema";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { waitFor } from "@alcove/testkit/waitFor";

import { ConsoleShuttingDownError, TermsApplyBusyError } from "@jobs/jobErrors";
import {
  MAX_TERMS_PREVIEW_RESPONSE_BYTES,
  MAX_TERMS_PREVIEW_STDOUT_LENGTH,
  MAX_TERMS_UPDATE_TEXT_LENGTH,
} from "@alcove/console-job-api/termsUpdate";
import {
  pastedTermsApplyArgv,
  pastedTermsPreviewArgv,
  runPastedTermsApply,
  runPastedTermsPreview,
  termsPreviewDigest,
  termsPreviewOfStdout,
} from "@jobs/pastedTermsApply";
import { JobManager } from "@jobs/jobManager";
import { MAX_TERMS_APPLY_BODY_BYTES } from "@jobs/routeSupport";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  STUB_CLI_PATH,
  VALID_SHARED_SECRET,
  termsUpdateJsonLine,
  validIntent,
  validLinkageTerms,
} from "../../utils/jobFixtures";

import type { JobFiledropExchangeIntent } from "@alcove/console-job-api/intentSchemas";

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();
const managers: Array<JobManager> = [];

afterEach(() => {
  for (const manager of managers.splice(0)) manager.shutdown();
  removeScratchDirs();
});

/** An update as a partner pastes it from an email: wrapped, indented, and
 * ending in line breaks. The console passes it on as it is. */
const PASTED = "\n  eyJraW5kIjoidGVybXMtdXBkYXRlIn0\n  .bWFjLXRhZw\r\n\n";

const PASTED_SOURCE = { kind: "pasted", update: PASTED } as const;

/** The change list the stub's dry run prints by default. */
const NO_CHANGE_LINE = `${JSON.stringify({ version: 1, otherTerms: [], stated: ["linkage terms: no change"] })}\n`;

/** An apply of the pasted text whose preview listed the stub's default
 * list. */
const PASTED_REQUEST = {
  update: PASTED,
  previewDigest: termsPreviewDigest(NO_CHANGE_LINE),
};

/** Each `apply` child the stub logged, by its mode. */
function childrenLogged(logPath: string): Array<"dry-run" | "consent"> {
  if (!fs.existsSync(logPath)) return [];
  return fs
    .readFileSync(logPath, "utf8")
    .trim()
    .split("\n")
    .map((line) =>
      (JSON.parse(line) as Array<string>).includes("--dry-run")
        ? "dry-run"
        : "consent",
    );
}

/** What `alcove terms apply --log-level=warn` writes on stderr for an altered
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
      "terms",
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
    expect(result).toEqual({ kind: "applied", stderrTail: null });
    const updateFile = updateFileOf(readRecord(record));
    expect(path.dirname(path.dirname(updateFile))).toBe(tempRoot);
    expect(fs.readdirSync(tempRoot)).toEqual([]);
  });
});

/** A change list as `alcove terms apply --dry-run` prints it. */
function dryRunLine(fields: object): string {
  return `${JSON.stringify({ version: 1, ...fields })}\n`;
}

/** The longest escaped value the sanitizer makes under `maxLength`, every
 * character of it one JSON escapes to two. */
function longestEscaped(maxLength: number): string {
  return sanitizeForDisplay("\\".repeat(maxLength), { maxLength });
}

describe("the pasted terms preview child", () => {
  test("its argv is apply's template with --dry-run in place of the consent", () => {
    expect(
      pastedTermsPreviewArgv({
        binaryPath: "/app/cli.js",
        configPath: "/data/alcove.yaml",
        keyPath: "/data/.alcove.key",
        updatePath: "/tmp/alcove-apply-x/update",
      }),
    ).toEqual([
      "/app/cli.js",
      "terms",
      "apply",
      "--log-level=warn",
      "--dry-run",
      "--config-file=/data/alcove.yaml",
      "--key-file=/data/.alcove.key",
      "@/tmp/alcove-apply-x/update",
    ]);
  });

  test("reads one line of the version it takes, rebuilt from its known fields", () => {
    expect(
      termsPreviewOfStdout(
        dryRunLine({
          received: { added: ["county"], removed: [] },
          otherTerms: ["linkage keys do not match"],
          stated: ["columns you send: change", "  before:", "    notes"],
          extra: "dropped",
        }),
      ),
    ).toEqual({
      delta: {
        received: { added: ["county"], removed: [] },
        sent: undefined,
        partnerDeduplicate: undefined,
        otherTerms: ["linkage keys do not match"],
      },
      stated: ["columns you send: change", "  before:", "    notes"],
    });
  });

  test("reads the CLI's sentences as it printed them", () => {
    const summary = {
      added: [],
      removed: ['Linkage key "caf\\xe9": SSN.'],
      changed: [],
      sent: [],
      received: [],
      results: [],
      other: [],
    };
    const read = (stated: unknown) =>
      termsPreviewOfStdout(
        dryRunLine({ otherTerms: [], stated: [], summary: stated }),
      );
    expect(read(summary)?.summary).toEqual(summary);
    expect(read({ ...summary, removed: ["caf\u00e9"] })).toBeUndefined();
    expect(read({ removed: [] })).toBeUndefined();
  });

  test.each([
    ["no line", ""],
    ["two lines", `${dryRunLine({ otherTerms: [], stated: [] })}{}\n`],
    ["another version", `{"version":2,"otherTerms":[],"stated":[]}\n`],
    ["not JSON", "linkage terms: no change\n"],
    [
      "a control character",
      dryRunLine({ otherTerms: [], stated: ["a\u001bb"] }),
    ],
    [
      "a character past ASCII",
      dryRunLine({ otherTerms: [], stated: ["café"] }),
    ],
    [
      "a name past its escaped cap",
      dryRunLine({
        received: {
          added: ["x".repeat(DEFAULT_MAX_DISPLAY_LENGTH + 64)],
          removed: [],
        },
        otherTerms: [],
        stated: [],
      }),
    ],
    [
      "a direction of the wrong shape",
      dryRunLine({ sent: { added: ["x"] }, otherTerms: [], stated: [] }),
    ],
    [
      "a deduplicate of the wrong shape",
      dryRunLine({
        partnerDeduplicate: { expected: "true", presented: false },
        otherTerms: [],
        stated: [],
      }),
    ],
    ["no stated lines", dryRunLine({ otherTerms: [] })],
  ])("reads no preview from %s", (_name, stdout) => {
    expect(termsPreviewOfStdout(stdout)).toBeUndefined();
  });

  test("the digest identifies the line read: the same line gives the same digest, any other line another", () => {
    const line = dryRunLine({
      received: { added: ["county"], removed: [] },
      otherTerms: [],
      stated: [],
    });
    expect(termsPreviewDigest(line)).toMatch(/^[0-9a-f]{64}$/);
    expect(termsPreviewDigest(line)).toBe(termsPreviewDigest(line));
    expect(termsPreviewDigest(line)).toBe(
      termsPreviewDigest(line.slice(0, -1)),
    );
    expect(termsPreviewDigest(line)).not.toBe(
      termsPreviewDigest(
        dryRunLine({
          received: { added: ["county", "zip"], removed: [] },
          otherTerms: [],
          stated: [],
        }),
      ),
    );
  });

  test("the stdout cap holds the longest change list the schema admits, so no list is cut", () => {
    // Each direction shows the configuration's list and the update's, each at
    // most MAX_PAYLOAD_ENTRIES names; every name, line and diagnostic is at its
    // escaped maximum, all backslashes, which JSON doubles.
    const name = longestEscaped(DEFAULT_MAX_DISPLAY_LENGTH);
    const nameLine = `    ${name}`;
    const fixedLine = `${"\\".repeat(256)}${name}`;
    const difference = longestEscaped(WARNING_MESSAGE_MAX_DISPLAY_LENGTH);
    const line = dryRunLine({
      received: { added: [], removed: [] },
      sent: { added: [], removed: [] },
      partnerDeduplicate: { expected: false, presented: true },
      otherTerms: Array.from({ length: 64 }, () => difference),
      stated: [
        ...Array.from({ length: 16 }, () => fixedLine),
        ...Array.from({ length: 4 * MAX_PAYLOAD_ENTRIES }, () => nameLine),
      ],
      summary: Object.fromEntries(
        TERMS_SUMMARY_PARTS.map((part) => [
          part,
          ["x".repeat(TERMS_SUMMARY_PART_MAX_LENGTH - 3)],
        ]),
      ),
      fieldWarnings: ["x".repeat(TERMS_SUMMARY_PART_MAX_LENGTH - 3)],
    });
    expect(line.length).toBeLessThanOrEqual(MAX_TERMS_PREVIEW_STDOUT_LENGTH);
    expect(termsPreviewOfStdout(line)).toBeDefined();
    expect(MAX_TERMS_PREVIEW_RESPONSE_BYTES).toBeGreaterThan(
      MAX_TERMS_PREVIEW_STDOUT_LENGTH + 6 * MAX_TERMS_UPDATE_TEXT_LENGTH,
    );
  });

  test("hands the update over as a file and removes it, printing what it read", async () => {
    const tempRoot = scratchDir("temp-root");
    const record = path.join(scratchDir("record"), "apply.json");
    const configPath = path.join(scratchDir("data"), "alcove.yaml");
    const result = await runPastedTermsPreview({
      binaryPath: STUB_CLI_PATH,
      configPath,
      keyPath: "/data/.alcove.key",
      update: PASTED,
      cwd: scratchDir("cwd"),
      tempRoot,
      childEnv: { STUB_APPLY_RECORD_FILE: record },
    });
    expect(result).toEqual({
      kind: "preview",
      preview: {
        delta: {
          received: undefined,
          sent: undefined,
          partnerDeduplicate: undefined,
          otherTerms: [],
        },
        stated: ["linkage terms: no change"],
      },
      previewDigest: termsPreviewDigest(NO_CHANGE_LINE),
      stderrTail: null,
    });
    const recorded = readRecord(record);
    expect(recorded.update).toBe(PASTED);
    for (const token of recorded.argv)
      for (const part of PASTED.trim().split(/\s+/))
        expect(token).not.toContain(part);
    expect(fs.readdirSync(tempRoot)).toEqual([]);
    expect(fs.existsSync(configPath)).toBe(false);
  });

  test.each([
    [
      "prints a line past its cap",
      "x".repeat(MAX_TERMS_PREVIEW_STDOUT_LENGTH + 1),
    ],
    ["prints no change list", "\n"],
  ])("fails where the child %s", async (_name, stdout) => {
    const result = await runPastedTermsPreview({
      binaryPath: STUB_CLI_PATH,
      configPath: "/data/alcove.yaml",
      keyPath: "/data/.alcove.key",
      update: PASTED,
      cwd: scratchDir("cwd"),
      childEnv: { STUB_APPLY_DRY_RUN_STDOUT: stdout },
    });
    expect(result).toEqual({ kind: "failed" });
  });
});

describe("previewing a pasted terms update against the opened configuration", () => {
  test("runs alcove terms apply --dry-run on the pasted text against the working folder's files, writing nothing", async () => {
    const root = mountedRoot();
    const before = {
      config: fs.readFileSync(path.join(root, "alcove.yaml")),
      key: fs.readFileSync(path.join(root, ".alcove.key")),
    };
    const record = path.join(scratchDir("record"), "apply.json");
    const manager = managerFor(root, { STUB_APPLY_RECORD_FILE: record });
    manager.openMountedConfiguration();
    const result = await manager.previewTermsUpdate(PASTED_SOURCE);
    expect(result.kind).toBe("preview");
    expect(result.kind === "preview" ? result.update : "").toBe(PASTED);
    const previewed = readRecord(record);
    expect(previewed.update).toBe(PASTED);
    expect(previewed.argv.slice(0, -1)).toEqual([
      "terms",
      "apply",
      "--log-level=warn",
      "--dry-run",
      `--config-file=${path.join(root, "alcove.yaml")}`,
      `--key-file=${path.join(root, ".alcove.key")}`,
    ]);
    expect(fs.existsSync(path.dirname(updateFileOf(previewed)))).toBe(false);
    expect(fs.readFileSync(path.join(root, "alcove.yaml"))).toEqual(
      before.config,
    );
    expect(fs.readFileSync(path.join(root, ".alcove.key"))).toEqual(before.key);
  });

  test("a refusal answers the command's reason", async () => {
    const root = mountedRoot();
    const manager = managerFor(root, {
      STUB_APPLY_EXIT_CODE: "64",
      STUB_APPLY_STDERR: MAC_REFUSAL,
    });
    manager.openMountedConfiguration();
    const result = await manager.previewTermsUpdate(PASTED_SOURCE);
    expect(result.kind).toBe("refused");
    expect(
      result.kind === "refused" ? String(result.stderrTail) : "",
    ).toContain("refused by the MAC check");
  });

  test("is refused while an apply holds the working folder's files, running nothing", async () => {
    const root = mountedRoot();
    const log = path.join(scratchDir("log"), "apply.log");
    const manager = managerFor(root, {
      STUB_APPLY_DELAY_MS: "300",
      STUB_APPLY_LOG_FILE: log,
    });
    manager.openMountedConfiguration();
    const applying = manager.applyTermsUpdate(PASTED_REQUEST);
    await waitFor(() => fs.existsSync(log), {
      timeoutMs: 5000,
      message: "the apply's check did not start",
    });
    expect(await manager.previewTermsUpdate(PASTED_SOURCE)).toEqual({
      kind: "busy",
    });
    expect((await applying).kind).toBe("applied");
    expect(childrenLogged(log)).toEqual(["dry-run", "consent"]);
  });

  test("is refused while a terms update is being made", async () => {
    const root = mountedRoot();
    const manager = managerFor(root, {
      STUB_UPDATE_DELAY_MS: "300",
      STUB_UPDATE_STDOUT: termsUpdateJsonLine(
        "eyJraW5kIjoidGVybXMtdXBkYXRlIn0.bWFjLXRhZw",
      ),
    });
    manager.openMountedConfiguration();
    const making = manager.makeTermsUpdate();
    expect(await manager.previewTermsUpdate(PASTED_SOURCE)).toEqual({
      kind: "busy",
    });
    expect((await making).kind).toBe("made");
  });

  test("takes no claim on the files: an update is made and an apply runs while a preview does, and the file they changed drops its list", async () => {
    const root = mountedRoot();
    const manager = managerFor(root, {
      STUB_APPLY_DELAY_MS: "300",
      STUB_UPDATE_DELAY_MS: "0",
      STUB_UPDATE_STDOUT: termsUpdateJsonLine(
        "eyJraW5kIjoidGVybXMtdXBkYXRlIn0.bWFjLXRhZw",
      ),
      STUB_UPDATE_CONTENT: documentText("2026-12-09"),
    });
    manager.openMountedConfiguration();
    const previewing = manager.previewTermsUpdate(PASTED_SOURCE);
    expect((await manager.makeTermsUpdate()).kind).toBe("made");
    const applying = manager.applyTermsUpdate(PASTED_REQUEST);
    expect((await previewing).kind).toBe("configuration-changed");
    expect((await applying).kind).toBe("applied");
  });

  test("runs nothing while a run is in progress, or where the file changed since it was opened", async () => {
    const root = mountedRoot();
    const record = path.join(scratchDir("record"), "apply.json");
    const manager = managerFor(root, {
      STUB_APPLY_RECORD_FILE: record,
      STUB_DELAY_MS: "5000",
    });
    expect(await manager.previewTermsUpdate(PASTED_SOURCE)).toEqual({
      kind: "configuration-changed",
    });
    manager.openMountedConfiguration();
    fs.appendFileSync(path.join(root, "alcove.yaml"), "# edited by hand\n");
    expect(await manager.previewTermsUpdate(PASTED_SOURCE)).toEqual({
      kind: "configuration-changed",
    });
    manager.openMountedConfiguration();
    await manager.createJob(openedIntent());
    expect(await manager.previewTermsUpdate(PASTED_SOURCE)).toEqual({
      kind: "exchange-running",
    });
    expect(fs.existsSync(record)).toBe(false);
  });

  test("an aborted request stops its child", async () => {
    const root = mountedRoot();
    const manager = managerFor(root, { STUB_APPLY_DELAY_MS: "5000" });
    manager.openMountedConfiguration();
    const request = new AbortController();
    const previewing = manager.previewTermsUpdate(
      PASTED_SOURCE,
      request.signal,
    );
    request.abort();
    const started = Date.now();
    expect((await previewing).kind).toBe("failed");
    expect(Date.now() - started).toBeLessThan(4000);
  });

  test("is refused once the console is shutting down", async () => {
    const root = mountedRoot();
    const manager = managerFor(root);
    manager.openMountedConfiguration();
    void manager.shutdown();
    await expect(
      manager.previewTermsUpdate(PASTED_SOURCE),
    ).rejects.toBeInstanceOf(ConsoleShuttingDownError);
  });
});

describe("applying a pasted terms update to the opened configuration", () => {
  test("hands the pasted text to alcove terms apply unchanged, against the working folder's files", async () => {
    const root = mountedRoot();
    const record = path.join(scratchDir("record"), "apply.json");
    const manager = managerFor(root, { STUB_APPLY_RECORD_FILE: record });
    manager.openMountedConfiguration();
    expect(await manager.applyTermsUpdate(PASTED_REQUEST)).toEqual({
      kind: "applied",
      stderrTail: null,
    });
    const applied = readRecord(record);
    expect(applied.update).toBe(PASTED);
    expect(applied.argv.slice(0, -1)).toEqual([
      "terms",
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

  test("checks the update again under its claim, and applies it where the check lists what the preview did", async () => {
    const root = mountedRoot();
    const log = path.join(scratchDir("log"), "apply.log");
    const manager = managerFor(root, {
      STUB_APPLY_LOG_FILE: log,
      STUB_APPLY_DRY_RUN_STATES_CONFIG: "1",
    });
    manager.openMountedConfiguration();
    const previewed = await manager.previewTermsUpdate(PASTED_SOURCE);
    if (previewed.kind !== "preview") throw new Error("no preview listed");
    expect(
      await manager.applyTermsUpdate({
        update: previewed.update,
        previewDigest: previewed.previewDigest,
      }),
    ).toEqual({ kind: "applied", stderrTail: null });
    expect(childrenLogged(log)).toEqual(["dry-run", "dry-run", "consent"]);
  });

  test("an alcove.yaml a made update rewrote after the preview answers preview-changed with the new list, and applies nothing", async () => {
    const root = mountedRoot();
    const log = path.join(scratchDir("log"), "apply.log");
    const manager = managerFor(root, {
      STUB_APPLY_LOG_FILE: log,
      STUB_APPLY_DRY_RUN_STATES_CONFIG: "1",
      STUB_UPDATE_STDOUT: termsUpdateJsonLine(
        "eyJraW5kIjoidGVybXMtdXBkYXRlIn0.bWFjLXRhZw",
      ),
      STUB_UPDATE_CONTENT: documentText("2026-12-09"),
    });
    manager.openMountedConfiguration();
    const previewed = await manager.previewTermsUpdate(PASTED_SOURCE);
    if (previewed.kind !== "preview") throw new Error("no preview listed");
    expect((await manager.makeTermsUpdate()).kind).toBe("made");
    const rewritten = fs.readFileSync(path.join(root, "alcove.yaml"), "utf8");
    expect(rewritten).toBe(documentText("2026-12-09"));

    const changed = await manager.applyTermsUpdate({
      update: previewed.update,
      previewDigest: previewed.previewDigest,
    });
    if (changed.kind !== "preview-changed")
      throw new Error(`answered ${changed.kind}`);
    expect(changed.update).toBe(PASTED);
    expect(changed.previewDigest).not.toBe(previewed.previewDigest);
    expect(changed.preview.stated).not.toEqual(previewed.preview.stated);
    expect(childrenLogged(log)).toEqual(["dry-run", "dry-run"]);
    expect(fs.readFileSync(path.join(root, "alcove.yaml"), "utf8")).toBe(
      rewritten,
    );

    const repreviewed = await manager.previewTermsUpdate(PASTED_SOURCE);
    expect(repreviewed).toEqual({
      kind: "preview",
      preview: changed.preview,
      previewDigest: changed.previewDigest,
      stderrTail: null,
      update: PASTED,
    });
    expect(
      await manager.applyTermsUpdate({
        update: changed.update,
        previewDigest: changed.previewDigest,
      }),
    ).toEqual({ kind: "applied", stderrTail: null });
    expect(childrenLogged(log)).toEqual([
      "dry-run",
      "dry-run",
      "dry-run",
      "dry-run",
      "consent",
    ]);
  });

  test("an alcove.yaml rewritten from outside while the check runs answers configuration-changed, though the check refused", async () => {
    const root = mountedRoot();
    const log = path.join(scratchDir("log"), "apply.log");
    const manager = managerFor(root, {
      STUB_APPLY_LOG_FILE: log,
      STUB_APPLY_EXIT_CODE: "64",
      STUB_APPLY_STDERR: MAC_REFUSAL,
      STUB_APPLY_DELAY_MS: "300",
    });
    manager.openMountedConfiguration();
    const applying = manager.applyTermsUpdate(PASTED_REQUEST);
    await waitFor(() => childrenLogged(log).length === 1, {
      timeoutMs: 5000,
      message: "the apply's check did not start",
    });
    fs.writeFileSync(
      path.join(root, "alcove.yaml"),
      documentText("2026-12-09"),
    );
    expect(await applying).toEqual({ kind: "configuration-changed" });
    expect(childrenLogged(log)).toEqual(["dry-run"]);
  });

  test("opens the written file again, so the next run and a save start from the partner's terms", async () => {
    const root = mountedRoot();
    const written = documentText("2026-12-09");
    const manager = managerFor(root, {
      STUB_APPLY_CONTENT: written,
      STUB_DELAY_MS: "0",
    });
    manager.openMountedConfiguration();
    expect((await manager.applyTermsUpdate(PASTED_REQUEST)).kind).toBe(
      "applied",
    );
    expect(fs.readFileSync(path.join(root, "alcove.yaml"), "utf8")).toBe(
      written,
    );
    expect(
      await manager.saveOpenedConfigurationSettings({ peerTimeoutMs: 60_000 }),
    ).toEqual({ kind: "saved", warnings: [] });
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
    // The run reads the shared folder the file names, which this test does
    // not create, so the pre-run check warns of it.
    expect(
      record.events
        .map(({ event }) => event.type)
        .filter((type) => type !== "warning"),
    ).toEqual(["result"]);
  });

  test.each([
    ["the apply", "STUB_APPLY_CONSENT_EXIT_CODE", ["dry-run", "consent"]],
    ["the check before it", "STUB_APPLY_EXIT_CODE", ["dry-run"]],
  ] as const)(
    "a refusal by %s answers the command's reason, changes nothing, and removes the update's file",
    async (_by, exitCodeVariable, children) => {
      const root = mountedRoot();
      const before = fs.readFileSync(path.join(root, "alcove.yaml"));
      const record = path.join(scratchDir("record"), "apply.json");
      const log = path.join(scratchDir("log"), "apply.log");
      const manager = managerFor(root, {
        STUB_APPLY_RECORD_FILE: record,
        STUB_APPLY_LOG_FILE: log,
        [exitCodeVariable]: "64",
        STUB_APPLY_STDERR: MAC_REFUSAL,
      });
      manager.openMountedConfiguration();
      const result = await manager.applyTermsUpdate(PASTED_REQUEST);
      expect(result.kind).toBe("refused");
      expect(
        result.kind === "refused" ? String(result.stderrTail) : "",
      ).toContain("refused by the MAC check");
      expect(childrenLogged(log)).toEqual(children);
      expect(fs.readFileSync(path.join(root, "alcove.yaml"))).toEqual(before);
      const updateFile = updateFileOf(readRecord(record));
      expect(fs.existsSync(path.dirname(updateFile))).toBe(false);
      expect(
        await manager.saveOpenedConfigurationSettings({
          peerTimeoutMs: 60_000,
        }),
      ).toEqual({ kind: "saved", warnings: [] });
    },
  );

  test("runs nothing while a run is in progress", async () => {
    const root = mountedRoot();
    const record = path.join(scratchDir("record"), "apply.json");
    const manager = managerFor(root, {
      STUB_APPLY_RECORD_FILE: record,
      STUB_DELAY_MS: "5000",
    });
    manager.openMountedConfiguration();
    await manager.createJob(openedIntent());
    expect(await manager.applyTermsUpdate(PASTED_REQUEST)).toEqual({
      kind: "exchange-running",
    });
    expect(fs.existsSync(record)).toBe(false);
  });

  test("runs nothing where the console restarted or the file changed since it was opened", async () => {
    const root = mountedRoot();
    const record = path.join(scratchDir("record"), "apply.json");
    const manager = managerFor(root, { STUB_APPLY_RECORD_FILE: record });
    expect(await manager.applyTermsUpdate(PASTED_REQUEST)).toEqual({
      kind: "configuration-changed",
    });
    manager.openMountedConfiguration();
    fs.appendFileSync(path.join(root, "alcove.yaml"), "# edited by hand\n");
    expect(await manager.applyTermsUpdate(PASTED_REQUEST)).toEqual({
      kind: "configuration-changed",
    });
    expect(fs.existsSync(record)).toBe(false);
  });

  test("holds the working folder's files: a run, an update and another apply wait for it", async () => {
    const root = mountedRoot();
    const manager = managerFor(root, { STUB_APPLY_DELAY_MS: "300" });
    manager.openMountedConfiguration();
    const applying = manager.applyTermsUpdate(PASTED_REQUEST);
    expect(await manager.applyTermsUpdate(PASTED_REQUEST)).toEqual({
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
      STUB_UPDATE_STDOUT: termsUpdateJsonLine(
        "eyJraW5kIjoidGVybXMtdXBkYXRlIn0.bWFjLXRhZw",
      ),
    });
    manager.openMountedConfiguration();
    const making = manager.makeTermsUpdate();
    expect(await manager.applyTermsUpdate(PASTED_REQUEST)).toEqual({
      kind: "busy",
    });
    expect((await making).kind).toBe("made");
  });

  test("is refused once the console is shutting down", async () => {
    const root = mountedRoot();
    const manager = managerFor(root);
    manager.openMountedConfiguration();
    void manager.shutdown();
    await expect(
      manager.applyTermsUpdate(PASTED_REQUEST),
    ).rejects.toBeInstanceOf(ConsoleShuttingDownError);
  });
});

describe("a terms update file the operator chose in the working folder", () => {
  const UPDATE_TEXT = "eyJraW5kIjoidGVybXMtdXBkYXRlIn0.bWFjLXRhZw";

  /** A working folder holding `name`, with what a partner's file holds. */
  function rootWithFile(name: string, content = `${UPDATE_TEXT}\n`): string {
    const root = mountedRoot();
    fs.writeFileSync(path.join(root, name), content);
    return root;
  }

  test("is read once and previewed as its text, through a file of the console's own, and answers that text", async () => {
    const root = rootWithFile("from-partner.txt");
    const record = path.join(scratchDir("record"), "apply.json");
    const manager = managerFor(root, { STUB_APPLY_RECORD_FILE: record });
    manager.openMountedConfiguration();
    const result = await manager.previewTermsUpdate({
      kind: "file",
      name: "from-partner.txt",
    });
    expect(result.kind).toBe("preview");
    expect(result.kind === "preview" ? result.update : "").toBe(
      `${UPDATE_TEXT}\n`,
    );
    const recorded = readRecord(record);
    expect(recorded.argv.slice(0, -1)).toEqual([
      "terms",
      "apply",
      "--log-level=warn",
      "--dry-run",
      `--config-file=${path.join(root, "alcove.yaml")}`,
      `--key-file=${path.join(root, ".alcove.key")}`,
    ]);
    const handed = updateFileOf(recorded);
    expect(handed.startsWith(fs.realpathSync(root))).toBe(false);
    expect(handed.startsWith(root)).toBe(false);
    expect(path.basename(handed)).toBe("update");
    expect(recorded.update).toBe(`${UPDATE_TEXT}\n`);
    expect(fs.readFileSync(path.join(root, "from-partner.txt"), "utf8")).toBe(
      `${UPDATE_TEXT}\n`,
    );
  });

  test.each([
    [
      "rewritten in place",
      (filePath: string, text: string) => fs.writeFileSync(filePath, text),
    ],
    [
      "replaced by a rename",
      (filePath: string, text: string) => {
        const replacement = `${filePath}.new`;
        fs.writeFileSync(replacement, text);
        fs.renameSync(replacement, filePath);
      },
    ],
  ] as const)(
    "%s after its preview, the text the preview checked is what is applied",
    async (_how, change) => {
      const root = rootWithFile("from-partner.txt");
      const record = path.join(scratchDir("record"), "apply.json");
      const manager = managerFor(root, { STUB_APPLY_RECORD_FILE: record });
      manager.openMountedConfiguration();
      const previewed = await manager.previewTermsUpdate({
        kind: "file",
        name: "from-partner.txt",
      });
      if (previewed.kind !== "preview") throw new Error("no preview listed");
      const changedText = "eyJvdGhlciI6InRlcm1zIn0.b3RoZXItbWFj";
      change(path.join(root, "from-partner.txt"), changedText);
      expect(
        await manager.applyTermsUpdate({
          update: previewed.update,
          previewDigest: previewed.previewDigest,
        }),
      ).toEqual({
        kind: "applied",
        stderrTail: null,
      });
      const applied = readRecord(record);
      expect(applied.argv).toContain("--consent-to-terms");
      expect(applied.update).toBe(`${UPDATE_TEXT}\n`);
      expect(applied.update).not.toContain(changedText);
    },
  );

  test("the read bound is a paste's: a file at it is previewed, one byte over it runs nothing", async () => {
    const root = rootWithFile(
      "at-bound.txt",
      "A".repeat(MAX_TERMS_UPDATE_TEXT_LENGTH),
    );
    fs.writeFileSync(
      path.join(root, "over-bound.txt"),
      "A".repeat(MAX_TERMS_UPDATE_TEXT_LENGTH + 1),
    );
    const record = path.join(scratchDir("record"), "apply.json");
    const manager = managerFor(root, { STUB_APPLY_RECORD_FILE: record });
    manager.openMountedConfiguration();
    expect(
      await manager.previewTermsUpdate({
        kind: "file",
        name: "over-bound.txt",
      }),
    ).toEqual({ kind: "file-too-large" });
    expect(fs.existsSync(record)).toBe(false);
    const atBound = await manager.previewTermsUpdate({
      kind: "file",
      name: "at-bound.txt",
    });
    expect(atBound.kind).toBe("preview");
    expect(readRecord(record).update).toHaveLength(
      MAX_TERMS_UPDATE_TEXT_LENGTH,
    );
    expect(
      Buffer.byteLength(
        JSON.stringify({
          update: "\u0000".repeat(MAX_TERMS_UPDATE_TEXT_LENGTH),
        }),
      ),
    ).toBeLessThanOrEqual(MAX_TERMS_APPLY_BODY_BYTES);
  });

  test("a file the console may not read runs nothing and is answered unreadable", async () => {
    const root = rootWithFile("from-partner.txt", UPDATE_TEXT);
    const file = path.join(root, "from-partner.txt");
    fs.chmodSync(file, 0o000);
    let readable = true;
    try {
      fs.accessSync(file, fs.constants.R_OK);
    } catch {
      readable = false;
    }
    const record = path.join(scratchDir("record"), "apply.json");
    const manager = managerFor(root, { STUB_APPLY_RECORD_FILE: record });
    manager.openMountedConfiguration();
    const result = await manager.previewTermsUpdate({
      kind: "file",
      name: "from-partner.txt",
    });
    fs.chmodSync(file, 0o600);
    if (readable) return;
    expect(result).toEqual({ kind: "file-unreadable" });
    expect(fs.existsSync(record)).toBe(false);
  });

  test("the command's refusal of the file is answered as a paste's is", async () => {
    const root = rootWithFile("invitation.txt", "alcove-invitation-text\n");
    const manager = managerFor(root, {
      STUB_APPLY_EXIT_CODE: "64",
      STUB_APPLY_STDERR:
        "[ERROR] [apply] this is not a terms update. Ask your partner to " +
        "send the terms update they made.\n",
    });
    manager.openMountedConfiguration();
    const result = await manager.previewTermsUpdate({
      kind: "file",
      name: "invitation.txt",
    });
    expect(result.kind).toBe("refused");
    expect(
      result.kind === "refused" ? String(result.stderrTail) : "",
    ).toContain("not a terms update");
  });

  test("a name outside the folder, a link out of it, a dot file or a console file runs nothing", async () => {
    const root = rootWithFile(".update");
    const outside = path.join(scratchDir("outside"), "update.txt");
    fs.writeFileSync(outside, UPDATE_TEXT);
    fs.symlinkSync(outside, path.join(root, "linked.txt"));
    const record = path.join(scratchDir("record"), "apply.json");
    const manager = managerFor(root, { STUB_APPLY_RECORD_FILE: record });
    manager.openMountedConfiguration();
    for (const name of [
      ".update",
      "linked.txt",
      "missing.txt",
      "alcove.yaml",
      "../outside/update.txt",
    ]) {
      expect(
        await manager.previewTermsUpdate({ kind: "file", name }),
        name,
      ).toEqual({ kind: "file-unavailable" });
    }
    expect(fs.existsSync(record)).toBe(false);
  });
});
