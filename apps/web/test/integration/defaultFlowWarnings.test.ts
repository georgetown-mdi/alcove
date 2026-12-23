import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { chromium } from "playwright";

import { cliEntry } from "@alcove/testkit/cliParty";

import { browserDisableFeaturesSwitch } from "../../vite.config.ts";
import { requireFreshCliBundle } from "../../../../scripts/lib/distFreshness.mjs";
import { startStandaloneBroker } from "../utils/standaloneBroker.ts";
import { startStaticHost } from "../staticHost/server.ts";

import {
  getFreePort,
  hasConsoleBuild,
  hasHostedBuild,
  hostedOutput,
  spawnConsoleServer,
  stopProdServer,
  waitForRoot,
} from "./prodServer.ts";
import { WarningRecorder } from "./warningDetector.ts";

import type { Browser, BrowserContext, Page } from "playwright";
import type { ChildProcess } from "node:child_process";
import type { StandaloneBroker } from "../utils/standaloneBroker.ts";
import type { StaticHost } from "../staticHost/server.ts";

// The four default flows -- invite and accept, in the hosted build and in the
// console build -- run to their result screens with the sample files and
// default settings, and none renders an element in the warning status
// (docs/STATUS_COLOURS.md) at any screen state it passes through. The hosted
// parties are two tabs of one browser, as the lobby's sample link directs; the
// console parties are two built console servers, each running the built CLI as
// its child, laid out as the first `docker run` line of docs/CONSOLE.md.

const SETUP_TIMEOUT_MS = 60_000;
// The bundle fetch, a CSV parse, the invitation mint, and a console's file
// listing.
const LOAD_TIMEOUT_MS = 60_000;
// The rendezvous, the key exchange, and a PSI round per linkage key, two
// parties on one machine; a console run also starts a CLI child per party.
const EXCHANGE_TIMEOUT_MS = 240_000;
// How long a screen state stays up before the next step, so a notice that
// renders a moment after its screen is recorded against it.
const SETTLE_MS = 1_000;
const FLOW_TIMEOUT_MS = EXCHANGE_TIMEOUT_MS + 120_000;

// The hosted build is served at a public address, so its screens see what an
// operator of the deployed app sees: on a loopback address the invitation
// link warns that it works only on this computer. The build's signaling
// address is CI's loopback ws: one (HOSTED_BUILD_COMMAND), which a page must
// be http to use, so Chromium treats this http origin as a secure context.
const PUBLIC_ORIGIN = "http://alcove-flows.example.org";

const INVITER = "inviter";
const ACCEPTOR = "acceptor";

/** One build's flows, driven once and read by both of its cases. */
interface DrivenFlows {
  recorder: WarningRecorder;
  /** The parties whose page still reported a warning element at the result
   * screen, so an empty record is a result and not a detector gone blind. */
  watched: ReadonlyArray<string>;
}

function once<T>(make: () => Promise<T>): () => Promise<T> {
  let made: Promise<T> | undefined;
  return () => (made ??= make());
}

async function settle(page: Page): Promise<void> {
  await page.waitForTimeout(SETTLE_MS);
}

function stoppedAt(party: string, state: string, error: unknown): Error {
  const reason = error instanceof Error ? error.message : String(error);
  return new Error(`the ${party}'s flow stopped at "${state}": ${reason}`, {
    cause: error,
  });
}

/** Name `state` for `party`, run `step`, and rethrow a failure naming the
 * state the flow stopped in. */
async function enter(
  recorder: WarningRecorder,
  party: string,
  page: Page,
  state: string,
  step: () => Promise<void>,
): Promise<void> {
  await recorder.at(party, page, state);
  try {
    await step();
  } catch (error) {
    throw stoppedAt(party, state, error);
  }
  await settle(page);
}

