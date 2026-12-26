import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { waitFor } from "@alcove/testkit/waitFor";

import { TERMS_PROPOSAL_FILE_NAME } from "@alcove/console-job-api/intentSchemas";

import { CAPTURED_STDERR_CAP } from "@jobs/capturedCliChild";
import { JobManager } from "@jobs/jobManager";
import { termsPreviewDigest } from "@jobs/pastedTermsApply";

import {
  applyConsoleTermsUpdate,
  previewConsoleTermsUpdate,
} from "@psi/jobClient/termsUpdateClient";
import {
  termsApplyWarningNotice,
  termsPreviewWarningNotice,
} from "@console/termsUpdateModel";
import { MAX_JOB_STATUS_RESPONSE_BYTES } from "@psi/jobClient/jobApiBody";
import { applyJobTermsProposal } from "@psi/jobClient/termsProposalClient";

import { tempDataRoot } from "@alcove/testkit/scratchDirs";

import { route as PastedApplyRoute } from "../../src/server/routes/config/apply-terms";
import { route as PastedPreviewRoute } from "../../src/server/routes/config/preview-terms";
import { route as RunApplyRoute } from "../../src/server/routes/$jobId/apply-terms";

import {
  STUB_CLI_PATH,
  VALID_SHARED_SECRET,
  validIntent,
  validLinkageTerms,
} from "../utils/jobFixtures";

// What `alcove terms apply` warns of while it exits 0 reaches the page on both
// apply paths, from a child's stderr through the route and the page's client to
// the notice the page shows, escaped once.

type Handler = (ctx: {
  request: Request;
  params: Record<string, string>;
}) => Promise<Response>;

/** A value a partner chose, holding a backslash and a non-ASCII character. */
const PARTNER_VALUE = "a\\b caf\u00e9";

/** {@link PARTNER_VALUE} as one escape renders it. */
const ESCAPED_ONCE = "a\\\\b caf\\xe9";

const UPDATE = "eyJraW5kIjoidGVybXMtdXBkYXRlIn0.bWFjLXRhZw";

/** The digest of the change list the stub's dry run prints by default. */
const PREVIEW_DIGEST = termsPreviewDigest(
  `${JSON.stringify({ version: 1, otherTerms: [], stated: ["linkage terms: no change"] })}\n`,
);

const WARN_PREFIX = "[2026-12-09T15:53:50.402Z] [WARN] [apply] ";

const roots: Array<string> = [];

