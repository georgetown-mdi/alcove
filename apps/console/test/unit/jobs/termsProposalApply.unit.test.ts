import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { waitFor } from "@alcove/testkit/waitFor";

import { stringify as stringifyYaml } from "yaml";

import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import {
  ERROR_MESSAGE_CHAIN_FIELD,
  ERROR_NEXT_STEP_FIELD,
  ERROR_PROXY_STEPS_FIELD,
} from "@alcove/console-job-api/relayErrorChain";

import {
  JOB_FILE_NAMES,
  TERMS_PROPOSAL_FILE_NAME,
} from "@alcove/console-job-api/intentSchemas";
import { termsApplyArgv, termsProposalDigest } from "@jobs/termsProposal";
import { JobManager } from "@jobs/jobManager";
import { MAX_PAYLOAD_ENTRIES } from "@alcove/linkage-terms/linkageTermsSchema";
import { TERMS_DIFFER_STOPPED } from "@alcove/failure-causes/termsDifference";
import { validateAndSanitizeEvent } from "@jobs/cliDriver";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  STUB_CLI_PATH,
  VALID_SHARED_SECRET,
  filedropInvitationRequest,
  inviteInputDir,
  inviteStubEnv,
  validIntent,
  validLinkageTerms,
} from "../../utils/jobFixtures";

import type { JobFiledropExchangeIntent } from "@alcove/console-job-api/intentSchemas";
import type { JobRecord } from "@jobs/jobManager";

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();
const managers: Array<JobManager> = [];

afterEach(() => {
  for (const manager of managers.splice(0)) manager.shutdown();
  removeScratchDirs();
});

/** The terminal event the CLI emits for a partner terms change it wrote as a
 * proposal, naming the job's own configuration path as the real one does. */
const REFUSAL_EVENT = {
  v: 1,
  type: "error",
  category: "config",
  message:
    "this run is not attended. Your partner's terms were written to " +
    "__CONFIG_FILE__. Review and apply them.\nRun alcove terms apply, then run " +
    "the same command again.",
  nextStep: "Run alcove terms apply, then run the same command again.",
  proxySteps: ["Check that the proxy allows it."],
  termsChange: {
    proposalWritten: true,
    firstRun: false,
    received: { added: ["county"], removed: [] },
    otherTerms: [],
  },
};

/** A mounted working folder holding a configuration and the key beside it. */
function mountedRoot(): string {
  const root = scratchDir("apply-terms");
  fs.writeFileSync(
    path.join(root, "alcove.yaml"),
    stringifyYaml(
      snakeizeKeys({
        connection: { channel: "filedrop", path: "/srv/exchange" },
        linkageTerms: validLinkageTerms(),
      }),
    ),
  );
  fs.writeFileSync(
    path.join(root, ".alcove.key"),
    JSON.stringify({ sharedSecret: VALID_SHARED_SECRET }),
    { mode: 0o600 },
  );
  return root;
}

function managerFor(
  root: string,
  stub: NodeJS.ProcessEnv = {},
  events: Array<unknown> = [REFUSAL_EVENT],
): JobManager {
  const manager = new JobManager({
    dataRoot: root,
    binaryPath: STUB_CLI_PATH,
    jobInputDir: inviteInputDir(scratchDir),
    jobRendezvousDir: scratchDir("rvz"),
    childEnv: {
      STUB_FD3_EVENTS: JSON.stringify(events),
      STUB_EXIT_CODE: "64",
      STUB_TERMS_PROPOSAL: "proposal",
      ...stub,
    },
  });
  managers.push(manager);
  return manager;
}

function openedIntent(): JobFiledropExchangeIntent {
  const { sharedSecret: _omitted, ...intent } = validIntent();
  return { ...intent, mountedConfigurationOpened: true };
}

/** Where a run of the opened file, which runs in place, writes its proposal:
 * beside the working folder's `alcove.yaml`. */
function proposalPathIn(root: string): string {
  return path.join(root, TERMS_PROPOSAL_FILE_NAME);
}

async function settledRun(manager: JobManager, id: string): Promise<JobRecord> {
  const record = manager.getJob(id)!;
  await waitFor(() => record.terminal !== null, {
    timeoutMs: 5000,
    message: "the child did not exit",
  });
  return record;
}

