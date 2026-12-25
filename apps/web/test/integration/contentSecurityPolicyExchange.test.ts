import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { chromium } from "playwright";

import { CSV_WORKER_FILE_BYTE_THRESHOLD } from "@psi/workers/csvParseController";
import { NON_EMPTY_WORKER_ROW_THRESHOLD } from "@psi/workers/nonEmptyAggregate";
import { contentSecurityPolicy } from "@alcove/page-serving/securityHeaders";

import { CSP_REPORT_PATH } from "../staticHost/server.js";
import { browserDisableFeaturesSwitch } from "../../vite.config.ts";
import { serviceWorkerStringArray } from "../utils/serviceWorkerHarness";
import { startStandaloneBroker } from "../utils/standaloneBroker.ts";

import {
  ACTION_TIMEOUT_MS,
  EXCHANGE_TIMEOUT_MS,
  HYDRATION_TIMEOUT_MS,
  LOAD_TIMEOUT_MS,
  STEP_TIMEOUT_MS,
  acceptInvitation,
  chooseFile,
  createInvitation,
  startExchange,
  untilExchangeComplete,
} from "./exchangeParties.js";
import {
  getFreePort,
  hasConsoleBuild,
  hasHostedBuild,
  spawnConsoleServer,
  stopProdServer,
  waitForRoot,
} from "./prodServer.js";
import { startHostedSite } from "./deployments.js";

import type { Browser, Page } from "playwright";
import type { ChildProcess } from "node:child_process";
import type { StandaloneBroker } from "../utils/standaloneBroker.ts";
import type { StaticHost } from "../staticHost/server.js";

// The hosted production build, served with the Content-Security-Policy its
// `_headers` sends, runs a whole exchange between two browser parties in real
// Chromium, loads every route document, and starts each of its three workers,
// and the browser reports no violation of that policy from any page or worker.
// The host adds only a report endpoint to the policy. The inviter names a
// standalone broker under Connection settings, so the build's own coordination
// server is never dialled. The built console server, with its job API on,
// serves the same route documents under the same policy, read from the
// browser's console since that server takes no report endpoint. Rebuild
// (`npm run build -w apps/web`, and the console build) before re-running; CI
// always rebuilds first.

const SETUP_TIMEOUT_MS = 60_000;
// How long a violation the last step raised has to reach the report endpoint.
const REPORT_SETTLE_MS = 1_000;

const POLICY_MESSAGE = /Content[- ]Security[- ]Policy/i;

/** Every route document the build writes, a record id in place of the
 * parameter route's placeholder, and a path only the fallback answers. */
const routeDocuments = [
  ...serviceWorkerStringArray("SHELL_ROUTES").map((route) =>
    route.replace(/\/_$/, "/abc123"),
  ),
  "/not-a-route/deeper",
];

const OFF_THREAD_CSV_NAME = "off-thread.csv";

/** Write the smallest CSV that both parses off the page (one byte over
 * CSV_WORKER_FILE_BYTE_THRESHOLD) and has its coverage swept off the page
 * (over NON_EMPTY_WORKER_ROW_THRESHOLD rows), and return its path. */
function writeOffThreadCsv(dir: string): string {
  const header = "ssn,first_name,last_name,dob\n";
  const row = "123456789,Alice,Smith,1990-01-02\n";
  const rows = Math.max(
    Math.ceil(
      (CSV_WORKER_FILE_BYTE_THRESHOLD + 1 - header.length) / row.length,
    ),
    NON_EMPTY_WORKER_ROW_THRESHOLD + 1,
  );
  const path = join(dir, OFF_THREAD_CSV_NAME);
  writeFileSync(path, header + row.repeat(rows));
  return path;
}

/** Record every browser message naming the policy, from `page` and from each
 * worker it starts. */
