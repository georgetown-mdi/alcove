import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { waitFor } from "@alcove/testkit/waitFor";

import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import { JobManager } from "@jobs/jobManager";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { route as TrustRoute } from "../../../src/server/routes/$jobId/trust-partner-certificate";

import {
  STUB_CLI_PATH,
  VALID_SHARED_SECRET,
  validIntent,
  validLinkageTerms,
} from "../../utils/jobFixtures";

import type { JobFiledropExchangeIntent } from "@alcove/console-job-api/intentSchemas";
import type { JobRecord } from "@jobs/jobManager";

// A console run that refused a partner certificate other than the pin, and
// the step that trusts the presented one: the fingerprint the run's terminal
// event stated, never one the request carries, written as the pin in the
// working folder's alcove.yaml.

const PINNED = `${"A".repeat(42)}A`;
const PRESENTED = `${"B".repeat(42)}E`;
const NEWER = `${"C".repeat(42)}I`;

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();
const managers: Array<JobManager> = [];

beforeEach(() => {
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const manager of managers.splice(0)) await manager.shutdown();
  (globalThis as { jobManagerInstance?: unknown }).jobManagerInstance =
    undefined;
  removeScratchDirs();
});

/** The terminal event the CLI emits for a divergent refusal. */
function divergentEvent(
  partnerCertificate: unknown = {
    pinned: PINNED,
    presented: PRESENTED,
  },
) {
  return {
    v: 1,
    type: "error",
    category: "security",
    message:
      "your partner's signing certificate is not the one pinned in " +
      "signing.partner_fingerprint.",
    recoveryHint: true,
    exitCode: 76,
    partnerCertificate,
  };
}

function configText(pin: string): string {
  return stringifyYaml(
    snakeizeKeys({
      connection: { channel: "filedrop", path: "/srv/exchange" },
      linkageTerms: validLinkageTerms(),
      signing: { mode: "none", partnerFingerprint: pin },
    }),
  );
}

/** A working folder whose configuration pins `pin`, and the key beside it. */
function mountedRoot(pin = PINNED): string {
  const root = scratchDir("trust-root");
  fs.writeFileSync(path.join(root, "alcove.yaml"), configText(pin));
  fs.writeFileSync(
    path.join(root, ".alcove.key"),
    JSON.stringify({ sharedSecret: VALID_SHARED_SECRET }),
    { mode: 0o600 },
  );
  return root;
}

function managerFor(
  root: string,
  events: Array<unknown> = [divergentEvent()],
  extraEnv: Record<string, string> = {},
): JobManager {
  const manager = new JobManager({
    dataRoot: root,
    binaryPath: STUB_CLI_PATH,
    jobRendezvousDir: scratchDir("trust-rvz"),
    childEnv: {
      STUB_FD3_EVENTS: JSON.stringify(events),
      STUB_EXIT_CODE: "76",
      ...extraEnv,
    },
  });
  managers.push(manager);
  return manager;
}

function openedSignedIntent(): JobFiledropExchangeIntent {
  const { sharedSecret: _omitted, ...intent } = validIntent();
  return {
    ...intent,
    mountedConfigurationOpened: true,
    signing: { mode: "certificate" },
  };
}

async function refusedRun(
  manager: JobManager,
): Promise<{ id: string; record: JobRecord }> {
  manager.openMountedConfiguration();
  const id = await manager.createJob(openedSignedIntent());
  const record = manager.getJob(id)!;
  await waitFor(() => record.terminal !== null, {
    timeoutMs: 5000,
    message: "the child did not exit",
  });
  return { id, record };
}

