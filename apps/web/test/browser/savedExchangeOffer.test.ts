/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { encodeInvitation } from "@alcove/core/config/invitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import {
  ACCEPT_AS_NEW_EXCHANGE_LABEL,
  SAVED_EXCHANGE_COMPROMISE_REASON,
  SAVED_EXCHANGE_OFFER_TITLE,
  USE_FOR_SAVED_EXCHANGE_LABEL,
} from "@exchange/savedExchangeOfferModel";
import {
  PARTNER_REINVITE_KEEPS_PIN_NOTE,
  PARTNER_REINVITE_OPEN_FILE_LABEL,
} from "@recurring/partnerReinviteModel";
import {
  clearManagedExchanges,
  createManagedExchange,
  getManagedExchange,
  recordManagedExchangeCompromiseResponse,
  recordManagedExchangeLastRun,
} from "@psi/managed/managedExchangeStore";
import { AcceptorScreen } from "@exchange/AcceptorScreen";
import { INVITATION_FILE_EMPTY } from "@exchange/invitationFile";
import { PartnerReinvite } from "@recurring/PartnerReinvite";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { failedRun } from "@psi/managed/managedRunRotate";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { acceptorTerms } from "./acceptFixtures";

import type {
  InvitationToken,
  SFTPEndpoint,
  WebRTCEndpoint,
} from "@alcove/core/config/invitation";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

vi.mock("@psi/exchangeLifecycle", async (importOriginal) =>
  (await import("./moduleMocks")).exchangeLifecycleMock(importOriginal),
);

/**
 * The accept page's offer to take a re-invitation into the saved exchange
 * its terms match, driven over the real store for an invitation on each
 * channel the offer serves, and the SFTP exchange page's fresh-invitation
 * box taking the invitation as a file.
 */

const ACCEPTED_TERMS = deriveAcceptedLinkageTerms(
  acceptorTerms,
  "Riverbend Clinic",
);
const PARTNER_PIN = `${"P".repeat(42)}A`;
const SFTP_RELAY = "wss://sftp-relay.riverbend.example.gov/sftp";
const SFTP_SERVER: SFTPConnectionConfig["server"] = {
  host: "sftp.riverbend.example.gov",
  port: 22,
  path: "/exchanges/alcove",
  username: "riverbend",
  hostKeyFingerprint: `SHA256:${"k".repeat(43)}`,
};
const WEBRTC_ENDPOINT: WebRTCEndpoint = {
  channel: "webrtc",
  host: "signaling.example.org",
  port: 443,
};
const SFTP_ENDPOINT: SFTPEndpoint = {
  channel: "sftp",
  host: SFTP_SERVER.host,
  port: SFTP_SERVER.port,
  path: SFTP_SERVER.path,
  relayUrl: SFTP_RELAY,
};

function webrtcExchange(label: string): NewManagedExchange {
  return {
    label,
    exchangeFile: composeManagedExchangeFile({
      connection: WEBRTC_ENDPOINT,
      linkageTerms: ACCEPTED_TERMS,
      signing: { mode: "certificate", partnerFingerprint: PARTNER_PIN },
    }),
    side: "acceptor",
    sharedSecret: generateSharedSecret(),
    signingIdentity: { kind: "browser", fingerprint: `${"O".repeat(42)}A` },
  };
}

function sftpExchange(label: string): NewManagedExchange {
  return {
    label,
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "sftp", server: SFTP_SERVER },
      linkageTerms: ACCEPTED_TERMS,
    }),
    side: "acceptor",
    sftpRelayUrl: SFTP_RELAY,
    sharedSecret: generateSharedSecret(),
  };
}

/** A fresh invitation from the partner on `endpoint`, with the terms the
 * saved exchanges were accepted on and no signing fingerprint. */
async function reinvitation(
  endpoint: WebRTCEndpoint | SFTPEndpoint,
): Promise<{ encoded: string; secret: string }> {
  const secret = generateSharedSecret();
  const token: InvitationToken = {
    version: endpoint.channel === "sftp" ? "2" : "1",
    linkageTerms: acceptorTerms,
    sharedSecret: secret,
    expires: new Date(Date.now() + 3600 * 1000).toISOString(),
    connectionEndpoint: endpoint,
  };
  return { encoded: await encodeInvitation(token), secret };
}

/** Answer a failed run of `id` as a possible compromise. */
async function answerCompromise(id: string): Promise<void> {
  const failedAt = Date.now() - 120_000;
  await recordManagedExchangeLastRun(
    id,
    failedRun(failedAt, "failed", "auth"),
    failedAt,
  );
  await recordManagedExchangeCompromiseResponse(id, new Date().toISOString());
}

const app = createAppMount();

beforeEach(clearManagedExchanges);

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  window.location.hash = "";
  await clearManagedExchanges();
});

function openOnAcceptPage(encoded: string): void {
  window.location.hash = encoded;
  app.render(createElement(AcceptorScreen));
}

const offerHeading = () =>
  page.getByRole("heading", { name: SAVED_EXCHANGE_OFFER_TITLE });
const useButton = () =>
  page.getByRole("button", { name: USE_FOR_SAVED_EXCHANGE_LABEL });

