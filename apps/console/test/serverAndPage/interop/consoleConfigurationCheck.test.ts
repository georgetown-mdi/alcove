import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import {
  generateSigningIdentity,
  serializeSigningIdentity,
} from "@alcove/core/records/signingIdentity";
import { cliEntry } from "@alcove/testkit/cliParty";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  RECEIPTS_DEFAULT,
  receiptsWithResolvedIdentity,
  signingIdentityDivergence,
} from "@psi/receiptsModel";

import {
  keyFileNotice,
  mountedConfigurationRead,
  runWithheldReason,
  withConfigurationCheck,
} from "@console/mountedConfiguration";
import { JobManager } from "@jobs/jobManager";
import { fetchConfigurationCheck } from "@psi/jobClient/configurationCheckClient";
import { resolveSigningFingerprint } from "@psi/jobClient/signingIdentityClient";
import { shownConfigurationProblems } from "@console/configurationCheck";

import { route as ConfigCheckRoute } from "../../../src/server/routes/config/check";
import { route as ConfigRoute } from "../../../src/server/routes/config";
import { route as FingerprintRoute } from "../../../src/server/routes/signing/fingerprint";

import type { ConfigurationCheckContext } from "@console/configurationCheck";
import type { MountedConfigurationState } from "@console/mountedConfiguration";

/**
 * What the page shows of folders the console opens, from the real `alcove
 * check`'s own answer through the console's route and the page's client.
 */

const { scratchDir, cleanup } = trackScratchDirs();
let manager: JobManager | undefined;