describe("trusting the partner certificate a console run refused", () => {
  test("the run records both fingerprints its terminal event states", async () => {
    const manager = managerFor(mountedRoot());
    const { record } = await refusedRun(manager);
    expect(record.partnerCertificateRefusal).toEqual({
      pinned: PINNED,
      presented: PRESENTED,
      trusted: false,
    });
  });

  test("writes the recorded fingerprint into the working folder's file, keeping every other line, and the next run holds it", async () => {
    const root = mountedRoot();
    const configPath = path.join(root, "alcove.yaml");
    const commented = `# agreed with the county in March\n${configText(PINNED)}`;
    fs.writeFileSync(configPath, commented);
    const manager = managerFor(root);
    const { id, record } = await refusedRun(manager);

    expect(await manager.trustPresentedPartnerCertificate(id)).toEqual({
      kind: "trusted",
    });
    const trusted = commented.replace(PINNED, PRESENTED);
    expect(fs.readFileSync(configPath, "utf8")).toBe(trusted);
    expect(record.partnerCertificateRefusal?.trusted).toBe(true);
    // Trusted once: a second request changes nothing more.
    expect(await manager.trustPresentedPartnerCertificate(id)).toEqual({
      kind: "trusted",
    });
    expect(fs.readFileSync(configPath, "utf8")).toBe(trusted);

    // The next run runs the working folder's file in place, which the trust
    // pinned to the presented fingerprint.
    await manager.deleteJob(id);
    await waitFor(() => manager.occupiedSlotId() === null, {
      timeoutMs: 5000,
      message: "the slot was not freed",
    });
    const next = await manager.createJob(openedSignedIntent());
    expect(manager.getJob(next)!.exchangeFiles?.configPath).toBe(
      path.join(root, "alcove.yaml"),
    );
    const runConfiguration = fs.readFileSync(
      path.join(root, "alcove.yaml"),
      "utf8",
    );
    expect(runConfiguration).toContain(`partner_fingerprint: ${PRESENTED}`);
    expect(runConfiguration).not.toContain(PINNED);
  });

  test("refuses, writing nothing, once the working folder pins another fingerprint, and the opened file runs again", async () => {
    const root = mountedRoot();
    const manager = managerFor(root);
    const { id, record } = await refusedRun(manager);
    fs.writeFileSync(path.join(root, "alcove.yaml"), configText(NEWER));
    expect(await manager.trustPresentedPartnerCertificate(id)).toEqual({
      kind: "pin-changed",
    });
    expect(fs.readFileSync(path.join(root, "alcove.yaml"), "utf8")).toBe(
      configText(NEWER),
    );
    expect(record.partnerCertificateRefusal?.trusted).toBe(false);

    await manager.deleteJob(id);
    await waitFor(() => manager.occupiedSlotId() === null, {
      timeoutMs: 5000,
      message: "the slot was not freed",
    });
    const next = await manager.createJob(openedSignedIntent());
    expect(manager.getJob(next)!.exchangeFiles?.configPath).toBe(
      path.join(root, "alcove.yaml"),
    );
  });

  test.each([
    ["a third pin is set", configText(NEWER)],
    ["the pin the run was refused against is put back", configText(PINNED)],
    [
      "the pin is removed",
      configText(PINNED).replace(/^.*partner_fingerprint.*\n/m, ""),
    ],
  ])(
    "answers pin-changed, writing nothing, where %s after a trust",
    async (_label, edited) => {
      const root = mountedRoot();
      const configPath = path.join(root, "alcove.yaml");
      const manager = managerFor(root);
      const { id } = await refusedRun(manager);
      expect(await manager.trustPresentedPartnerCertificate(id)).toEqual({
        kind: "trusted",
      });
      fs.writeFileSync(configPath, edited);
      expect(await manager.trustPresentedPartnerCertificate(id)).toEqual({
        kind: "pin-changed",
      });
      expect(fs.readFileSync(configPath, "utf8")).toBe(edited);
    },
  );

  test("answers trusted, writing nothing, once the working folder already pins the presented fingerprint", async () => {
    const root = mountedRoot();
    const manager = managerFor(root);
    const { id, record } = await refusedRun(manager);
    fs.writeFileSync(path.join(root, "alcove.yaml"), configText(PRESENTED));
    expect(await manager.trustPresentedPartnerCertificate(id)).toEqual({
      kind: "trusted",
    });
    expect(record.partnerCertificateRefusal?.trusted).toBe(true);
    expect(fs.readFileSync(path.join(root, "alcove.yaml"), "utf8")).toBe(
      configText(PRESENTED),
    );
  });

  test.each([
    [
      "states no fingerprints",
      { ...divergentEvent(), partnerCertificate: undefined },
    ],
    [
      "states a malformed presented fingerprint",
      divergentEvent({ pinned: PINNED, presented: "not-a-fingerprint" }),
    ],
    [
      "states a field beside the two",
      divergentEvent({ pinned: PINNED, presented: PRESENTED, extra: NEWER }),
    ],
    [
      "states the same fingerprint twice",
      divergentEvent({ pinned: PINNED, presented: PINNED }),
    ],
  ])(
    "is unavailable to a run whose terminal event %s",
    async (_label, event) => {
      const manager = managerFor(mountedRoot(), [event]);
      const { id, record } = await refusedRun(manager);
      expect(record.partnerCertificateRefusal).toBeNull();
      expect(record.events.at(-1)!.event).not.toHaveProperty(
        "partnerCertificate",
      );
      expect(await manager.trustPresentedPartnerCertificate(id)).toEqual({
        kind: "unavailable",
      });
    },
  );

  test("answers busy, leaving the file as it was, while the run's child has not exited", async () => {
    const root = mountedRoot();
    const manager = managerFor(root, [divergentEvent()], {
      STUB_DELAY_MS: "4000",
    });
    manager.openMountedConfiguration();
    const id = await manager.createJob(openedSignedIntent());
    const record = manager.getJob(id)!;
    await waitFor(() => record.partnerCertificateRefusal !== null, {
      timeoutMs: 3000,
      message: "the refusal was not recorded",
    });
    expect(record.terminal).toBeNull();
    expect(await manager.trustPresentedPartnerCertificate(id)).toEqual({
      kind: "busy",
    });
    expect(fs.readFileSync(path.join(root, "alcove.yaml"), "utf8")).toBe(
      configText(PINNED),
    );
    expect(record.partnerCertificateRefusal?.trusted).toBe(false);
  });

  test("is unavailable for an unknown job", async () => {
    const manager = managerFor(mountedRoot());
    expect(await manager.trustPresentedPartnerCertificate("nope")).toEqual({
      kind: "unavailable",
    });
  });
});