/** Start the exchange from the acceptor and wait for both result screens. */
async function completeRun(
  recorder: WarningRecorder,
  inviter: Page,
  acceptor: Page,
): Promise<DrivenFlows> {
  await recorder.at(INVITER, inviter, "exchange in progress");
  await enter(recorder, ACCEPTOR, acceptor, "exchange in progress", () =>
    acceptor
      .locator('button:has-text("Start the exchange"):enabled')
      .click({ timeout: LOAD_TIMEOUT_MS }),
  );
  const parties = [
    [ACCEPTOR, acceptor],
    [INVITER, inviter],
  ] as const;
  for (const [party, page] of parties)
    await page
      .getByRole("heading", { level: 1, name: "Exchange complete" })
      .waitFor({ timeout: EXCHANGE_TIMEOUT_MS })
      .catch((error: unknown) => {
        throw stoppedAt(party, "exchange in progress", error);
      });
  for (const [party, page] of parties)
    await recorder.at(party, page, "exchange complete");
  await settle(acceptor);
  const watched: Array<string> = [];
  for (const [party, page] of parties)
    if (await recorder.detectorReports(party, page)) watched.push(party);
  return { recorder, watched };
}

/** The case each flow is: it reached its result screen (or `flows` threw),
 * and `party` was shown no warning element on the way. */
async function expectNoWarningShown(
  flows: () => Promise<DrivenFlows>,
  party: string,
): Promise<void> {
  const { recorder, watched } = await flows();
  expect(
    recorder.shownTo(party),
    `warning elements shown to the ${party}`,
  ).toEqual([]);
  expect(watched, `the detector was live in the ${party}'s page`).toContain(
    party,
  );
}

/** Route the build's signaling address to the loopback broker. */
async function routeSignaling(
  context: BrowserContext,
  broker: StandaloneBroker,
): Promise<void> {
  await context.routeWebSocket(
    (url) =>
      url.protocol === "ws:" &&
      url.hostname === "127.0.0.1" &&
      url.port === "" &&
      url.pathname.startsWith("/api/"),
    (route) => {
      const target = new URL(route.url());
      const upstream = new WebSocket(
        `ws://127.0.0.1:${broker.port}${target.pathname}${target.search}`,
      );
      const pending: Array<string | Uint8Array<ArrayBuffer>> = [];
      upstream.onopen = () => {
        for (const message of pending.splice(0)) upstream.send(message);
      };
      upstream.onmessage = (event) =>
        route.send(
          typeof event.data === "string"
            ? event.data
            : Buffer.from(event.data as ArrayBuffer),
        );
      upstream.onclose = (event) =>
        void route
          .close(
            event.code === 1000 || event.code >= 3000
              ? { code: event.code, reason: event.reason }
              : {},
          )
          .catch(() => undefined);
      route.onMessage((received) => {
        const message =
          typeof received === "string" ? received : new Uint8Array(received);
        if (upstream.readyState === WebSocket.OPEN) upstream.send(message);
        else pending.push(message);
      });
      route.onClose(() => upstream.close());
    },
  );
}

/** Serve the static host's files at `origin` in `context`. */
async function serveAt(
  context: BrowserContext,
  origin: string,
  host: StaticHost,
): Promise<void> {
  await context.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    const response = await route.fetch({
      url: `${host.origin}${url.pathname}${url.search}`,
    });
    await route.fulfill({ response });
  });
}

/** The hosted inviter, from the start page to the invitation, returning the
 * link it copies. */