describe("applying the terms proposal a run of the opened configuration stopped on", () => {
  test("runs alcove terms apply with --consent-to-terms against the mounted files, writing nothing to its stdin", async () => {
    const root = mountedRoot();
    const answerFile = path.join(scratchDir("answer"), "stdin");
    const manager = managerFor(root, {
      STUB_APPLY_STDIN_FILE: answerFile,
    });
    manager.openMountedConfiguration();
    const id = await manager.createJob(openedIntent());
    const record = await settledRun(manager, id);
    expect(record.termsProposal).toBe("available");
    expect(fs.existsSync(proposalPathIn(root))).toBe(true);
    expect(fs.readdirSync(record.workdir)).not.toContain(
      TERMS_PROPOSAL_FILE_NAME,
    );
    expect(fs.readdirSync(record.workdir)).not.toContain(JOB_FILE_NAMES.key);

    const before = fs.readFileSync(path.join(root, "alcove.yaml"), "utf8");
    expect(await manager.applyTermsProposal(id)).toEqual({
      kind: "applied",
      stderrTail: null,
    });
    expect(fs.readFileSync(answerFile, "utf8")).toBe("");
    expect(fs.readFileSync(path.join(root, "alcove.yaml"), "utf8")).not.toBe(
      before,
    );
    expect(record.termsProposal).toBe("applied");
    // Applied once: a second request has nothing left to apply.
    expect(await manager.applyTermsProposal(id)).toEqual({
      kind: "unavailable",
    });
  });

  test("names the mounted configuration, the key file beside it, and the run's proposal", () => {
    expect(
      termsApplyArgv({
        binaryPath: "/app/cli.js",
        configPath: "/data/alcove.yaml",
        keyPath: "/data/.alcove.key",
        proposalPath: "/data/alcove.proposed-terms",
      }),
    ).toEqual([
      "/app/cli.js",
      "terms",
      "apply",
      "--log-level=warn",
      "--consent-to-terms",
      "--config-file=/data/alcove.yaml",
      "--key-file=/data/.alcove.key",
      "@/data/alcove.proposed-terms",
    ]);
  });

  test("replaces the CLI's refusal, which names container paths, with the console's", async () => {
    const root = mountedRoot();
    const manager = managerFor(root);
    manager.openMountedConfiguration();
    const id = await manager.createJob(openedIntent());
    const record = await settledRun(manager, id);
    const terminal = record.events.at(-1)!.event;
    expect(terminal.message).toBe(TERMS_DIFFER_STOPPED);
    expect(terminal[ERROR_MESSAGE_CHAIN_FIELD]).toEqual([TERMS_DIFFER_STOPPED]);
    // The CLI's steps beneath its refusal go with it.
    expect(terminal).not.toHaveProperty(ERROR_NEXT_STEP_FIELD);
    expect(terminal).not.toHaveProperty(ERROR_PROXY_STEPS_FIELD);
    expect(terminal.termsChange).toEqual(REFUSAL_EVENT.termsChange);
  });

  test("is unavailable to a run over a minted invitation's pair", async () => {
    const manager = managerFor(scratchDir("apply-minted"), {
      ...(await inviteStubEnv()),
      STUB_EXIT_CODE: "0",
    });
    await manager.mintInvitation(filedropInvitationRequest());
    const id = await manager.createJob(validIntent());
    const record = await settledRun(manager, id);
    expect(record.termsProposal).toBe("none");
    expect(record.events.at(-1)!.event.message).toBe(TERMS_DIFFER_STOPPED);
    expect(await manager.applyTermsProposal(id)).toEqual({
      kind: "unavailable",
    });
  });

  test("is unavailable to a run that wrote no proposal", async () => {
    const root = mountedRoot();
    const manager = managerFor(root, {}, [
      {
        ...REFUSAL_EVENT,
        category: "exchange",
        termsChange: { ...REFUSAL_EVENT.termsChange, proposalWritten: false },
      },
    ]);
    manager.openMountedConfiguration();
    const id = await manager.createJob(openedIntent());
    await settledRun(manager, id);
    expect(await manager.applyTermsProposal(id)).toEqual({
      kind: "unavailable",
    });
  });

  test("refuses where the mounted configuration changed after it was opened", async () => {
    const root = mountedRoot();
    const manager = managerFor(root);
    manager.openMountedConfiguration();
    const id = await manager.createJob(openedIntent());
    await settledRun(manager, id);
    fs.appendFileSync(path.join(root, "alcove.yaml"), "# edited\n");
    const edited = fs.readFileSync(path.join(root, "alcove.yaml"), "utf8");
    expect(await manager.applyTermsProposal(id)).toEqual({
      kind: "configuration-changed",
    });
    expect(fs.readFileSync(path.join(root, "alcove.yaml"), "utf8")).toBe(
      edited,
    );
  });

  test("refuses where the proposal file was replaced after the run stated its change, running nothing", async () => {
    const root = mountedRoot();
    const answerFile = path.join(scratchDir("answer"), "stdin");
    const manager = managerFor(root, { STUB_APPLY_STDIN_FILE: answerFile });
    manager.openMountedConfiguration();
    const id = await manager.createJob(openedIntent());
    const record = await settledRun(manager, id);
    fs.writeFileSync(proposalPathIn(root), "a second update\n");
    const before = fs.readFileSync(path.join(root, "alcove.yaml"), "utf8");
    expect(await manager.applyTermsProposal(id)).toEqual({
      kind: "proposal-changed",
    });
    expect(fs.existsSync(answerFile)).toBe(false);
    expect(fs.readFileSync(path.join(root, "alcove.yaml"), "utf8")).toBe(
      before,
    );
    expect(record.termsProposal).toBe("available");
  });

  test("refuses where the proposal file is gone, running nothing", async () => {
    const root = mountedRoot();
    const answerFile = path.join(scratchDir("answer"), "stdin");
    const manager = managerFor(root, { STUB_APPLY_STDIN_FILE: answerFile });
    manager.openMountedConfiguration();
    const id = await manager.createJob(openedIntent());
    await settledRun(manager, id);
    fs.rmSync(proposalPathIn(root));
    const before = fs.readFileSync(path.join(root, "alcove.yaml"), "utf8");
    expect(await manager.applyTermsProposal(id)).toEqual({
      kind: "proposal-changed",
    });
    expect(fs.existsSync(answerFile)).toBe(false);
    expect(fs.readFileSync(path.join(root, "alcove.yaml"), "utf8")).toBe(
      before,
    );
  });

  test("refuses a link at the proposal's name, even to the bytes it held", async () => {
    const root = mountedRoot();
    const manager = managerFor(root);
    manager.openMountedConfiguration();
    const id = await manager.createJob(openedIntent());
    await settledRun(manager, id);
    const proposalPath = proposalPathIn(root);
    const elsewhere = path.join(scratchDir("elsewhere"), "proposal");
    fs.copyFileSync(proposalPath, elsewhere);
    fs.rmSync(proposalPath);
    fs.symlinkSync(elsewhere, proposalPath);
    const before = fs.readFileSync(path.join(root, "alcove.yaml"), "utf8");
    expect(await manager.applyTermsProposal(id)).toEqual({
      kind: "proposal-changed",
    });
    expect(fs.readFileSync(path.join(root, "alcove.yaml"), "utf8")).toBe(
      before,
    );
  });

  test("applies a proposal file rewritten with the bytes it held", async () => {
    const root = mountedRoot();
    const manager = managerFor(root);
    manager.openMountedConfiguration();
    const id = await manager.createJob(openedIntent());
    await settledRun(manager, id);
    const proposalPath = proposalPathIn(root);
    fs.writeFileSync(proposalPath, fs.readFileSync(proposalPath));
    expect(await manager.applyTermsProposal(id)).toEqual({
      kind: "applied",
      stderrTail: null,
    });
  });

  test.each([
    { code: "0", kind: "applied", proposal: "applied" },
    { code: "64", kind: "refused", proposal: "available" },
    { code: "1", kind: "error", proposal: "available" },
    { code: "70", kind: "error", proposal: "available" },
  ])(
    "reads exit $code as $kind from the exit code alone, whatever the file holds",
    async ({ code, kind, proposal }) => {
      const root = mountedRoot();
      const manager = managerFor(root, { STUB_APPLY_EXIT_CODE: code });
      manager.openMountedConfiguration();
      const id = await manager.createJob(openedIntent());
      const record = await settledRun(manager, id);
      const before = fs.readFileSync(path.join(root, "alcove.yaml"), "utf8");
      expect(await manager.applyTermsProposal(id)).toEqual({
        kind,
        ...(kind === "applied" ? { stderrTail: null } : {}),
      });
      expect(fs.readFileSync(path.join(root, "alcove.yaml"), "utf8")).toBe(
        before,
      );
      expect(record.termsProposal).toBe(proposal);
    },
  );
});