describe("POST /api/jobs/:jobId/trust-partner-certificate", () => {
  type Handler = (ctx: {
    request: Request;
    params: Record<string, string>;
  }) => unknown;

  function seed(root: string): JobManager {
    vi.stubEnv("JOB_DATA_ROOT", root);
    const manager = managerFor(root);
    (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
      manager;
    return manager;
  }

  async function post(
    jobId: string,
    body?: string,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    const handler = (TrustRoute.handlers as Record<string, Handler>).POST;
    return (await handler({
      request: new Request(
        `http://localhost/api/jobs/${jobId}/trust-partner-certificate`,
        {
          method: "POST",
          headers: {
            host: "localhost",
            "content-type": "application/json",
            ...headers,
          },
          ...(body !== undefined ? { body } : {}),
        },
      ),
      params: { jobId },
    })) as Response;
  }

  test("trusts the recorded fingerprint whatever the request body names", async () => {
    const root = mountedRoot();
    const manager = seed(root);
    const { id } = await refusedRun(manager);
    const response = await post(
      id,
      JSON.stringify({ presented: NEWER, partnerFingerprint: NEWER }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toStrictEqual({ status: "trusted" });
    expect(fs.readFileSync(path.join(root, "alcove.yaml"), "utf8")).toBe(
      configText(PRESENTED),
    );
  });

  test("answers pin-changed where the working folder pins another fingerprint", async () => {
    const root = mountedRoot();
    const manager = seed(root);
    const { id } = await refusedRun(manager);
    fs.writeFileSync(path.join(root, "alcove.yaml"), configText(NEWER));
    const response = await post(id);
    expect(await response.json()).toStrictEqual({ status: "pin-changed" });
  });

  test("answers trusted, writing nothing, where the working folder already pins the presented fingerprint", async () => {
    const root = mountedRoot();
    const manager = seed(root);
    const { id } = await refusedRun(manager);
    fs.writeFileSync(path.join(root, "alcove.yaml"), configText(PRESENTED));
    const response = await post(id);
    expect(await response.json()).toStrictEqual({ status: "trusted" });
  });

  test("answers 404 where no divergent refusal is recorded, and 409 while the files are held", async () => {
    const root = mountedRoot();
    const manager = seed(root);
    const { id } = await refusedRun(manager);
    expect((await post("unknown-job")).status).toBe(404);
    vi.spyOn(manager, "trustPresentedPartnerCertificate").mockResolvedValue({
      kind: "busy",
    });
    expect((await post(id)).status).toBe(409);
  });

  test.each([
    ["a disallowed Host", { host: "evil.example" }],
    [
      "a cross-origin browser request",
      { origin: "http://evil.example", "sec-fetch-site": "cross-site" },
    ],
    ["a cross-site fetch with no Origin", { "sec-fetch-site": "cross-site" }],
  ])("answers 403 to %s, trusting nothing", async (_label, headers) => {
    const root = mountedRoot();
    const manager = seed(root);
    const { id } = await refusedRun(manager);
    const trust = vi.spyOn(manager, "trustPresentedPartnerCertificate");
    const response = await post(id, undefined, headers);
    expect(response.status).toBe(403);
    expect(trust).not.toHaveBeenCalled();
    expect(fs.readFileSync(path.join(root, "alcove.yaml"), "utf8")).toBe(
      configText(PINNED),
    );
  });

  test("answers 409 to a second trust while the first one writes", async () => {
    const root = mountedRoot();
    const manager = seed(root);
    const { id } = await refusedRun(manager);
    const first = manager.trustPresentedPartnerCertificate(id);
    const second = post(id);
    expect((await second).status).toBe(409);
    expect(await first).toEqual({ kind: "trusted" });
  });

  test("answers refused with why, changing nothing, where the file's pin has a YAML anchor", async () => {
    const root = mountedRoot();
    const configPath = path.join(root, "alcove.yaml");
    const anchored = configText(PINNED).replace(PINNED, `&pin ${PINNED}`);
    fs.writeFileSync(configPath, anchored);
    const manager = seed(root);
    const { id } = await refusedRun(manager);
    const response = await post(id);
    expect(await response.json()).toStrictEqual({
      status: "refused",
      detail: expect.stringContaining("anchor"),
    });
    expect(fs.readFileSync(configPath, "utf8")).toBe(anchored);
  });
});
