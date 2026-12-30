/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  clearManagedExchanges,
  createManagedExchange,
  getManagedExchange,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";
import { MANAGED_INPUT_FILE_NAME } from "@psi/managed/managedInputHandle";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { expectConsole } from "./expectedConsole";

import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { WebRTCEndpoint } from "@alcove/exchange-file/invitation";
import type { WebRTCExchangeLocator } from "@alcove/exchange-file/exchangeFile";

// An accepting party's attended re-run, from the Run button through the real
// driver to the dial: the dial goes to the signaling server the record saved
// from the invitation it accepted, never to this page's own server. A saved
// address no run can use holds the runs before anything is dialled: an
// accepting party is sent to its partner for a new invitation, an inviting
// party to the exchange's own server setting.

const LABEL = "Riverbend quarterly";

const dials = vi.hoisted(() => ({
  endpoints: [] as Array<unknown>,
}));

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () => {
  const mock = (await import("./moduleMocks")).rendezvousMock();
  return {
    ...mock,
    dialAsAcceptor: (_secret: string, endpoint: unknown) => {
      dials.endpoints.push(endpoint);
      return Promise.reject(new Error("no partner in this test"));
    },
  };
});

// A saved address on another deployment: nothing in it is this page's host,
// port or path.
const savedLocator: WebRTCExchangeLocator = {
  channel: "webrtc",
  host: "signaling.partner-deployment.example",
  port: 8443,
  path: "/signal/",
};

const linkageTerms = getDefaultLinkageTerms(
  "County Health Dept",
  inferMetadata(["ssn", "first_name", "last_name", "date_of_birth"], []),
);

const INPUT_CSV =
  "ssn,first_name,last_name,date_of_birth\n536221234,ADA,LOVELACE,01/01/1990\n";

async function folderWithInput(
  name: string,
): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle(name, { create: true });
  const handle = await folder.getFileHandle(MANAGED_INPUT_FILE_NAME, {
    create: true,
  });
  const writable = await handle.createWritable();
  await writable.write(INPUT_CSV);
  await writable.close();
  return folder;
}

const FOLDER_NAMES: Array<string> = [];

/** A saved host no run can use. */
const REFUSED_HOST = "partner.example@attacker.example";

async function acceptorExchange(
  folderName: string,
  overrides: Partial<NewManagedExchange> = {},
): Promise<NewManagedExchange> {
  FOLDER_NAMES.push(folderName);
  return {
    label: LABEL,
    exchangeFile: composeManagedExchangeFile({
      connection: savedLocator,
      linkageTerms,
    }),
    side: "acceptor",
    sharedSecret: generateSharedSecret(),
    workingDirectoryHandle: await folderWithInput(folderName),
    ...overrides,
  };
}

const app = createAppMount();

beforeEach(async () => {
  dials.endpoints.length = 0;
  await clearManagedExchanges();
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  await clearManagedExchanges();
  const root = await navigator.storage.getDirectory();
  for (const name of FOLDER_NAMES.splice(0))
    await root.removeEntry(name, { recursive: true }).catch(() => undefined);
});

async function pressRun(id: string): Promise<void> {
  app.render(createElement(ManagedRunSurface, { id }));
  const runButton = page.getByRole("button", { name: "Run exchange" });
  await expect.element(runButton).toBeEnabled();
  await runButton.click();
}

describe("an accepting party's re-run", () => {
  test("dials the coordination server the record saved", async () => {
    expectConsole("error", /no partner in this test/);
    const created = await createManagedExchange(
      await acceptorExchange("rerun-saved-endpoint"),
    );

    await pressRun(created.id);

    await vi.waitFor(() => expect(dials.endpoints).toHaveLength(1));
    const expected: WebRTCEndpoint = { ...savedLocator };
    expect(dials.endpoints[0]).toEqual(expected);
    expect((dials.endpoints[0] as WebRTCEndpoint).host).not.toBe(
      window.location.hostname,
    );
    await expect
      .element(
        page.getByText("The run could not be completed", { exact: true }),
      )
      .toBeInTheDocument();
  });

  test("a saved address no run can use holds the run, asking for a new invitation", async () => {
    const created = await createManagedExchange(
      await acceptorExchange("rerun-refused-endpoint", {
        exchangeFile: composeManagedExchangeFile({
          connection: { ...savedLocator, host: REFUSED_HOST },
          linkageTerms,
        }),
      }),
    );

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await expect
      .element(
        page.getByText(
          "The coordination server in your partner's invitation cannot be used",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Run exchange" }))
      .toBeDisabled();
    expect(app.container.textContent).toContain(
      "until your partner invites you again and you accept the new invitation.",
    );
    expect(dials.endpoints).toHaveLength(0);
  });
});

describe("an inviting party's record whose saved address no run can use", () => {
  test("holds the run until the server is corrected, keeping the secret", async () => {
    const exchange = await acceptorExchange("inviter-refused-endpoint", {
      side: "inviter",
      exchangeFile: composeManagedExchangeFile({
        connection: { ...savedLocator, host: REFUSED_HOST },
        linkageTerms,
      }),
    });
    const created = await createManagedExchange(exchange);

    app.render(createElement(ManagedRunSurface, { id: created.id }));
    const runButton = page.getByRole("button", { name: "Run exchange" });
    await expect
      .element(
        page.getByText(
          "The Coordination server under Connection settings cannot be used",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    await expect.element(runButton).toBeDisabled();
    expect(dials.endpoints).toHaveLength(0);

    await flushPendingUpdates();
    app.unmount();
    await updateManagedExchangeLocalFields(created.id, {
      signalingServer: { host: savedLocator.host, path: "/signal/" },
    });
    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await expect.element(runButton).toBeEnabled();
    expect((await getManagedExchange(created.id))?.sharedSecret).toBe(
      exchange.sharedSecret,
    );
  });
});
