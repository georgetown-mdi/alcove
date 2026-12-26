import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { JobManager } from "@jobs/jobManager";
import { fetchJobRendezvous } from "@psi/jobClient/workInputClient";
import { fetchSharedSigningKeys } from "@psi/jobClient/signingIdentityClient";
import { sharedSigningKeyParagraphs } from "@console/sharedSigningKeyModel";
import { signingIdentityPath } from "@jobs/signingIdentity";
import { signingKeyInUse } from "@psi/receiptsModel";

import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { route as RendezvousRoute } from "../../src/server/routes/rendezvous";
import { route as SigningSharedRoute } from "../../src/server/routes/signing/shared";

import { STUB_CLI_PATH, validLinkageTerms } from "../utils/jobFixtures";

import type {
  JobSharedFolders,
  JobSigningIdentityLocation,
} from "@alcove/console-job-api/intentSchemas";

// The image with a folder mounted at the one ALCOVE_SIGNING_DIR names, asked
// through the console's own routes, and what the page then says.

const { scratchDir, cleanup } = trackScratchDirs();
const state = globalThis as {
  jobManagerInstance?: JobManager;
  jobRendezvousProvisioning?: unknown;
};

const FILE_NAME = "alcove-signing-identity.json";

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

/** What the page is answered, and says, before an exchange over the console's
 * `sharedFolder`, with the key at `identityLocation` on the page. */
async function warningFor(
  sharedFolder: string,
  {
    sharedFolders = "console",
    identityLocation,
    jobSecretsDir,
  }: {
    sharedFolders?: JobSharedFolders;
    identityLocation?: JobSigningIdentityLocation;
    jobSecretsDir?: string;
  } = {},
) {
  vi.stubEnv("JOB_RENDEZVOUS_DIR", sharedFolder);
  state.jobManagerInstance = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    jobRendezvousDir: sharedFolder,
    ...(jobSecretsDir !== undefined ? { jobSecretsDir } : {}),
  });
  const answer = await fetchSharedSigningKeys(
    sharedFolders,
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

/** Keep an alcove.yaml in the working folder, which it shares, naming
 * `identityFile` for its key. */
function writeConfiguration(identityFile: string): void {
  fs.writeFileSync(
    path.join(dataRoot, "alcove.yaml"),
    stringifyYaml({
      connection: { channel: "filedrop", path: dataRoot },
      linkage_terms: snakeizeKeys(validLinkageTerms()),
      signing: { mode: "certificate", identity_file: identityFile },
    }),
  );
}

describe("the warning before a shared-folder exchange", () => {
  test("is the same for the console's exchange, an opened file, and a kept one, whichever key the file names", async () => {
    fs.writeFileSync(signingIdentityPath(dataRoot), "KEY");
    fs.writeFileSync(path.join(signingFolder, FILE_NAME), "OTHER");
    const seen = [];
    for (const identityFile of [
      signingIdentityPath(dataRoot),
      path.join(signingFolder, FILE_NAME),
    ]) {
      writeConfiguration(identityFile);
      for (const sharedFolders of [
        "console",
        "configuration",
        "keptConfiguration",
      ] as const)
        seen.push(await warningFor(dataRoot, { sharedFolders }));
    }
    const [first] = seen;
    expect(first.sharedKeys).toEqual([{ place: "workingFolder" }]);
    expect(first.says).toContain(
      "holds your signing key: .alcove-signing-identity.json in your working folder.",
    );
    expect(seen).toEqual(seen.map(() => first));
  });

  test("names both files where the folder holds both, copies or not", async () => {
    const folder = path.join(dataRoot, "signing");
    fs.mkdirSync(folder);
    vi.stubEnv("ALCOVE_SIGNING_DIR", folder);
    fs.writeFileSync(signingIdentityPath(dataRoot), "KEY");
    const seen = [];
    for (const content of ["KEY", "OTHER"]) {
      fs.writeFileSync(path.join(folder, FILE_NAME), content);
      seen.push(await warningFor(dataRoot));
    }
    const [copies, different] = seen;
    expect(copies.sharedKeys).toEqual([
      { place: "workingFolder" },
      { place: "signingFolder" },
    ]);
    expect(copies.says).toContain(`${FILE_NAME} in ${folder}.`);
    expect(different).toEqual(copies);
  });

  test("names a picked secrets file that is one of those by its place", async () => {
    fs.writeFileSync(path.join(signingFolder, FILE_NAME), "KEY");
    const { sharedKeys } = await warningFor(signingFolder, {
      identityLocation: { mount: "secrets", subPath: [FILE_NAME] },
      jobSecretsDir: signingFolder,
    });
    expect(sharedKeys).toEqual([{ place: "signingFolder" }]);
  });
});