describe("reading the terms proposal file under the CLI's own bound", () => {
  /** The 65,536-character encoded update the CLI is allowed to write, and
   * its newline, is the largest file read. */
  const LARGEST_WRITTEN_BYTES = 65_537;

  function digestOfFileOf(bytes: number): string | null {
    const root = scratchDir("proposal-bound");
    fs.writeFileSync(
      path.join(root, TERMS_PROPOSAL_FILE_NAME),
      Buffer.alloc(bytes, "a"),
    );
    return termsProposalDigest(root);
  }

  test("reads a file of the largest size the CLI writes", () => {
    expect(digestOfFileOf(LARGEST_WRITTEN_BYTES)).toMatch(/^[0-9a-f]{64}$/);
  });

  test("refuses a file one byte longer", () => {
    expect(digestOfFileOf(LARGEST_WRITTEN_BYTES + 1)).toBeNull();
  });
});

describe("the relayed terms change", () => {
  test("keeps the known fields, each string escaped again", () => {
    const event = validateAndSanitizeEvent({
      ...REFUSAL_EVENT,
      termsChange: {
        proposalWritten: true,
        received: { added: ["a\u202eb"], removed: [] },
        partnerDeduplicate: { expected: false, presented: true },
        otherTerms: ["x".repeat(600)],
        smuggled: "field",
      },
    });
    expect(event?.termsChange).toEqual({
      proposalWritten: true,
      received: { added: ["a\\u202eb"], removed: [] },
      partnerDeduplicate: { expected: false, presented: true },
      otherTerms: ["x".repeat(600)],
    });
  });

  test("keeps every column a terms document may declare", () => {
    const change = (count: number) => ({
      proposalWritten: true,
      received: {
        added: Array.from({ length: count }, (_, i) => `column_${i}`),
        removed: [],
      },
      otherTerms: [],
    });
    const relayed = (count: number) =>
      validateAndSanitizeEvent({
        ...REFUSAL_EVENT,
        termsChange: change(count),
      });
    expect(relayed(MAX_PAYLOAD_ENTRIES)?.termsChange).toEqual(
      change(MAX_PAYLOAD_ENTRIES),
    );
    expect(relayed(MAX_PAYLOAD_ENTRIES + 1)).not.toHaveProperty("termsChange");
  });

  test("says whether the run is a first one only where the event does", () => {
    const change = { proposalWritten: false, otherTerms: [] };
    for (const termsChange of [
      { ...change, firstRun: true },
      { ...change, firstRun: false },
      change,
    ])
      expect(
        validateAndSanitizeEvent({ ...REFUSAL_EVENT, termsChange })
          ?.termsChange,
      ).toEqual(termsChange);
  });

  test("passes on that the partner's deduplicate is on", () => {
    const termsChange = {
      proposalWritten: true,
      partnerDeduplicateOn: true,
      otherTerms: [],
    };
    expect(
      validateAndSanitizeEvent({ ...REFUSAL_EVENT, termsChange })?.termsChange,
    ).toEqual(termsChange);
  });

  /** The CLI's sentences on a change, `parts` among them. */
  const summaryOf = (parts: object) => ({
    added: [],
    removed: [],
    changed: [],
    sent: [],
    received: [],
    results: [],
    other: [],
    ...parts,
  });

  test("passes the CLI's sentences on as written, its escapes not doubled", () => {
    const termsChange = {
      proposalWritten: true,
      otherTerms: [],
      summary: summaryOf({
        received: [
          "With these terms, you also receive these columns from your " +
            'partner: "caf\\xe9 \\" x".',
        ],
      }),
    };
    expect(
      validateAndSanitizeEvent({ ...REFUSAL_EVENT, termsChange })?.termsChange,
    ).toEqual(termsChange);
  });

  test("drops a change that is not the shape the CLI emits", () => {
    for (const termsChange of [
      { proposalWritten: true, otherTerms: [], summary: { added: [] } },
      {
        proposalWritten: true,
        otherTerms: [],
        summary: summaryOf({ added: ["a\u202eb"] }),
      },
      "text",
      { proposalWritten: "yes", otherTerms: [] },
      { proposalWritten: true, otherTerms: [1] },
      { proposalWritten: true, otherTerms: [], firstRun: "yes" },
      { proposalWritten: true, otherTerms: [], partnerDeduplicateOn: false },
      { proposalWritten: true, otherTerms: [], received: { added: [] } },
      {
        proposalWritten: true,
        otherTerms: [],
        partnerDeduplicate: { expected: "false", presented: true },
      },
      {
        proposalWritten: true,
        otherTerms: Array.from({ length: 257 }, () => "x"),
      },
    ])
      expect(
        validateAndSanitizeEvent({ ...REFUSAL_EVENT, termsChange }),
      ).not.toHaveProperty("termsChange");
  });
});
