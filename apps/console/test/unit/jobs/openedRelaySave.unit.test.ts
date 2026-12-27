import fs from "node:fs";
import path from "node:path";

import { afterEach, expect, test } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { jobConfigurationHandBackSchema } from "@alcove/console-job-api/intentSchemas";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { JobManager } from "@jobs/jobManager";

import {
  STUB_CLI_PATH,
  VALID_SHARED_SECRET,
  validLinkageTerms,
} from "../../utils/jobFixtures";

import type { JobOpenedRelayEdit } from "@alcove/console-job-api/signalingServer";

// A save of an opened webrtc configuration's own relays, over a file as an
// operator writes one.

const { scratchDir, cleanup } = trackScratchDirs();
const managers: Array<JobManager> = [];

afterEach(() => {
  for (const manager of managers.splice(0)) manager.shutdown();
  cleanup();
});

const URL_ONLY = "    - url: turn:old.example.org # the relay we run\n";

const ACCOUNT = `    # paid for by the county
    - url:  'turn:paid.example.org'
      username:   county-user
      credential: "@./turn-credential.txt"
`;

const REST = `  websocket_relay: wss://relay.example.org/relay   # for the hospital
  relay_registrar:
    url: https://registrar.example.org/   # with its slash
    exchange_id: q3-linkage
`;

function fileHolding(relays: string): string {
  return (
    "# agreed with the county in March\n" +
    "connection:\n" +
    "  channel: webrtc\n" +
    "  server: { host: signal.example.org }\n" +
    relays +
    stringifyYaml(snakeizeKeys({ linkageTerms: validLinkageTerms() }))
  );
}

/** Open a file naming `relays` and save `relay` into it. Answers the save, and
 * reads what the file then holds. */
async function saved(relays: string, relay: JobOpenedRelayEdit) {
  const root = scratchDir("opened-relay");
  const file = path.join(root, "alcove.yaml");
  fs.writeFileSync(file, fileHolding(relays));
  fs.writeFileSync(
    path.join(root, ".alcove.key"),
    JSON.stringify({ sharedSecret: VALID_SHARED_SECRET }),
    { mode: 0o600 },
  );
  const manager = new JobManager({
    dataRoot: root,
    binaryPath: STUB_CLI_PATH,
    jobRendezvousDir: scratchDir("rvz"),
    childEnv: {},
  });
  managers.push(manager);
  manager.openMountedConfiguration();
  const result = await manager.handBackOpenedConfiguration(
    jobConfigurationHandBackSchema.parse({ signing: { mode: "none" }, relay }),
  );
  return { result, text: fs.readFileSync(file, "utf8") };
}

test("a changed url-only entry leaves the comments and the account entry's bytes, and the answer holds no credential", async () => {
  const { result, text } = await saved(
    `  turn:\n${ACCOUNT}${URL_ONLY}${REST}`,
    { turn: { urls: ["turns:new.example.org"], removedAccounts: [] } },
  );
  expect(text).toBe(
    fileHolding(
      `  turn:\n${ACCOUNT}${URL_ONLY.replace("turn:old", "turns:new")}${REST}`,
    ),
  );
  expect(result).toMatchObject({
    kind: "saved",
    warnings: [],
    reopened: {
      document: {
        ownRelay: {
          turn: [
            { url: "turn:paid.example.org", account: true },
            { url: "turns:new.example.org" },
          ],
        },
      },
    },
  });
  expect(JSON.stringify(result)).not.toContain("county-user");
  expect(JSON.stringify(result)).not.toContain("turn-credential");
});

test("a changed exchange id leaves the registrar's address as the file spells it", async () => {
  const relays = `  turn:\n${URL_ONLY}${REST}`;
  const { result, text } = await saved(relays, {
    relayRegistrar: {
      url: "https://registrar.example.org",
      exchangeId: "q4-linkage",
    },
  });
  expect(result.kind).toBe("saved");
  expect(text).toBe(fileHolding(relays.replace("q3-linkage", "q4-linkage")));
});

test("every part is set in a file that has none, and removed again", async () => {
  const set = await saved("", {
    turn: { urls: ["turn:new.example.org"], removedAccounts: [] },
    websocket: "wss://relay.example.org/relay",
    relayRegistrar: {
      url: "https://registrar.example.org",
      exchangeId: "q3-linkage",
    },
  });
  expect(set.result).toMatchObject({
    kind: "saved",
    reopened: {
      relayRegistrarNamed: true,
      document: {
        ownRelay: {
          turn: [{ url: "turn:new.example.org" }],
          websocket: "wss://relay.example.org/relay",
          relayRegistrar: { exchangeId: "q3-linkage" },
        },
      },
    },
  });
  const removed = await saved(`  turn:\n${URL_ONLY}${REST}`, {
    turn: { urls: [], removedAccounts: [] },
    websocket: null,
    relayRegistrar: null,
  });
  expect(removed.result.kind).toBe("saved");
  expect(removed.text).toBe(fileHolding(""));
});

test("a registrar left beside only an account is refused, with nothing written", async () => {
  const relays = `  turn:\n${ACCOUNT}${URL_ONLY}${REST}`;
  const { result, text } = await saved(relays, {
    turn: { urls: [], removedAccounts: [] },
  });
  expect(result).toMatchObject({
    kind: "edit-refused",
    detail: expect.stringContaining("relay_registrar"),
  });
  expect(text).toBe(fileHolding(relays));
});

test("an account removed from a page that shows the file as it was before another tab opened it is refused, with nothing written", async () => {
  const account = (name: string) =>
    ACCOUNT.replace("paid.example.org", `${name}.example.org`);
  // The page read first and second; the console last opened second and third.
  const relays = `  turn:\n${account("second")}${account("third")}`;
  const { result, text } = await saved(relays, {
    turn: {
      urls: [],
      removedAccounts: [{ place: 0, url: "turn:first.example.org" }],
    },
  });
  expect(result).toMatchObject({
    kind: "edit-refused",
    detail: expect.stringContaining("not the ones shown"),
  });
  expect(text).toBe(fileHolding(relays));
  const removed = await saved(relays, {
    turn: {
      urls: [],
      removedAccounts: [{ place: 0, url: "turn:second.example.org" }],
    },
  });
  expect(removed.result.kind).toBe("saved");
  expect(removed.text).toBe(fileHolding(`  turn:\n${account("third")}`));
});

test("the request takes no credential beside a url", () => {
  const read = (relay: unknown) =>
    jobConfigurationHandBackSchema.safeParse({
      signing: { mode: "none" },
      relay,
    }).success;
  expect(read({ turn: { urls: ["turn:a.example.org"] } })).toBe(false);
  for (const urls of [
    ["turn:user:secret@a.example.org"],
    [{ url: "turn:a.example.org", credential: "secret" }],
  ])
    expect(read({ turn: { urls, removedAccounts: [] } })).toBe(false);
  for (const [account, taken] of [
    [{ place: 0, url: "turn:a.example.org" }, true],
    [{ place: 0, provider: "cloudflare" }, true],
    [0, false],
    [{ place: 0 }, false],
    [{ place: 0, url: "turn:user:secret@a.example.org" }, false],
    [{ place: 0, url: "turn:a.example.org", username: "user" }, false],
  ] as const)
    expect(read({ turn: { urls: [], removedAccounts: [account] } })).toBe(
      taken,
    );
});
