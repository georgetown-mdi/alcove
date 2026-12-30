import fs from "node:fs";

import { describe, expect, test } from "vitest";

import { MAX_INPUT_NAME_LENGTH } from "@alcove/console-job-api/workInputName";
import { MAX_NAME_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";

import {
  MAX_IDENTITY_LENGTH,
  MAX_METADATA_COLUMNS,
  MAX_METADATA_DESCRIPTION_LENGTH,
  MAX_PEER_ID_LENGTH,
  MAX_STANDARDIZATION_STEPS,
  MAX_STANDARDIZATION_TRANSFORMATIONS,
  jobCreateIntentSchema,
} from "@alcove/console-job-api/intentSchemas";
import { JobIntentUncomposableError } from "@jobs/jobErrors";
import { JobManager } from "@jobs/jobManager";
import { buildJobHandoff } from "@jobs/handoff";
import { fetchRecurringHandoff } from "@psi/managed/recurringHandoff";
import { jobJsonResponse } from "@jobs/gate";

import { tempDataRoot } from "@alcove/testkit/scratchDirs";

import {
  STUB_CLI_PATH,
  filedropInvitationRequest,
  inviteInputDir,
  inviteStubEnv,
  testSftpServerEntry,
  validZeroSetupSftpIntent,
} from "../utils/jobFixtures";

import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

// The hand-off cap against the longest command a create can put in one, and the
// refusal of settings past the node budget of the library's compose, which a
// mint reaches before it writes a file.

/**
 * Bound for the case that composes settings at every schema maximum: a
 * synchronous walk of the widest spec the boundary admits, with no wait in it,
 * slowed by whatever else the unit suite runs on the same cores.
 */
const WIDEST_COMPOSE_TIMEOUT_MS = 60_000;

function paddedName(prefix: string, index: number): string {
  const head = `${prefix}${index}_`;
  return head + "x".repeat(MAX_NAME_LENGTH - head.length);
}

/** Metadata at the boundary's maxima: every column name and description at its
 * cap, and as many columns as the schema admits. */
function maxMetadata(): Metadata {
  return Array.from({ length: MAX_METADATA_COLUMNS }, (_unused, index) => ({
    name: paddedName("column", index),
    type: "other" as const,
    role: "identifier" as const,
    isPayload: true,
    description: "d".repeat(MAX_METADATA_DESCRIPTION_LENGTH),
  }));
}

/** Standardization at the boundary's transformation maximum, every output and
 * input at its length cap, each with `steps` steps. */
function maxStandardization(steps: number): Standardization {
  return Array.from(
    { length: MAX_STANDARDIZATION_TRANSFORMATIONS },
    (_unused, index) => ({
      output: paddedName("output", index),
      input: paddedName("input", index),
      steps: Array.from({ length: steps }, () => ({ function: "lowercase" })),
    }),
  );
}

describe("the hand-off cap", () => {
  test("the longest command a create admits reaches the client under the cap", async () => {
    const intent = validZeroSetupSftpIntent({
      identity: "\\".repeat(MAX_IDENTITY_LENGTH),
      allowedBlankColumns: Array.from({ length: MAX_METADATA_COLUMNS }, () =>
        "\\".repeat(MAX_NAME_LENGTH),
      ),
      options: {
        peerId: "p".repeat(MAX_PEER_ID_LENGTH),
        timestampInFilename: true,
      },
      inputCsv: undefined,
      inputFile: { name: "n".repeat(MAX_INPUT_NAME_LENGTH) },
    });
    expect(jobCreateIntentSchema.safeParse(intent).success).toBe(true);
    const handoff = buildJobHandoff(intent, testSftpServerEntry(), {
      credentialPasted: false,
      filedropSplit: false,
      credentials: {},
    });
    const parsed = await fetchRecurringHandoff("job-1", () =>
      Promise.resolve(jobJsonResponse(handoff)),
    );
    expect(parsed).toEqual(handoff);
  });
});

describe("settings past the compose's node budget", () => {
  test(
    "a mint of them is refused as uncomposable, writing nothing and leaving the slot free",
    async () => {
      const dataRoot = tempDataRoot("handoff-node-budget");
      const rendezvousDir = tempDataRoot("handoff-node-budget-rvz");
      const inputs = tempDataRoot("handoff-node-budget-input");
      fs.mkdirSync(dataRoot, { recursive: true });
      fs.mkdirSync(rendezvousDir, { recursive: true });
      fs.mkdirSync(inputs, { recursive: true });
      try {
        const manager = new JobManager({
          dataRoot,
          binaryPath: STUB_CLI_PATH,
          jobRendezvousDir: rendezvousDir,
          jobInputDir: inviteInputDir(() => inputs),
          childEnv: await inviteStubEnv(),
        });
        const mint = manager.mintInvitation(
          filedropInvitationRequest({
            metadata: maxMetadata(),
            standardization: maxStandardization(MAX_STANDARDIZATION_STEPS),
          }),
        );
        await expect(mint).rejects.toBeInstanceOf(JobIntentUncomposableError);
        await expect(mint).rejects.toHaveProperty(
          "detail",
          expect.stringMatching(/node count/),
        );
        expect(manager.occupiedSlotId()).toBeNull();
        expect(fs.readdirSync(dataRoot)).toEqual([]);
      } finally {
        fs.rmSync(dataRoot, { recursive: true, force: true });
        fs.rmSync(rendezvousDir, { recursive: true, force: true });
        fs.rmSync(inputs, { recursive: true, force: true });
      }
    },
    WIDEST_COMPOSE_TIMEOUT_MS,
  );
});