async function inviteOnHosted(
  recorder: WarningRecorder,
  inviter: Page,
  origin: string,
): Promise<string> {
  await enter(recorder, INVITER, inviter, "start page", async () => {
    await inviter.goto(`${origin}/`);
    await inviter
      .getByRole("heading", { level: 1 })
      .waitFor({ timeout: LOAD_TIMEOUT_MS });
  });
  await enter(recorder, INVITER, inviter, "your file", async () => {
    await inviter
      .getByRole("button", { name: "See how it works with example data" })
      .click();
    await inviter
      .locator('button:has-text("Continue to matching & sharing"):enabled')
      .waitFor({ timeout: LOAD_TIMEOUT_MS });
  });
  await enter(recorder, INVITER, inviter, "matching & sharing", async () => {
    await inviter
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await inviter
      .getByRole("button", { name: "Continue to review & create" })
      .waitFor();
  });
  await enter(recorder, INVITER, inviter, "review & create", async () => {
    await inviter
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await inviter
      .getByRole("button", { name: "Create the invitation" })
      .waitFor();
  });
  let link = "";
  await enter(recorder, INVITER, inviter, "invitation ready", async () => {
    await inviter
      .getByRole("button", { name: "Create the invitation" })
      .click();
    await inviter
      .getByRole("heading", { name: "Your invitation is ready" })
      .waitFor({ timeout: LOAD_TIMEOUT_MS });
    await inviter
      .getByRole("button", { name: "Copy invitation as a link" })
      .click();
    link = await inviter.evaluate(() => navigator.clipboard.readText());
  });
  return link;
}

describe.skipIf(!hasHostedBuild)("the hosted build's default flows", () => {
  let host: StaticHost | undefined;
  let broker: StandaloneBroker | undefined;
  let browser: Browser | undefined;
  const contexts: Array<BrowserContext> = [];

  beforeAll(async () => {
    host = await startStaticHost(hostedOutput);
    broker = await startStandaloneBroker("signaling broker setup failure:");
    // The headless shell ignores the secure-origin switch; full Chromium,
    // which `playwright install chromium` provisions beside it, honours it.
    browser = await chromium.launch({
      channel: "chromium",
      args: [
        browserDisableFeaturesSwitch,
        `--unsafely-treat-insecure-origin-as-secure=${PUBLIC_ORIGIN}`,
      ],
    });
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    for (const context of contexts) await context.close();
    await browser?.close();
    await broker?.stop();
    await host?.close();
  }, SETUP_TIMEOUT_MS);

  async function newContext(origin: string): Promise<BrowserContext> {
    if (host === undefined || broker === undefined || browser === undefined)
      throw new Error("setup did not finish");
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      permissions: ["clipboard-read", "clipboard-write"],
    });
    contexts.push(context);
    if (origin !== host.origin) await serveAt(context, origin, host);
    await routeSignaling(context, broker);
    return context;
  }

  const flows = once(async (): Promise<DrivenFlows> => {
    const context = await newContext(PUBLIC_ORIGIN);
    const recorder = new WarningRecorder();
    const inviter = await recorder.watch(context, INVITER);
    const link = await inviteOnHosted(recorder, inviter, PUBLIC_ORIGIN);

    const acceptor = await recorder.watch(context, ACCEPTOR);
    await enter(recorder, ACCEPTOR, acceptor, "invitation opened", async () => {
      await acceptor.goto(link);
      await acceptor
        .getByRole("button", { name: "Continue: consent & your file" })
        .waitFor({ timeout: LOAD_TIMEOUT_MS });
    });
    await enter(
      recorder,
      ACCEPTOR,
      acceptor,
      "consent & your file",
      async () => {
        await acceptor
          .getByRole("button", { name: "Continue: consent & your file" })
          .click();
        await acceptor
          .getByRole("button", { name: "Use the sample partner file" })
          .click({ timeout: LOAD_TIMEOUT_MS });
        await acceptor.getByRole("checkbox").first().check();
        await acceptor.getByLabel("Your name").fill("Sam Alvarez");
      },
    );
    await enter(
      recorder,
      ACCEPTOR,
      acceptor,
      "confirm your columns",
      async () => {
        await acceptor
          .getByRole("button", { name: "Accept and continue" })
          .click();
        await acceptor
          .getByRole("button", { name: "Start the exchange" })
          .waitFor({ timeout: LOAD_TIMEOUT_MS });
      },
    );
    return completeRun(recorder, inviter, acceptor);
  });

  test(
    "the detector reports the warning a loopback invitation link shows",
    async () => {
      if (host === undefined) throw new Error("setup did not finish");
      const context = await newContext(host.origin);
      const recorder = new WarningRecorder();
      const inviter = await recorder.watch(context, INVITER);
      await inviteOnHosted(recorder, inviter, host.origin);
      await recorder.at(INVITER, inviter, "styled elements added");
      await inviter.evaluate(() => {
        const painted = document.createElement("span");
        painted.textContent = "painted with the warning token";
        painted.style.color = "var(--app-warn)";
        const classed = document.createElement("span");
        classed.textContent = "a saved row's repeated miss";
        classed.className = "_savedRowMiss_flowcheck";
        document.querySelector("main")?.append(painted, classed);
      });
      await settle(inviter);
      await recorder.at(INVITER, inviter, "done");
      const shown = recorder.shownTo(INVITER);
      expect(shown).toContainEqual(
        expect.stringMatching(
          /^invitation ready .*: Alert "This invitation only works on this computer/,
        ),
      );
      expect(shown).toContainEqual(
        expect.stringMatching(/: span "painted with the warning token"$/),
      );
      expect(shown).toContainEqual(
        expect.stringMatching(/: savedRowMiss "a saved row's repeated miss"$/),
      );
    },
    FLOW_TIMEOUT_MS,
  );

  test(
    "invite: the sample file and default settings show no warning",
    () => expectNoWarningShown(flows, INVITER),
    FLOW_TIMEOUT_MS,
  );

  test(
    "accept: the sample partner file and default settings show no warning",
    () => expectNoWarningShown(flows, ACCEPTOR),
    FLOW_TIMEOUT_MS,
  );
});

