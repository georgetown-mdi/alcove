/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, expect, inject, test, vi } from "vitest";

import Peer from "peerjs";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { releasableTermsRotation } from "@alcove/core/protocolSetup";
import { runExchange } from "@alcove/core/exchange";

import {
  clearManagedExchanges,
  createManagedExchange,
  getManagedExchange,
} from "@psi/managed/managedExchangeStore";
import { MANAGED_INPUT_FILE_NAME } from "@psi/managed/managedInputHandle";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { authenticateExchange } from "@psi/authenticateExchange";
import { boundPeerSignaling } from "@psi/transport/signalingBounds";
import { browserPsiEngineFactory } from "@psi/workers/psiCryptoWorkerClient";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { dateTimeLabel } from "@psi/formatting";
import { listenAsInviter } from "@psi/transport/rendezvous";
import { loadWebPsiEngine } from "@psi/webPsiEngine";
import { managedExchangeLockName } from "@psi/managed/managedExchangeLock";
import { openPeerMessageConnection } from "@psi/transport/peerMessageConnection";
import { prepareManagedRerunExchange } from "@psi/managed/managedPreparedExchange";
import { readDisclosureAccounting } from "@psi/disclosureAccountingStore";
import { readUnfiledDisclosures } from "@psi/unfiledDisclosureStore";
import { runManagedExchangeInBrowser } from "@psi/managed/managedRunDriver";
import { runMayHaveSentNotice } from "@psi/runWarnings";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";
import { unfiledExchangeFlagged } from "@psi/unfiledDisclosureFlag";
import { waitForIncomingConnection } from "@psi/transport/waitForConnection";

import { canReachServer } from "../utils/pspiFixtures.js";

import { createAppMount, flushPendingUpdates } from "./renderApp";

import type * as ManagedRunDriverModule from "@psi/managed/managedRunDriver";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { WebRTCEndpoint } from "@alcove/core/config/invitation";

/**
 * A recurring exchange whose tab closes once its payload has left, in real
 * Chromium over the standalone broker: the run holds a tab of its own, and its
 * partner, in this page, reads the payload before the tab closes. No path of
 * the run executes past that, so what this browser holds is what the run stored
 * before it sent (docs/spec/EXCHANGE_RECORD.md, "A run that is killed").
 */

// The run's tab loads none of this: the driver imports no router.
vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

const brokerPort = inject("signalingBrokerPort") ?? 0;
const brokerHost = "127.0.0.1";
const hostString = `http://${brokerHost}:${String(brokerPort)}`;

const endpoint: WebRTCEndpoint = {
  channel: "webrtc",
  host: brokerHost,
  port: brokerPort,
  path: "/api/",
};

const terms = getDefaultLinkageTerms(
  "County Health Dept",
  inferMetadata(["ssn", "first_name", "last_name", "date_of_birth"], []),
);

const INPUT_CSV =
  "ssn,first_name,last_name,date_of_birth\n123456789,ADA,LOVELACE,01/01/1990\n";
const FOLDER_NAME = "closed-tab-acceptor";

const app = createAppMount();
const peers: Array<Peer> = [];
const connections: Array<MessageConnection> = [];
const tabs: Array<Window> = [];

beforeEach(async () => {
  await clearManagedExchanges();
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  for (const tab of tabs.splice(0)) tab.close();
  for (const connection of connections.splice(0))
    void connection.close().catch(() => undefined);
  for (const peer of peers.splice(0)) peer.destroy();
  await clearManagedExchanges();
  const root = await navigator.storage.getDirectory();
  await root
    .removeEntry(FOLDER_NAME, { recursive: true })
    .catch(() => undefined);
});

async function savedExchange(
  sharedSecret: string,
): Promise<ManagedExchangeRecord> {
  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle(FOLDER_NAME, { create: true });
  const file = await folder.getFileHandle(MANAGED_INPUT_FILE_NAME, {
    create: true,
  });
  const writable = await file.createWritable();
  await writable.write(INPUT_CSV);
  await writable.close();
  return createManagedExchange({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: endpoint,
      linkageTerms: terms,
    }),
    side: "acceptor",
    sharedSecret,
    workingDirectoryHandle: folder,
  });
}

/** The driver's config for an attended run of `record`, less its signal. */
function runConfig(record: ManagedExchangeRecord) {
  const directory = record.workingDirectoryHandle;
  if (directory === undefined) throw new Error("the exchange has no folder");
  return {
    record: runnableManagedExchangeOrRefuse(record),
    source: { kind: "folder", directory, attendance: "attended" },
    urls: { create: () => "blob:results", revoke: () => undefined },
  } as const;
}

/**
 * Run `record` through the managed driver's entry point in a tab of its own:
 * a top-level browsing context of this origin that loads the app's modules
 * afresh. Its peer connections name no ICE server, so no STUN server is
 * contacted: a loopback host candidate connects the two parties.
 */
async function runInItsOwnTab(
  record: ManagedExchangeRecord,
): Promise<{ tab: Window; running: Promise<unknown> }> {
  const driverUrl = new URL(
    "../../src/psi/managed/managedRunDriver.ts",
    import.meta.url,
  ).href;
  const tab = window.open(driverUrl) as
    (Window & typeof globalThis & { eval: (source: string) => unknown }) | null;
  if (tab === null) throw new Error("the browser opened no second tab");
  tabs.push(tab);
  await vi.waitFor(() => {
    expect(tab.location.href).toBe(driverUrl);
    expect(tab.document.readyState).toBe("complete");
  });
  const DirectConnection = tab.RTCPeerConnection;
  Object.assign(tab, {
    RTCPeerConnection: class extends DirectConnection {
      constructor(configuration?: RTCConfiguration) {
        super({ ...configuration, iceServers: [] });
      }
    },
    // What the dev server's transform wraps each dynamic import in.
    __vitest_browser_runner__: {
      wrapDynamicImport: (load: () => Promise<unknown>) => load(),
    },
  });
  const driver = (await tab.eval(
    `import(${JSON.stringify(driverUrl)})`,
  )) as typeof ManagedRunDriverModule;
  const running = driver.runManagedExchangeInBrowser({
    ...runConfig(record),
    signal: new tab.AbortController().signal,
  });
  // A closed tab settles nothing; a test that needs the outcome awaits it.
  running.catch(() => undefined);
  return { tab, running };
}

