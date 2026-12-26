import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { JobManager } from "@jobs/jobManager";
import { fetchJobRendezvous } from "@psi/jobClient/workInputClient";
import { fetchSharedSigningKeys } from "@psi/jobClient/signingIdentityClient";
import { sharedSigningKeyParagraphs } from "@console/sharedSigningKeyModel";
import { signingIdentityPath } from "@jobs/signingIdentity";
import { signingKeyInUse } from "@psi/receiptsModel";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { route as RendezvousRoute } from "../../src/server/routes/rendezvous";
import { route as SigningSharedRoute } from "../../src/server/routes/signing/shared";

import { STUB_CLI_PATH } from "../utils/jobFixtures";

import type { JobSigningIdentityLocation } from "@alcove/console-job-api/intentSchemas";

// The image with a folder mounted at the one ALCOVE_SIGNING_DIR names, asked
// through the console's own routes, and what the page then says.

const { scratchDir, cleanup } = trackScratchDirs();
const state = globalThis as {
  jobManagerInstance?: JobManager;
  jobRendezvousProvisioning?: unknown;
};

const FILE_NAME = "alcove-signing-identity.json";
const NOT_IN_USE = "This exchange does not sign with that key.";

let dataRoot: string;
let signingFolder: string;

beforeEach(() => {
  dataRoot = scratchDir("warning-data");
  signingFolder = scratchDir("warning-signing");
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  vi.stubEnv("ALCOVE_SIGNING_DIR", signingFolder);
  vi.stubEnv("JOB_DATA_ROOT", dataRoot);
  vi.stubEnv("JOB_CLI_BINARY", STUB_CLI_PATH);
});

afterEach(() => {
  state.jobManagerInstance?.shutdown();
  state.jobManagerInstance = undefined;
  state.jobRendezvousProvisioning = undefined;
  vi.unstubAllEnvs();
  cleanup();
});

const consoleRoutes: typeof fetch = async (input, init) => {
  const url = String(input);
  const request = new Request(new URL(url, "http://localhost"), {
    ...init,
    headers: { host: "localhost", "content-type": "application/json" },
  });
  const handler =
    url === "/api/jobs/signing/shared"
      ? SigningSharedRoute.handlers.POST
      : RendezvousRoute.handlers.GET;
  return (await handler?.({ request, params: {} })) as Response;
};

/** What the page is answered, and says, before an exchange over
 * `sharedFolder` that signs with the key at `identityLocation`. */
async function warningFor(
  sharedFolder: string,
  identityLocation?: JobSigningIdentityLocation,
  jobSecretsDir?: string,
) {
  vi.stubEnv("JOB_RENDEZVOUS_DIR", sharedFolder);
  state.jobManagerInstance = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    jobRendezvousDir: sharedFolder,
    ...(jobSecretsDir !== undefined ? { jobSecretsDir } : {}),
  });
  const answer = await fetchSharedSigningKeys(
    "console",
    identityLocation,
    consoleRoutes,
  );
  if (answer.kind !== "answered") throw new Error("the console did not answer");
  const report = await fetchJobRendezvous(consoleRoutes);
  return {
    sharedKeys: answer.sharedKeys,
    says: sharedSigningKeyParagraphs(
      answer.sharedKeys,
      signingKeyInUse(
        identityLocation !== undefined ? { identityLocation } : {},
        report,
      ),
    ).join(" "),
  };
}

describe("which shared key the exchange signs with", () => {
  test("a key copied to the signing folder is the one left in the shared working folder", async () => {
    fs.writeFileSync(signingIdentityPath(dataRoot), "KEY");
    fs.writeFileSync(path.join(signingFolder, FILE_NAME), "KEY");
    const { sharedKeys, says } = await warningFor(dataRoot);
    expect(sharedKeys).toEqual([{ place: "workingFolder", signs: true }]);
    expect(says).not.toContain(NOT_IN_USE);
    expect(says).toContain(
      "To replace it, move its file out of the shared folder, and move its " +
        `copy, ${FILE_NAME} in ${signingFolder}, somewhere else. Then create ` +
        "a new key.",
    );
  });

  test("a different key left in the shared working folder is not", async () => {
    fs.writeFileSync(signingIdentityPath(dataRoot), "OLD");
    fs.writeFileSync(path.join(signingFolder, FILE_NAME), "KEY");
    const { sharedKeys, says } = await warningFor(dataRoot);
    expect(sharedKeys).toEqual([{ place: "workingFolder", signs: false }]);
    expect(says).toContain(NOT_IN_USE);
    expect(says).not.toContain("new key");
  });

  test("a picked secrets file that is the signing folder's own is in use", async () => {
    fs.writeFileSync(path.join(signingFolder, FILE_NAME), "KEY");
    const { sharedKeys, says } = await warningFor(
      signingFolder,
      { mount: "secrets", subPath: [FILE_NAME] },
      signingFolder,
    );
    expect(sharedKeys).toEqual([{ place: "signingFolder", signs: true }]);
    expect(says).not.toContain(NOT_IN_USE);
    expect(says).toContain(
      "Make a new key in a folder your partner does not sync, and choose " +
        "that file.",
    );
  });

  test("a picked secrets file that is the working folder's own is in use", async () => {
    fs.writeFileSync(path.join(signingFolder, FILE_NAME), "OTHER");
    const workingKey = signingIdentityPath(dataRoot);
    fs.writeFileSync(workingKey, "KEY");
    const { sharedKeys, says } = await warningFor(
      dataRoot,
      { mount: "secrets", subPath: [path.basename(workingKey)] },
      dataRoot,
    );
    expect(sharedKeys).toEqual([{ place: "workingFolder", signs: true }]);
    expect(says).not.toContain(NOT_IN_USE);
  });
});