describe.skipIf(!hasConsoleBuild)("the console build's default flows", () => {
  const children: Array<ChildProcess> = [];
  let root: string | undefined;
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;

  beforeAll(async () => {
    if (!existsSync(cliEntry))
      throw new Error(
        `the built CLI is missing at ${cliEntry}: run npm run build -w apps/cli`,
      );
    requireFreshCliBundle();
    root = mkdtempSync(join(tmpdir(), "alcove-flow-warnings-"));
    browser = await chromium.launch({ args: [browserDisableFeaturesSwitch] });
    context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      permissions: ["clipboard-read", "clipboard-write"],
    });
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    await context?.close();
    await browser?.close();
    for (const child of children) await stopProdServer(child);
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
  }, SETUP_TIMEOUT_MS);

  /** One party's console: a working folder of its own and the shared folder
   * both parties sync. */
  async function startConsole(
    name: string,
    shared: string,
  ): Promise<{ origin: string; data: string }> {
    if (root === undefined) throw new Error("setup did not finish");
    const data = join(root, `${name}-work`);
    const credentials = join(root, `${name}-credentials`);
    mkdirSync(data);
    const port = await getFreePort();
    const origin = `http://127.0.0.1:${port}`;
    const spawned = await spawnConsoleServer(port, {
      JOB_DATA_ROOT: data,
      JOB_RENDEZVOUS_DIR: shared,
      JOB_RENDEZVOUS_NAME: "agency-a-agency-b",
      JOB_CLI_BINARY: cliEntry,
      // The image's default scratch directory is under /run, which a test
      // process cannot create.
      JOB_SFTP_CREDENTIAL_DIR: credentials,
    });
    children.push(spawned.child);
    await waitForRoot(`${origin}/`, spawned.child, spawned.getLaunchError);
    return { origin, data };
  }

  /** Choose `file` from the console's working folder listing. */
  async function chooseFile(page: Page, file: string): Promise<void> {
    await page
      .getByRole("button", { name: `Select ${file}` })
      .click({ timeout: LOAD_TIMEOUT_MS });
    await page.getByRole("button", { name: "Use this file" }).click();
    await page
      .getByText("Selected", { exact: true })
      .waitFor({ timeout: LOAD_TIMEOUT_MS });
  }

  const flows = once(async (): Promise<DrivenFlows> => {
    if (root === undefined || context === undefined)
      throw new Error("setup did not finish");
    const shared = join(root, "agency-a-agency-b");
    mkdirSync(shared);
    const inviting = await startConsole(INVITER, shared);
    const accepting = await startConsole(ACCEPTOR, shared);
    const recorder = new WarningRecorder();

    const inviter = await recorder.watch(context, INVITER);
    await enter(recorder, INVITER, inviter, "start page", async () => {
      await inviter.goto(`${inviting.origin}/`);
      await inviter
        .getByRole("heading", { level: 1 })
        .waitFor({ timeout: LOAD_TIMEOUT_MS });
    });
    await enter(recorder, INVITER, inviter, "your file", async () => {
      await inviter
        .getByRole("button", { name: "See how it works with example data" })
        .click();
      await chooseFile(inviter, "alcove-sample-inviter.csv");
      const name = inviter.getByRole("textbox", {
        name: "Your name or agency",
      });
      if ((await name.inputValue()) === "") await name.fill("Dana Okafor");
    });
    await enter(recorder, INVITER, inviter, "matching & sharing", async () => {
      await inviter
        .locator('button:has-text("Continue to matching & sharing"):enabled')
        .click({ timeout: LOAD_TIMEOUT_MS });
      await inviter
        .getByRole("button", { name: "Continue to review & create" })
        .waitFor();
    });
    await enter(recorder, INVITER, inviter, "review & create", async () => {
      await inviter
        .getByRole("button", { name: "Continue to review & create" })
        .click();
      await inviter
        .getByRole("button", { name: "Run it", exact: true })
        .waitFor();
    });
    let invitation = "";
    await enter(recorder, INVITER, inviter, "invitation ready", async () => {
      await inviter
        .getByRole("button", { name: "Run it", exact: true })
        .click({ timeout: LOAD_TIMEOUT_MS });
      await inviter
        .getByRole("button", { name: "Copy invitation as text" })
        .click({ timeout: LOAD_TIMEOUT_MS });
      invitation = await inviter.evaluate(() => navigator.clipboard.readText());
    });

    // The lobby's sample link writes both sample files into the inviter's
    // working folder; the accepting operator has the partner file in theirs.
    copyFileSync(
      join(inviting.data, "alcove-sample-partner.csv"),
      join(accepting.data, "alcove-sample-partner.csv"),
    );

    const acceptor = await recorder.watch(context, ACCEPTOR);
    await enter(recorder, ACCEPTOR, acceptor, "start page", async () => {
      await acceptor.goto(`${accepting.origin}/`);
      await acceptor
        .getByRole("textbox", { name: "Have an invitation? Paste it here" })
        .fill(invitation, { timeout: LOAD_TIMEOUT_MS });
    });
    await enter(recorder, ACCEPTOR, acceptor, "invitation opened", async () => {
      await acceptor.getByRole("button", { name: "Review invitation" }).click();
      await acceptor
        .getByRole("button", { name: "Continue: consent & your file" })
        .waitFor({ timeout: LOAD_TIMEOUT_MS });
    });
    await enter(
      recorder,
      ACCEPTOR,
      acceptor,
      "consent & your file",
      async () => {
        await acceptor
          .getByRole("button", { name: "Continue: consent & your file" })
          .click();
        await chooseFile(acceptor, "alcove-sample-partner.csv");
        await acceptor.getByRole("checkbox").first().check();
        await acceptor
          .getByRole("textbox", { name: "Your name or agency" })
          .fill("Sam Alvarez");
      },
    );
    await enter(
      recorder,
      ACCEPTOR,
      acceptor,
      "confirm your columns",
      async () => {
        await acceptor
          .getByRole("button", { name: "Accept and continue" })
          .click();
        await acceptor
          .getByRole("button", { name: "Start the exchange" })
          .waitFor({ timeout: LOAD_TIMEOUT_MS });
      },
    );
    return completeRun(recorder, inviter, acceptor);
  });

  test(
    "invite: the sample file and default settings show no warning",
    () => expectNoWarningShown(flows, INVITER),
    FLOW_TIMEOUT_MS,
  );

  test(
    "accept: the sample partner file and default settings show no warning",
    () => expectNoWarningShown(flows, ACCEPTOR),
    FLOW_TIMEOUT_MS,
  );
});