/**
 * The partner, in this page: a party of the same exchange that resolves once
 * it has read the whole payload the other tab sent. It then sends its own, or
 * holds, so that the other tab's run stays past its send.
 */
async function partnerThatReadsThePayload(
  sharedSecret: string,
  then: "answers" | "holds",
): Promise<void> {
  const peer = await listenAsInviter(sharedSecret, endpoint, {
    peerFactory: (id, options) => {
      const built = boundPeerSignaling(
        new Peer(id, {
          ...options,
          config: { ...options.config, iceServers: [] },
        }),
      );
      peers.push(built);
      return built;
    },
  });
  const connection = await openPeerMessageConnection(
    await waitForIncomingConnection(peer),
  );
  connections.push(connection);
  const auth = await authenticateExchange(
    connection,
    "responder",
    sharedSecret,
  );
  const prepared = prepareManagedRerunExchange(
    composeManagedExchangeFile({ connection: endpoint, linkageTerms: terms }),
    [
      {
        ssn: "123456789",
        first_name: "ADA",
        last_name: "LOVELACE",
        date_of_birth: "01/01/1990",
      },
    ],
    ["ssn", "first_name", "last_name", "date_of_birth"],
  );
  const psiLibrary = await loadWebPsiEngine();
  await new Promise<void>((resolve, reject) => {
    runExchange(auth.connection, "responder", prepared, {
      psiLibrary,
      psiEngineFactory: browserPsiEngineFactory(),
      rotation: releasableTermsRotation({
        inputs: auth.nextSecretInputs,
        store: () => undefined,
      }),
      // The responder reads the partner's payload before it sends its own.
      beforePayloadSend: () => {
        resolve();
        return then === "holds"
          ? new Promise<void>(() => undefined)
          : undefined;
      },
    }).catch(reject);
  });
}

/** What this browser holds of the exchange's runs, read as a later visit
 * reads it. */
async function heldAfterwards(id: string) {
  const record = await getManagedExchange(id);
  return {
    lastRun: record?.lastRun,
    rotationInFlightSince: record?.rotationInFlightSince,
    accounting: (await readDisclosureAccounting(id)).kind,
    unfiled: await readUnfiledDisclosures(id),
    flagged: unfiledExchangeFlagged(id),
  };
}

test(
  "a tab closed after its payload left says so to the next visit and the next run",
  { timeout: 120_000 },
  async (ctx) => {
    if (!(await canReachServer(hostString)))
      return ctx.skip(
        `PeerJS coordination server at ${hostString} unreachable`,
      );
    const sharedSecret = generateSharedSecret();
    const record = await savedExchange(sharedSecret);
    const startedAt = Date.now();
    const partner = partnerThatReadsThePayload(sharedSecret, "holds");
    const { tab } = await runInItsOwnTab(record);
    await partner;

    tab.close();
    await vi.waitFor(async () => {
      const { held = [] } = await navigator.locks.query();
      expect(held.map((lock) => lock.name)).not.toContain(
        managedExchangeLockName(record.id),
      );
    });

    const held = await heldAfterwards(record.id);
    expect(held).toEqual({
      lastRun: undefined,
      rotationInFlightSince: undefined,
      accounting: "none",
      unfiled: {
        kind: "unfiled",
        disclosures: [{ at: expect.any(String), mayHaveSent: true }],
      },
      flagged: false,
    });
    const at =
      held.unfiled.kind === "unfiled" ? held.unfiled.disclosures[0].at : "";
    expect(Date.parse(at)).toBeGreaterThanOrEqual(startedAt);
    expect(Date.parse(at)).toBeLessThanOrEqual(Date.now());

    app.render(createElement(ManagedRunSurface, { id: record.id }));
    await expect
      .element(
        page.getByText("A run that did not finish may have sent your columns"),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText(dateTimeLabel(new Date(at)), { exact: true }))
      .toBeInTheDocument();

    const stored = await getManagedExchange(record.id);
    if (stored === undefined) throw new Error("the exchange is gone");
    const notices: Array<string> = [];
    const nextRun = new AbortController();
    await runManagedExchangeInBrowser({
      ...runConfig(stored),
      signal: nextRun.signal,
      // Raised before any contact, so stopping here dials nobody.
      onWarning: (message) => {
        notices.push(message);
        nextRun.abort();
      },
    }).catch(() => undefined);
    expect(notices).toEqual([runMayHaveSentNotice(at)]);
  },
);

test(
  "a run that ends in its tab leaves its record and no note",
  { timeout: 120_000 },
  async (ctx) => {
    if (!(await canReachServer(hostString)))
      return ctx.skip(
        `PeerJS coordination server at ${hostString} unreachable`,
      );
    const sharedSecret = generateSharedSecret();
    const record = await savedExchange(sharedSecret);
    const partner = partnerThatReadsThePayload(sharedSecret, "answers");
    const { running } = await runInItsOwnTab(record);
    await partner;
    await running;

    expect(await heldAfterwards(record.id)).toMatchObject({
      lastRun: { outcome: "succeeded" },
      accounting: "accounting",
      unfiled: { kind: "none" },
      flagged: false,
    });
  },
);