function recordPolicyMessages(
  page: Page,
  party: string,
  messages: Array<string>,
): void {
  const keep = (where: string, text: string): void => {
    if (POLICY_MESSAGE.test(text)) messages.push(`${party} ${where}: ${text}`);
  };
  page.on("console", (message) => keep("page", message.text()));
  page.on("pageerror", (error) => keep("page", error.message));
  page.on("worker", (worker) =>
    worker.on("console", (message) => keep(worker.url(), message.text())),
  );
}

describe.skipIf(!hasHostedBuild)(
  "the hosted build under its Content-Security-Policy",
  () => {
    let host: StaticHost | undefined;
    let broker: StandaloneBroker | undefined;
    let browser: Browser | undefined;

    beforeAll(async () => {
      host = await startHostedSite({ collectCspReports: true });
      broker = await startStandaloneBroker("signaling broker setup failure:");
      browser = await chromium.launch({
        headless: true,
        args: [browserDisableFeaturesSwitch],
      });
    }, SETUP_TIMEOUT_MS);

    afterAll(async () => {
      await browser?.close();
      await broker?.stop();
      await host?.close();
    }, SETUP_TIMEOUT_MS);

    test(
      "completes an exchange with no policy violation reported",
      async () => {
        if (host === undefined || broker === undefined || browser === undefined)
          throw new Error("setup did not finish");
        const base = host.origin;
        const reportsBefore = host.cspReports.length;
        const messages: Array<string> = [];

        const document = await fetch(`${base}/exchange`);
        await document.body?.cancel();
        expect(
          document.headers.get("content-security-policy"),
          "the build serves the current policy; rebuild if this fails",
        ).toBe(`${contentSecurityPolicy}; report-uri ${CSP_REPORT_PATH}`);

        const inviterContext = await browser.newContext({
          permissions: ["clipboard-read", "clipboard-write"],
        });
        const acceptorContext = await browser.newContext();
        try {
          const inviter = await inviterContext.newPage();
          recordPolicyMessages(inviter, "inviter", messages);
          const deepLink = await createInvitation(inviter, base, broker);

          const acceptor = await acceptorContext.newPage();
          recordPolicyMessages(acceptor, "acceptor", messages);
          await acceptInvitation(acceptor, deepLink);
          await startExchange(acceptor);
          for (const party of [acceptor, inviter])
            await untilExchangeComplete(party);
          await acceptor.waitForTimeout(REPORT_SETTLE_MS);
        } catch (error) {
          // A blocked script usually ends the exchange early, so the step that
          // timed out names the violation it followed.
          throw new Error(
            `${error instanceof Error ? error.message : String(error)}\n` +
              `policy violations reported: ${JSON.stringify(
                [...host.cspReports.slice(reportsBefore), ...messages],
                null,
                2,
              )}`,
            { cause: error },
          );
        } finally {
          await inviterContext.close();
          await acceptorContext.close();
        }

        expect(host.cspReports.slice(reportsBefore)).toEqual([]);
        expect(messages).toEqual([]);
      },
      SETUP_TIMEOUT_MS + LOAD_TIMEOUT_MS * 6 + EXCHANGE_TIMEOUT_MS * 2,
    );

    test(
      "loads every route document and starts the CSV workers with no policy violation reported",
      async () => {
        if (host === undefined || browser === undefined)
          throw new Error("setup did not finish");
        const reportsBefore = host.cspReports.length;
        const messages: Array<string> = [];
        const workerUrls: Array<string> = [];
        const context = await browser.newContext();
        const tempDir = mkdtempSync(join(tmpdir(), "alcove-csp-workers-"));
        try {
          const page = await context.newPage();
          recordPolicyMessages(page, "visitor", messages);
          page.on("worker", (worker) => workerUrls.push(worker.url()));
          for (const route of routeDocuments) {
            await page.goto(`${host.origin}${route}`, {
              waitUntil: "load",
              timeout: LOAD_TIMEOUT_MS,
            });
            await page.locator("h1").first().waitFor({
              timeout: LOAD_TIMEOUT_MS,
            });
          }

          await page.goto(`${host.origin}/exchange`, {
            waitUntil: "load",
            timeout: LOAD_TIMEOUT_MS,
          });
          await chooseFile(page, "Your data file", writeOffThreadCsv(tempDir));
          await page
            .getByText(OFF_THREAD_CSV_NAME)
            .first()
            .waitFor({ timeout: LOAD_TIMEOUT_MS });
          await page
            .getByLabel("Your name")
            .fill("Worker Check", { timeout: ACTION_TIMEOUT_MS });
          await page
            .getByRole("button", { name: "Continue to matching & sharing" })
            .click({ timeout: STEP_TIMEOUT_MS });
          await vi.waitFor(
            () => {
              for (const name of [
                "csvParse.worker",
                "nonEmptyAggregate.worker",
              ])
                expect(workerUrls.some((url) => url.includes(name))).toBe(true);
            },
            { timeout: LOAD_TIMEOUT_MS, interval: 200 },
          );
          await page.waitForTimeout(REPORT_SETTLE_MS);
        } finally {
          await context.close();
          rmSync(tempDir, { recursive: true, force: true });
        }

        expect(host.cspReports.slice(reportsBefore)).toEqual([]);
        expect(messages).toEqual([]);
      },
      LOAD_TIMEOUT_MS * (routeDocuments.length * 2 + 6) + HYDRATION_TIMEOUT_MS,
    );
  },
);

