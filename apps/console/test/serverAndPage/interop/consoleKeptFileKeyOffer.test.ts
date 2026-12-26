import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, expect, test, vi } from "vitest";
import { parseDocument } from "yaml";

import {
  cliEntry,
  expectCliSucceeded,
  fillInFileDropConnection,
  invitationFrom,
  startCli,
} from "@alcove/testkit/cliParty";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";
import { JobManager } from "@jobs/jobManager";
import { fetchWorkingFolderSettings } from "@psi/jobClient/workingFolderSettingsClient";
import { keptConfigurationOffer } from "@exchange/partnerSignsOfferModel";
import { keptSettingGroups } from "@exchange/keptConfigurationSettingsModel";
import { reviewConsoleInvitationPaste } from "@psi/jobClient/invitationFileClient";

import { route as ConfigValuesRoute } from "../../../src/server/routes/config/values";
import { route as InvitationPasteRoute } from "../../../src/server/routes/invitation/paste";

import type { ConfigShowOutput } from "@alcove/cli-contract";

/**
 * What the console's pages show over an `alcove.yaml` kept in the working
 * folder, each through the console's route and the page's client: whether the
 * accept page offers to make the signing key, from the real `alcove`'s review
 * of the invitation and the settings of the file, and the settings the invite
 * page lists, which are those `alcove config show` lists.
 */

const CSV =
  "ssn,first_name,last_name,date_of_birth\n" +
  "111223333,bob,smith,1990-01-02\n";
const CONSOLE_IDENTITY = "Agency B, b@agency-b.example";

/** A console whose report says no shared folder holds the working folder. */
const SHARED_FOLDER_APART = {
  configured: true,
  sharesDataRoot: false,
  hasOwnSharedFolder: true,
};

const { scratchDir, cleanup } = trackScratchDirs();
let manager: JobManager | undefined;