describe("the accept page's offer of a re-invitation to a saved exchange", () => {
  test("takes a WebRTC invitation into the exchange it matches, with the pin note before the take", async () => {
    const saved = await createManagedExchange(
      webrtcExchange("Riverbend quarterly"),
    );
    const { encoded, secret } = await reinvitation(WEBRTC_ENDPOINT);
    openOnAcceptPage(encoded);

    await expect.element(offerHeading()).toBeInTheDocument();
    await expect
      .element(page.getByText(/coordination server, and relay/))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(PARTNER_REINVITE_KEEPS_PIN_NOTE))
      .toBeInTheDocument();
    await useButton().click();

    await expect
      .element(page.getByText('Invitation used for "Riverbend quarterly"'))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", { name: "Continue: consent & your file" }),
      )
      .not.toBeInTheDocument();
    const stored = await getManagedExchange(saved.id);
    expect(stored?.sharedSecret).toBe(secret);
    expect(stored?.label).toBe("Riverbend quarterly");
    expect(stored?.exchangeFile.signing?.partnerFingerprint).toBe(PARTNER_PIN);
  });

  test("takes an SFTP invitation into the exchange it matches, which keeps its own connection", async () => {
    const webrtc = await createManagedExchange(webrtcExchange("Peer exchange"));
    const saved = await createManagedExchange(
      sftpExchange("Riverbend over SFTP"),
    );
    const { encoded, secret } = await reinvitation(SFTP_ENDPOINT);
    openOnAcceptPage(encoded);

    await expect.element(offerHeading()).toBeInTheDocument();
    await expect
      .element(page.getByText(/"Riverbend over SFTP", an exchange saved/))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(/keeps its SFTP server, folder, relay/))
      .toBeInTheDocument();
    await useButton().click();

    await expect
      .element(page.getByText('Invitation used for "Riverbend over SFTP"'))
      .toBeInTheDocument();
    const stored = await getManagedExchange(saved.id);
    expect(stored?.sharedSecret).toBe(secret);
    expect(stored?.exchangeFile.connection).toEqual({
      channel: "sftp",
      server: SFTP_SERVER,
    });
    expect(stored?.sftpRelayUrl).toBe(SFTP_RELAY);
    expect((await getManagedExchange(webrtc.id))?.sharedSecret).toBe(
      webrtc.sharedSecret,
    );
  });

  test("lists an exchange answering a possible compromise with why, and withholds the take while it is chosen", async () => {
    const answered = await createManagedExchange(
      sftpExchange("Lakeside monthly"),
    );
    await answerCompromise(answered.id);
    const open = await createManagedExchange(sftpExchange("Riverbend weekly"));
    const { encoded } = await reinvitation(SFTP_ENDPOINT);
    openOnAcceptPage(encoded);

    const riverbend = page.getByRole("radio", { name: "Riverbend weekly" });
    const lakeside = page.getByRole("radio", { name: "Lakeside monthly" });
    await expect.element(riverbend).toBeChecked();
    await expect
      .element(page.getByText(/Takes no invitation while your answer/))
      .toBeInTheDocument();
    await expect.element(useButton()).toBeEnabled();

    await lakeside.click();
    await expect.element(useButton()).toBeDisabled();
    await expect
      .element(page.getByText(SAVED_EXCHANGE_COMPROMISE_REASON))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: ACCEPT_AS_NEW_EXCHANGE_LABEL }))
      .toBeEnabled();

    expect((await getManagedExchange(answered.id))?.sharedSecret).toBe(
      answered.sharedSecret,
    );
    expect((await getManagedExchange(open.id))?.sharedSecret).toBe(
      open.sharedSecret,
    );
  });
});

describe("the SFTP exchange page's fresh-invitation box", () => {
  async function renderBox(): Promise<string> {
    const record = runnableManagedExchangeOrRefuse(
      await createManagedExchange(sftpExchange("Riverbend over SFTP")),
    );
    app.render(
      createElement(PartnerReinvite, {
        record,
        compromiseResponse: false,
        runInFlight: false,
        runHolder: undefined,
        onRunLockRefused: () => undefined,
        onRecheckRunLock: () => undefined,
        onChanged: () => undefined,
      }),
    );
    await expect
      .element(
        page.getByRole("button", { name: PARTNER_REINVITE_OPEN_FILE_LABEL }),
      )
      .toBeInTheDocument();
    return record.id;
  }

  async function chooseFile(file: File): Promise<void> {
    const input = document.querySelector('input[type="file"]');
    await userEvent.upload(page.elementLocator(input as HTMLElement), file);
  }

  test("takes the invitation from a file, as from a paste", async () => {
    const id = await renderBox();
    const { encoded, secret } = await reinvitation(SFTP_ENDPOINT);
    const link = `https://app.example.org/accept#${encoded}`;
    await chooseFile(
      new File([`${link}\n`], "invitation.txt", { type: "text/plain" }),
    );

    await expect
      .element(page.getByLabelText("Invitation link or text"))
      .toHaveValue(`${link}\n`);
    await page.getByRole("button", { name: "Use this invitation" }).click();

    await expect.element(page.getByText("Invitation used")).toBeInTheDocument();
    expect((await getManagedExchange(id))?.sharedSecret).toBe(secret);
  });

  test("refuses an empty file and leaves the field as it was", async () => {
    await renderBox();
    await chooseFile(
      new File(["\n"], "invitation.txt", { type: "text/plain" }),
    );

    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(INVITATION_FILE_EMPTY);
    await expect
      .element(page.getByLabelText("Invitation link or text"))
      .toHaveValue("");
  });
});