beforeEach(() => {
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  const seeded = (globalThis as { jobManagerInstance?: JobManager })
    .jobManagerInstance;
  await seeded?.shutdown();
  (globalThis as { jobManagerInstance?: unknown }).jobManagerInstance =
    undefined;
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

/** Seed the global manager over a working folder holding an opened filedrop
 * pair. */
function seedManager(childEnv: Record<string, string>): JobManager {
  const root = tempDataRoot("terms-apply-warning");
  const rendezvous = tempDataRoot("terms-apply-warning-rvz");
  roots.push(root, rendezvous);
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(rendezvous, { recursive: true });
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
  vi.stubEnv("JOB_DATA_ROOT", root);
  const manager = new JobManager({
    dataRoot: root,
    binaryPath: STUB_CLI_PATH,
    jobRendezvousDir: rendezvous,
    childEnv,
  });
  (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
    manager;
  manager.openMountedConfiguration();
  return manager;
}

/** Answer the page's request with `route`, keeping the answer's size. */
function throughRoute(
  route: { handlers: unknown },
  params: Record<string, string>,
): { fetch: typeof fetch; answeredBytes: () => number } {
  let answered = 0;
  const handler = (route.handlers as Record<string, Handler>).POST;
  return {
    fetch: async (input, init) => {
      const response = await handler({
        request: new Request(new URL(String(input), "http://localhost"), {
          ...init,
          headers: { host: "localhost", "content-type": "application/json" },
        }),
        params,
      });
      answered = (await response.clone().arrayBuffer()).byteLength;
      return response;
    },
    answeredBytes: () => answered,
  };
}

const PATHS: Array<
  [
    string,
    (stderr: string) => Promise<{
      outcome: Parameters<typeof termsApplyWarningNotice>[0];
      answeredBytes: number;
    }>,
  ]
> = [
  [
    "a pasted update",
    async (stderr) => {
      seedManager({ STUB_APPLY_STDERR: stderr });
      const route = throughRoute(PastedApplyRoute, {});
      const outcome = await applyConsoleTermsUpdate(
        { update: UPDATE, previewDigest: PREVIEW_DIGEST },
        route.fetch,
      );
      if (outcome.kind === "unconfirmed")
        throw new Error(
          "the pasted update's apply answered unconfirmed: the page could not " +
            "tell whether the file was written",
        );
      return { outcome, answeredBytes: route.answeredBytes() };
    },
  ],
  [
    "a run's proposal",
    async (stderr) => {
      const manager = seedManager({
        STUB_APPLY_STDERR: stderr,
        STUB_EXIT_CODE: "64",
        STUB_TERMS_PROPOSAL: "proposal",
        STUB_FD3_EVENTS: JSON.stringify([
          {
            v: 1,
            type: "error",
            category: "config",
            message: "your partner's terms changed",
            termsChange: { proposalWritten: true, otherTerms: [] },
          },
        ]),
      });
      const { sharedSecret: _omitted, ...intent } = validIntent();
      const id = await manager.createJob({
        ...intent,
        mountedConfigurationOpened: true,
      });
      const record = manager.getJob(id)!;
      await waitFor(() => record.terminal !== null, {
        timeoutMs: 5000,
        message: "the child did not exit",
      });
      expect(
        fs.existsSync(
          path.join(process.env.JOB_DATA_ROOT!, TERMS_PROPOSAL_FILE_NAME),
        ),
      ).toBe(true);
      const route = throughRoute(RunApplyRoute, { jobId: id });
      const outcome = await applyJobTermsProposal(id, route.fetch);
      return { outcome, answeredBytes: route.answeredBytes() };
    },
  ],
];

describe.each(PATHS)(
  "the warning a successful apply of %s prints",
  (_, run) => {
    test("is shown escaped once, without its log prefix", async () => {
      const { outcome } = await run(
        `${WARN_PREFIX}every run will be refused: ${PARTNER_VALUE}\n`,
      );
      expect(outcome.kind).toBe("applied");
      const notice = termsApplyWarningNotice(outcome);
      expect(notice).toBe(
        "The command line warned while applying the update. The CLI wrote on " +
          `stderr: every run will be refused: ${ESCAPED_ONCE}.`,
      );
    });

    test("is still an applied change where it fills the captured stderr", async () => {
      const { outcome, answeredBytes } = await run(
        `${WARN_PREFIX}${"\u20ac".repeat(CAPTURED_STDERR_CAP)}\n`,
      );
      expect(answeredBytes).toBeGreaterThan(MAX_JOB_STATUS_RESPONSE_BYTES);
      expect(outcome.kind).toBe("applied");
      expect(termsApplyWarningNotice(outcome)).toContain("\\u20ac\\u20ac");
    });

    test("is absent where the command printed nothing", async () => {
      const { outcome } = await run("");
      expect(outcome).toStrictEqual({ kind: "applied" });
    });
  },
);

/** The list a check of an update answered, on either route that checks one. */
const CHECKS: Array<
  [
    string,
    (
      stderr: string,
    ) => Promise<Awaited<ReturnType<typeof previewConsoleTermsUpdate>>>,
  ]
> = [
  [
    "a preview",
    async (stderr) => {
      seedManager({ STUB_APPLY_STDERR: stderr });
      return previewConsoleTermsUpdate(
        { kind: "pasted", update: UPDATE },
        undefined,
        throughRoute(PastedPreviewRoute, {}).fetch,
      );
    },
  ],
  [
    "the check before an apply, whose list changed",
    async (stderr) => {
      seedManager({ STUB_APPLY_STDERR: stderr });
      const outcome = await applyConsoleTermsUpdate(
        { update: UPDATE, previewDigest: "f".repeat(64) },
        throughRoute(PastedApplyRoute, {}).fetch,
      );
      if (outcome.kind !== "preview-changed")
        throw new Error(`answered ${outcome.kind}`);
      return { ...outcome, kind: "preview" };
    },
  ],
];

describe.each(CHECKS)("the warning %s prints", (_, check) => {
  test("is shown escaped once, without its log prefix", async () => {
    const outcome = await check(
      `${WARN_PREFIX}every exchange would be refused: ${PARTNER_VALUE}\n`,
    );
    expect(termsPreviewWarningNotice(outcome)).toBe(
      "The command line warned while checking the update. The CLI wrote on " +
        `stderr: every exchange would be refused: ${ESCAPED_ONCE}.`,
    );
  });

  test("leaves the list shown where it fills the captured stderr", async () => {
    const outcome = await check(
      `${WARN_PREFIX}${"\u20ac".repeat(CAPTURED_STDERR_CAP)}\n`,
    );
    expect(outcome.kind).toBe("preview");
    expect(termsPreviewWarningNotice(outcome)).toContain("\\u20ac\\u20ac");
  });

  test("is absent where the command printed nothing", async () => {
    const outcome = await check("");
    expect(outcome.kind).toBe("preview");
    expect(termsPreviewWarningNotice(outcome)).toBeUndefined();
  });
});