afterEach(async () => {
  await manager?.shutdown();
  manager = undefined;
  delete (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance;
  vi.unstubAllEnvs();
  cleanup();
});

/** Run the real `alcove` in `cwd` as an operator there does. */
async function alcove(cwd: string, ...args: Array<string>) {
  const run = await startCli({ args, cwd, timeoutMs: 60_000 });
  expectCliSucceeded(run, args.join(" "));
  return run;
}

type Handler = (context: {
  request: Request;
  params: Record<string, string>;
}) => Promise<Response>;

/** A fetch answering from the console's own route handlers. */
async function routeFetch(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  const url = new URL(String(input), "http://localhost");
  const route = [ConfigValuesRoute, InvitationPasteRoute].find(
    ({ path: routePath }) => routePath === url.pathname,
  );
  if (route === undefined) throw new Error(`no route for ${url.pathname}`);
  const handlers = route.handlers as Record<string, Handler>;
  return handlers[init?.method ?? "GET"]({
    request: new Request(url, {
      ...init,
      headers: { host: "localhost", "content-type": "application/json" },
    }),
    params: {},
  });
}

/** A console on an empty working folder, which it returns. */
function startConsole(): string {
  const dataRoot = scratchDir("kept-offer-console");
  vi.stubEnv("XDG_CONFIG_HOME", scratchDir("kept-offer-config"));
  vi.stubEnv("ALCOVE_SIGNING_DIR", "");
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  vi.stubEnv("JOB_DATA_ROOT", dataRoot);
  manager = new JobManager({ dataRoot, binaryPath: cliEntry });
  (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
    manager;
  return dataRoot;
}

/** The page's offer over the `alcove.yaml` an earlier invitation to `url` left
 * in the working folder, its connection then changed by `edit`, for a fresh
 * invitation. */
async function offerOverKeptFile(
  url: string,
  edit: (workingFolder: string) => unknown,
) {
  const partnerDir = scratchDir("kept-offer-partner");
  const dataRoot = startConsole();

  fs.writeFileSync(path.join(partnerDir, "input.csv"), CSV);
  await alcove(
    partnerDir,
    "init",
    "--identity",
    "Agency A, a@agency-a.example",
    url,
    "input.csv",
  );
  const invite = async () => invitationFrom(await alcove(partnerDir, "invite"));
  const earlier = path.join(partnerDir, "invitation.txt");
  fs.writeFileSync(earlier, await invite());
  await alcove(
    dataRoot,
    "accept",
    "--consent-to-terms",
    "--no-run",
    "--identity",
    CONSOLE_IDENTITY,
    `@${earlier}`,
  );
  await edit(dataRoot);
  fs.rmSync(path.join(partnerDir, JOB_FILE_NAMES.key));

  const review = await reviewConsoleInvitationPaste(await invite(), routeFetch);
  if (review.kind !== "held" || review.keptConfiguration === undefined)
    throw new Error(`no kept configuration: ${JSON.stringify(review)}`);
  return {
    keptSettings: review.keptConfiguration.keptSettings.map(
      ({ setting }) => setting,
    ),
    offer: keptConfigurationOffer(
      review.keptConfiguration,
      await fetchWorkingFolderSettings(routeFetch),
      SHARED_FOLDER_APART,
      review.review.connectionEndpoint?.channel === "filedrop",
    ),
  };
}

const CHECK_FOLDER = /not a folder you share with your partner/;

test("a kept file whose shared folder is the working folder is offered the key beside the line to check the folder", async () => {
  const { offer } = await offerOverKeptFile(
    pathToFileURL(scratchDir("kept-offer-drop")).href,
    (workingFolder) =>
      fillInFileDropConnection({
        configPath: path.join(workingFolder, JOB_FILE_NAMES.config),
        dropDir: workingFolder,
        pollIntervalMs: 1000,
        peerTimeoutMs: 60_000,
      }),
  );
  expect(offer.makesKeyFor).toBe(CONSOLE_IDENTITY);
  expect(offer.lines.join(" ")).toMatch(CHECK_FOLDER);
});

test("a kept SFTP file with a remote folder of its own is offered the key", async () => {
  const { keptSettings, offer } = await offerOverKeptFile(
    "sftp://partner.sftp.test/drop",
    (workingFolder) =>
      alcove(
        workingFolder,
        "config",
        "set",
        "connection.server.path=/elsewhere",
      ),
  );
  expect(keptSettings).toEqual(["folder"]);
  expect(offer.makesKeyFor).toBe(CONSOLE_IDENTITY);
  expect(offer.lines.join(" ")).not.toMatch(CHECK_FOLDER);
});

test("no setting of a kept file's provision block with mode create is listed with a problem", async () => {
  const dataRoot = startConsole();
  fs.writeFileSync(path.join(dataRoot, "input.csv"), CSV);
  await alcove(
    dataRoot,
    "init",
    "--identity",
    CONSOLE_IDENTITY,
    "sftp://kept.sftp.test/drop",
    "input.csv",
  );
  const configPath = path.join(dataRoot, JOB_FILE_NAMES.config);
  const document = parseDocument(fs.readFileSync(configPath, "utf8"));
  document.setIn(["connection", "server"], {
    host: "kept.sftp.test",
    username: "linkage",
    provision: {
      mode: "create",
      host: "api.kept.test",
      auth: { bearer: "@absent.token" },
    },
  });
  fs.writeFileSync(configPath, document.toString());

  const answer = await fetchWorkingFolderSettings(routeFetch);
  if (answer.kind !== "shown") throw new Error(`not shown: ${answer.kind}`);
  const { output } = await alcove(dataRoot, "config", "show", "--json");
  const printed = output.split("\n").find((line) => line.startsWith("{"));
  expect(answer.settings).toEqual(
    (JSON.parse(printed ?? "") as ConfigShowOutput).settings,
  );
  const provisionRows = keptSettingGroups(answer.settings).connection.filter(
    ({ key }) => key.startsWith("connection.server.provision."),
  );
  expect(provisionRows).toEqual(
    [
      ["mode", "create"],
      ["host", "api.kept.test"],
      ["auth.bearer", "present (value not shown)"],
    ].map(([key, value]) => ({
      key: `connection.server.provision.${key}`,
      value,
      problems: [],
    })),
  );
});