describe.skipIf(!hasConsoleBuild)(
  "the console build under its Content-Security-Policy",
  () => {
    let server: ChildProcess | undefined;
    let browser: Browser | undefined;
    let origin = "";
    const jobDirs: Array<string> = [];

    beforeAll(async () => {
      for (const name of ["data", "rendezvous", "cred"])
        jobDirs.push(
          mkdtempSync(join(tmpdir(), `alcove-csp-console-${name}-`)),
        );
      const [dataRoot, rendezvousDir, credentialDir] = jobDirs;
      const port = await getFreePort();
      const { child, getLaunchError } = await spawnConsoleServer(port, {
        JOB_DATA_ROOT: dataRoot,
        JOB_RENDEZVOUS_DIR: rendezvousDir,
        JOB_SFTP_CREDENTIAL_DIR: credentialDir,
      });
      server = child;
      origin = `http://127.0.0.1:${port}`;
      await waitForRoot(`${origin}/`, child, getLaunchError);
      browser = await chromium.launch({
        headless: true,
        args: [browserDisableFeaturesSwitch],
      });
    }, SETUP_TIMEOUT_MS);

    afterAll(async () => {
      await browser?.close();
      await stopProdServer(server);
      for (const dir of jobDirs) rmSync(dir, { recursive: true, force: true });
    }, SETUP_TIMEOUT_MS);

    test(
      "loads every route document with no policy violation reported",
      async () => {
        if (browser === undefined) throw new Error("setup did not finish");
        const served = await fetch(`${origin}/exchange`);
        await served.body?.cancel();
        expect(
          served.headers.get("content-security-policy"),
          "the build serves the current policy; rebuild if this fails",
        ).toBe(contentSecurityPolicy);

        const messages: Array<string> = [];
        const context = await browser.newContext();
        // A refused eval that the page catches, such as Zod's probe, raises
        // the event and logs no console message.
        await context.addInitScript(() => {
          document.addEventListener("securitypolicyviolation", (event) => {
            console.log(
              `Content-Security-Policy violation: ${event.violatedDirective} ` +
                `${event.blockedURI} in ${event.sourceFile}`,
            );
          });
        });
        try {
          const page = await context.newPage();
          recordPolicyMessages(page, "console visitor", messages);
          for (const route of routeDocuments) {
            await page.goto(`${origin}${route}`, {
              waitUntil: "load",
              timeout: LOAD_TIMEOUT_MS,
            });
            await page.locator("h1").first().waitFor({
              timeout: LOAD_TIMEOUT_MS,
            });
          }
          await page.waitForTimeout(REPORT_SETTLE_MS);
        } finally {
          await context.close();
        }

        expect(messages).toEqual([]);
      },
      LOAD_TIMEOUT_MS * routeDocuments.length * 2,
    );
  },
);