afterEach(async () => {
  await manager?.shutdown();
  manager = undefined;
  delete (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance;
  vi.unstubAllEnvs();
  cleanup();
});

const SHARED_SECRET = "A".repeat(43);
const USABLE_KEY = JSON.stringify({ sharedSecret: SHARED_SECRET });

/** Every file under `folder`, with its text and when it was last written. */
function filesUnder(folder: string): Array<[string, string, number]> {
  return fs
    .readdirSync(folder, { recursive: true, encoding: "utf8" })
    .sort()
    .map((name) => path.join(folder, name))
    .filter((file) => fs.statSync(file).isFile())
    .map((file) => [
      file,
      fs.readFileSync(file, "utf8"),
      fs.statSync(file).mtimeMs,
    ]);
}

/** The state of a working folder holding `document` and `key`, opened and
 * checked, once the check is seen to have changed no file there. */
async function checkedFolder(
  document: (workingFolder: string) => Record<string, unknown>,
  key: string | undefined,
  signingFolder = "",
): Promise<{ workingFolder: string; state: MountedConfigurationState }> {
  const workingFolder = scratchDir("config-check");
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  vi.stubEnv("JOB_DATA_ROOT", workingFolder);
  vi.stubEnv("XDG_CONFIG_HOME", scratchDir("config-check-account"));
  vi.stubEnv("ALCOVE_SIGNING_DIR", signingFolder);
  manager = new JobManager({ dataRoot: workingFolder, binaryPath: cliEntry });
  (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
    manager;
  const linkageTerms = getDefaultLinkageTerms("County Health");
  fs.writeFileSync(
    path.join(workingFolder, "alcove.yaml"),
    stringifyYaml(snakeizeKeys({ linkageTerms, ...document(workingFolder) })),
  );
  if (key !== undefined)
    fs.writeFileSync(path.join(workingFolder, ".alcove.key"), key, {
      mode: 0o600,
    });
  const before = filesUnder(workingFolder);
  const check = await fetchConfigurationCheck(
    new AbortController().signal,
    async (input, init) =>
      ConfigCheckRoute.handlers.GET!({
        request: new Request(new URL(String(input), "http://localhost"), {
          ...init,
          headers: { host: "localhost" },
        }),
        params: {},
      }),
  );
  expect(filesUnder(workingFolder)).toEqual(before);
  expect(check.status).toBe("checked");
  const opened = mountedConfigurationRead({
    kind: "opened",
    document: { channel: "filedrop", linkageTerms },
    carriedThrough: [],
    warnings: [],
  }).state;
  return { workingFolder, state: withConfigurationCheck(opened, check) };
}

function sharedFolderIn(workingFolder: string): Record<string, unknown> {
  const folder = path.join(workingFolder, "shared");
  fs.mkdirSync(folder);
  return { connection: { channel: "filedrop", path: folder } };
}

function shown(
  state: MountedConfigurationState,
  context: Partial<ConfigurationCheckContext> = {},
) {
  return shownConfigurationProblems(state, {
    receipts: RECEIPTS_DEFAULT,
    onReviewStep: true,
    onWindows: false,
    ...context,
  });
}

test("a folder a run can use shows no problem", async () => {
  const { state } = await checkedFolder(sharedFolderIn, USABLE_KEY);
  expect(shown(state)).toEqual([]);
  expect(runWithheldReason(state)).toBeUndefined();
});

test.each([
  ["a provider option no run uses", { readyTimeout: 5 }, []],
  [
    "a provider option of the wrong type",
    { keepaliveInterval: "often" },
    [expect.stringMatching(/^connection\.provider_options: /) as string],
  ],
])("a file with %s opens", async (_case, providerOptions, problems) => {
  const { state } = await checkedFolder((folder) => {
    const password = path.join(folder, "password.txt");
    fs.writeFileSync(password, "secret");
    return {
      connection: {
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          username: "county",
          password: `@${password}`,
        },
        options: { ignoreFilesOlderThanMs: 60_000 },
        providerOptions,
      },
    };
  }, USABLE_KEY);
  const opened = await ConfigRoute.handlers.GET!({
    request: new Request("http://localhost/api/jobs/config", {
      headers: { host: "localhost" },
    }),
    params: {},
  });
  expect(opened.status).toBe(200);
  expect(await opened.json()).toMatchObject({ present: true });
  expect(shown(state).map(({ text }) => text)).toEqual(problems);
  expect(runWithheldReason(state)).toBeUndefined();
});

test("an expired shared secret is shown with a new invitation as its remedy, and Start stays", async () => {
  const { state } = await checkedFolder(
    sharedFolderIn,
    JSON.stringify({
      sharedSecret: SHARED_SECRET,
      expires: "2020-01-01T00:00:00.000Z",
    }),
  );
  expect(shown(state)).toEqual([
    {
      text: expect.stringMatching(
        /^key_store: The shared secret in .*\.alcove\.key has expired\.$/,
      ) as string,
      remedy: expect.stringMatching(
        /^To fix, remove the expired key file and make a new shared secret/,
      ) as string,
    },
  ]);
  expect(runWithheldReason(state)).toBeUndefined();
});

test("a shared folder that is not there is shown with its path", async () => {
  const { workingFolder, state } = await checkedFolder(
    (folder) => ({
      connection: { channel: "filedrop", path: path.join(folder, "gone") },
    }),
    USABLE_KEY,
  );
  const gone = path.join(workingFolder, "gone");
  expect(shown(state)).toEqual([
    {
      text: `connection.path: There is no folder at ${gone}.`,
      remedy:
        `To fix, mount ${gone} so this process can reach it; in a ` +
        "container, mount it at that path.",
    },
  ]);
  expect(runWithheldReason(state)).toBeUndefined();
});

test("in the image, a shared folder that is not there is offered its mount point", async () => {
  const { workingFolder, state } = await checkedFolder(
    (folder) => ({
      connection: { channel: "filedrop", path: path.join(folder, "gone") },
    }),
    USABLE_KEY,
    "/run/signing",
  );
  expect(shown(state).map(({ remedy }) => remedy)).toEqual([
    `To fix, mount the folder at ${path.join(workingFolder, "gone")}, or ` +
      "mount it at /rendezvous and set connection.path to /rendezvous in " +
      "the config file.",
  ]);
});

describe("a signing key the file does not name", () => {
  const receipts = { ...RECEIPTS_DEFAULT, mode: "certificate" as const };
  const signed = (folder: string) => ({
    ...sharedFolderIn(folder),
    signing: { mode: "certificate" },
  });

  test("missing from the mounted signing folder is not the run's, except on Windows", async () => {
    const signingFolder = scratchDir("config-check-signing");
    const { state } = await checkedFolder(signed, USABLE_KEY, signingFolder);
    expect(shown(state, { receipts })).toEqual([]);
    expect(
      shown(state, { receipts, onWindows: true }).map(({ text }) => text),
    ).toEqual([
      "signing.identity_file: There is no file at " +
        `${path.join(signingFolder, "alcove-signing-identity.json")}.`,
    ]);
  });

  /** What the receipts card is told of the working folder's key. */
  const readByCard = () =>
    resolveSigningFingerprint("County Health", {}, async (input, init) =>
      FingerprintRoute.handlers.POST!({
        request: new Request(new URL(String(input), "http://localhost"), {
          ...init,
          headers: { ...init?.headers, host: "localhost" },
        }),
        params: {},
      }),
    );

  const checkedWithKey = async (key: string) => {
    const checked = await checkedFolder(
      (folder) => {
        fs.writeFileSync(
          path.join(folder, ".alcove-signing-identity.json"),
          key,
          {
            mode: 0o600,
          },
        );
        return signed(folder);
      },
      USABLE_KEY,
      path.join(scratchDir("config-check-signing"), "unmounted"),
    );
    // The check read that key, and the page leaves what it found to the card.
    const { state } = checked;
    expect(shown(state, { receipts, onWindows: true })).toHaveLength(1);
    expect(shown(state, { receipts })).toEqual([]);
    return checked;
  };

  test("malformed in the working folder, with no signing folder mounted, is reported by the receipts card", async () => {
    await checkedWithKey("not a key");
    expect(await readByCard()).toEqual({ kind: "refused" });
  });

  test("bound to another name in the working folder, with no signing folder mounted, is reported by the receipts card", async () => {
    await checkedWithKey(
      serializeSigningIdentity(
        await generateSigningIdentity("County Registrar"),
      ),
    );
    const read = await readByCard();
    if (read.kind !== "ok") throw new Error(`the card read ${read.kind}`);
    expect(
      signingIdentityDivergence(
        receiptsWithResolvedIdentity(
          receipts,
          read.fingerprint,
          read.boundIdentity,
        ),
        "County Health",
      ),
    ).toContain('Your signing key is bound to "County Registrar"');
  });
});

test("a signing key the file names that is not there is shown", async () => {
  const { workingFolder, state } = await checkedFolder(
    (folder) => ({
      ...sharedFolderIn(folder),
      signing: { mode: "certificate", identityFile: "./gone.json" },
    }),
    USABLE_KEY,
  );
  const receipts = { ...RECEIPTS_DEFAULT, mode: "certificate" as const };
  expect(shown(state, { receipts }).map(({ text }) => text)).toEqual([
    "signing.identity_file: There is no file at " +
      `${path.join(workingFolder, "gone.json")}.`,
  ]);
});

test("a key_store whose token file is not there is shown at its setting", async () => {
  const { workingFolder, state } = await checkedFolder(
    (folder) => ({
      ...sharedFolderIn(folder),
      keyStore: {
        backend: "vault",
        address: "https://vault.example.org:8200",
        path: "alcove/county",
        auth: {
          method: "kubernetes",
          role: "alcove-county",
          serviceAccountToken: `@${path.join(folder, "tokens", "token")}`,
        },
      },
    }),
    undefined,
  );
  expect(shown(state)).toEqual([
    {
      text:
        "key_store.auth.service_account_token: There is no file at " +
        `${path.join(workingFolder, "tokens", "token")}.`,
      remedy: expect.stringContaining(
        `mount ${path.join(workingFolder, "tokens")}`,
      ) as string,
    },
  ]);
  expect(keyFileNotice(state)).toBeUndefined();
});

test.each([
  ["no key file", undefined, "Your folder has no .alcove.key"],
  ["a file that is no key file", "not-a-key", "cannot be read"],
  [
    "a key file a newer Alcove wrote",
    JSON.stringify({ version: 98765, sharedSecret: SHARED_SECRET }),
    "written by a newer version of Alcove",
  ],
])("%s withholds Start", async (_case, key, title) => {
  const { state } = await checkedFolder(sharedFolderIn, key);
  expect(keyFileNotice(state)?.title).toContain(title);
  expect(runWithheldReason(state)).toBeDefined();
  expect(shown(state)).toEqual([]);
});
