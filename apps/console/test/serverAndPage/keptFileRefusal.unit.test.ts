import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  ConsoleInvitationMintError,
  mintConsoleInvitation,
} from "@psi/jobClient/consoleInvitationClient";
import {
  keptConfigurationRefusal,
  keptConfigurationView,
} from "@exchange/keptConfigurationSettingsModel";
import { JobManager } from "@jobs/jobManager";
import { consoleInvitationMintAlert } from "@console/consoleInvitationModel";
import { fetchWorkingFolderSettings } from "@psi/jobClient/workingFolderSettingsClient";

import {
  STUB_CLI_PATH,
  inviteInputDir,
  validLinkageTerms,
  validWebrtcInvitationRequest,
} from "../utils/jobFixtures";

import { route as ConfigValuesRoute } from "../../src/server/routes/config/values";
import { route as InvitationRoute } from "../../src/server/routes/invitation";

// What the create steps say over an alcove.yaml the console cannot read as a
// file: the failure once, then the one next step of the screen that says it.

const { scratchDir, cleanup } = trackScratchDirs();
let configPath: string;

beforeEach(() => {
  const dataRoot = scratchDir("kept-refusal");
  configPath = path.join(dataRoot, JOB_FILE_NAMES.config);
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  vi.stubEnv("JOB_DATA_ROOT", dataRoot);
  globalThis.jobManagerInstance = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    jobInputDir: inviteInputDir(scratchDir),
  });
});

afterEach(async () => {
  await globalThis.jobManagerInstance?.shutdown();
  globalThis.jobManagerInstance = undefined;
  vi.unstubAllEnvs();
  cleanup();
});

/** A fetch answering from the console's own route handlers. */
async function routeFetch(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  const url = new URL(String(input), "http://localhost");
  const route = [ConfigValuesRoute, InvitationRoute].find(
    ({ path: routePath }) => routePath === url.pathname,
  );
  const handler =
    route?.handlers[(init?.method ?? "GET") as "GET" | "POST" | "PUT"];
  if (handler === undefined) throw new Error(`no route for ${url.pathname}`);
  return handler({
    request: new Request(url, {
      ...init,
      headers: { host: "localhost", "content-type": "application/json" },
    }),
    params: {},
  });
}

/** What the review step and the mint alert say of the kept file. */
async function shown(): Promise<{ reviewStep: string; mintAlert: string }> {
  const view = keptConfigurationView(
    await fetchWorkingFolderSettings(routeFetch),
  );
  if (view?.kind !== "refused") throw new Error("the file was not refused");
  const error: unknown = await mintConsoleInvitation(
    validWebrtcInvitationRequest(),
    routeFetch,
  ).catch((thrown: unknown) => thrown);
  if (!(error instanceof ConsoleInvitationMintError)) throw error;
  const { title, message } = consoleInvitationMintAlert(error.refusal);
  expect(title).toBe("The invitation was not created");
  return { reviewStep: keptConfigurationRefusal(view), mintAlert: message };
}

const FAILURE =
  "The console could not read the alcove.yaml in your working folder.";

test.each<[string, () => void, string]>([
  [
    "over the size cap",
    () => fs.writeFileSync(configPath, "#".repeat(1_000_001)),
    "It is over 1,000,000 bytes, too large to be an exchange configuration.",
  ],
  [
    "that is a folder",
    () => fs.mkdirSync(configPath),
    "It is not a regular file that the console has permission to read.",
  ],
])(
  "a kept file %s is refused once, with one next step, on the review step and in the mint alert",
  async (_case, arrange, reason) => {
    arrange();
    expect(await shown()).toEqual({
      reviewStep: `${FAILURE} ${reason} Fix alcove.yaml, then open this step again.`,
      mintAlert: `${FAILURE} ${reason} Fix alcove.yaml, then choose Create invitation again.`,
    });
  },
);

const KEPT = {
  connection: { channel: "sftp", server: { host: "kept.example" } },
  linkage_terms: snakeizeKeys(validLinkageTerms()) as Record<string, unknown>,
};

test.each<[string, (key: string) => object]>([
  ["at the top level", (key) => ({ ...KEPT, [key]: 1 })],
  [
    "in connection.server",
    (key) => ({
      ...KEPT,
      connection: {
        ...KEPT.connection,
        server: { ...KEPT.connection.server, [key]: 1 },
      },
    }),
  ],
  [
    "in linkage_terms",
    (key) => ({ ...KEPT, linkage_terms: { ...KEPT.linkage_terms, [key]: 1 } }),
  ],
])(
  "a line break in a key %s is shown escaped, a forged cause line included",
  async (_place, keptWith) => {
    for (const [key, escaped] of [
      ["a\nb", "a\\x0ab"],
      ["a\ncaused by: b", "a\\x0acaused by:"],
    ]) {
      fs.writeFileSync(configPath, stringifyYaml(keptWith(key)));
      for (const text of Object.values(await shown())) {
        expect(text).toContain(escaped);
        expect(text).not.toContain("\n");
      }
    }
  },
);
