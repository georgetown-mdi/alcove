/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import {
  ACCEPT_AS_NEW_EXCHANGE_LABEL,
  SAVED_EXCHANGE_OFFER_TITLE,
  USE_FOR_SAVED_EXCHANGE_LABEL,
} from "@web/savedExchangeOfferModel";
import {
  PARTNER_REINVITE_KEEPS_PIN_NOTE,
  PARTNER_REINVITE_OPEN_FILE_LABEL,
  PARTNER_REINVITE_SIGNING_CHANGE_CONFIRM,
} from "@recurring/partnerReinviteModel";
import {
  clearManagedExchanges,
  createManagedExchange,
  getManagedExchange,
  recordManagedExchangeLastRun,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";
import {
  createSigningIdentity,
  deleteSigningIdentity,
  listSigningIdentities,
} from "@psi/signingIdentityStore";
import { ACCEPTED_INVITATION_STORAGE_KEY } from "@exchange/acceptedInvitation";
import { INVITATION_FILE_EMPTY } from "@exchange/invitationFile";
import { ManagedReceiptSetting } from "@recurring/ManagedReceiptSetting";
import { PARTNER_SIGNS } from "@alcove/consent/partnerSigns";
import { PartnerReinvite } from "@recurring/PartnerReinvite";
import { WebAcceptorScreen } from "@web/WebAcceptorScreen";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { failedRun } from "@psi/managed/managedRunRotate";
import { loadManagedSigner } from "@psi/managed/managedSigningIdentity";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { acceptorTerms } from "./acceptFixtures";
import { openDisclosure } from "./collapsePanels";

import type {
  InvitationToken,
  SFTPEndpoint,
  WebRTCEndpoint,
} from "@alcove/exchange-file/invitation";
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

function webrtcUnsigned(label: string): NewManagedExchange {
  const { signingIdentity: _signs, ...rest } = webrtcExchange(label);
  return {
    ...rest,
    exchangeFile: composeManagedExchangeFile({
      connection: WEBRTC_ENDPOINT,
      linkageTerms: ACCEPTED_TERMS,
    }),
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
 * saved exchanges were accepted on and the partner's signing fingerprint where
 * it signs. */
async function reinvitation(
  endpoint: WebRTCEndpoint | SFTPEndpoint,
  inviterSigningFingerprint?: string,
): Promise<{ encoded: string; secret: string }> {
  const secret = generateSharedSecret();
  const token: InvitationToken = {
    version: endpoint.channel === "sftp" ? "2" : "1",
    linkageTerms: acceptorTerms,
    sharedSecret: secret,
    expires: new Date(Date.now() + 3600 * 1000).toISOString(),
    connectionEndpoint: endpoint,
    ...(inviterSigningFingerprint !== undefined
      ? { inviterSigningFingerprint }
      : {}),
  };
  return { encoded: await encodeInvitation(token), secret };
}

const app = createAppMount();

async function clearIdentities(): Promise<void> {
  for (const entry of await listSigningIdentities())
    await deleteSigningIdentity(
      entry.kind === "usable" ? entry.identity.fingerprint : entry.storedUnder,
    );
}

beforeEach(async () => {
  await clearManagedExchanges();
  await clearIdentities();
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  window.location.hash = "";
  await clearManagedExchanges();
  await clearIdentities();
});

function openOnAcceptPage(encoded: string): void {
  window.location.hash = encoded;
  app.render(createElement(WebAcceptorScreen));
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
    expect(document.activeElement).not.toBe(document.body);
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

  test("takes the invitation into an exchange answered as a suspected compromise", async () => {
    const saved = await createManagedExchange(sftpExchange("Lakeside monthly"));
    const failedAt = Date.now() - 120_000;
    await recordManagedExchangeLastRun(
      saved.id,
      failedRun(failedAt, "failed", "auth"),
      failedAt,
    );
    await updateManagedExchangeLocalFields(saved.id, { schedule: null });
    const { encoded, secret } = await reinvitation(SFTP_ENDPOINT);
    openOnAcceptPage(encoded);

    await expect.element(offerHeading()).toBeInTheDocument();
    await useButton().click();
    await expect
      .element(page.getByText('Invitation used for "Lakeside monthly"'))
      .toBeInTheDocument();
    expect((await getManagedExchange(saved.id))?.sharedSecret).toBe(secret);
  });

  test("a take that ends after a newer invitation is opened leaves the newer one kept", async () => {
    const saved = await createManagedExchange(webrtcExchange("Riverbend"));
    const { encoded, secret } = await reinvitation(WEBRTC_ENDPOINT);
    openOnAcceptPage(encoded);
    await expect.element(offerHeading()).toBeInTheDocument();

    let endTake: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      endTake = resolve;
    });
    const locks = navigator.locks;
    const request = locks.request.bind(locks) as (
      ...args: Array<unknown>
    ) => Promise<unknown>;
    let ended: Promise<unknown> | undefined;
    const spy = vi
      .spyOn(locks, "request")
      .mockImplementation((...args: Array<unknown>) => {
        ended = request(...args).then(async (result) => {
          await held;
          return result;
        });
        return ended;
      });
    try {
      await useButton().click();
      await expect
        .poll(async () => (await getManagedExchange(saved.id))?.sharedSecret)
        .toBe(secret);
      const newer = (await reinvitation(SFTP_ENDPOINT)).encoded;
      window.location.hash = newer;
      await expect.element(offerHeading()).not.toBeInTheDocument();
      await expect
        .element(
          page.getByRole("button", { name: "Continue: consent & your file" }),
        )
        .toBeEnabled();
      endTake?.();
      await ended;
      await flushPendingUpdates();
      expect(sessionStorage.getItem(ACCEPTED_INVITATION_STORAGE_KEY)).toBe(
        newer,
      );
    } finally {
      endTake?.();
      spy.mockRestore();
    }
  });
});

const CHOOSE_ANOTHER_KEY =
  "To sign with another key, choose it under Signed receipt in this " +
  "exchange's own settings first, then open the invitation again.";

const CHOOSE_ANOTHER_KEY_ON_THIS_PAGE =
  "To sign with another key, choose it under Signed receipt on this page and " +
  "save it before you use the invitation.";

describe("the offer of an invitation from a partner who signs", () => {
  const signCheckbox = () =>
    page.getByRole("checkbox", { name: "Sign a receipt" });
  const continueButton = () =>
    page.getByRole("button", { name: "Continue: consent & your file" });

  test.each([
    ["a yes makes a key where there is none", false],
    ["a key already there is named with no tick", true],
  ])("%s, and the saved exchange then signs", async (_name, held) => {
    const earlier = held
      ? (await createSigningIdentity("Riverbend Clinic")).identity
      : undefined;
    const saved = await createManagedExchange(sftpExchange("Riverbend"));
    const { encoded, secret } = await reinvitation(SFTP_ENDPOINT, PARTNER_PIN);
    openOnAcceptPage(encoded);

    await expect.element(offerHeading()).toBeInTheDocument();
    await expect.element(page.getByText(PARTNER_SIGNS)).toBeInTheDocument();
    await expect.element(continueButton()).toBeDisabled();
    expect(await listSigningIdentities()).toHaveLength(held ? 1 : 0);
    if (earlier === undefined) {
      await expect.element(useButton()).toBeDisabled();
      await signCheckbox().click();
    } else {
      await expect
        .element(page.getByText(earlier.fingerprint))
        .toBeInTheDocument();
      await expect
        .element(page.getByText(CHOOSE_ANOTHER_KEY))
        .toBeInTheDocument();
      expect(signCheckbox().query()).toBeNull();
    }
    await expect.element(useButton()).toBeEnabled();
    await useButton().click();
    await expect
      .element(page.getByText('Invitation used for "Riverbend"'))
      .toBeInTheDocument();

    const identities = await listSigningIdentities();
    expect(identities).toHaveLength(1);
    const stored = await getManagedExchange(saved.id);
    if (stored === undefined) throw new Error("the exchange is gone");
    expect(stored.sharedSecret).toBe(secret);
    expect(stored.exchangeFile.signing).toEqual({
      mode: "certificate",
      partnerFingerprint: PARTNER_PIN,
    });
    if (earlier !== undefined)
      expect(stored.signingIdentity).toEqual({
        kind: "browser",
        fingerprint: earlier.fingerprint,
      });
    expect(await loadManagedSigner(stored)).toBeDefined();
  });

  test("a key chosen in the exchange's own settings signs, with nothing asked", async () => {
    const earlier = (await createSigningIdentity("Riverbend Clinic")).identity;
    const saved = await createManagedExchange(webrtcUnsigned("Riverbend"));
    const { encoded, secret } = await reinvitation(
      WEBRTC_ENDPOINT,
      PARTNER_PIN,
    );
    openOnAcceptPage(encoded);
    await expect
      .element(page.getByText(CHOOSE_ANOTHER_KEY))
      .toBeInTheDocument();
    app.unmount();

    app.render(
      createElement(ManagedReceiptSetting, {
        record: saved,
        onSave: async (edits) => {
          await updateManagedExchangeLocalFields(saved.id, edits);
        },
      }),
    );
    await openDisclosure(/Signed receipt/);
    await signCheckbox().click();
    await page
      .getByRole("button", { name: /^Make a new signing key for/ })
      .click();
    await expect
      .poll(async () => (await listSigningIdentities()).length)
      .toBe(2);
    const other = (await listSigningIdentities()).flatMap((entry) =>
      entry.kind === "usable" &&
      entry.identity.fingerprint !== earlier.fingerprint
        ? [entry.identity.fingerprint]
        : [],
    )[0];
    await expect
      .element(page.getByLabelText("Your fingerprint", { exact: true }))
      .toHaveTextContent(other);
    await page.getByRole("button", { name: "Save receipt setting" }).click();
    await expect
      .element(page.getByText("Receipt setting saved."))
      .toBeInTheDocument();
    app.unmount();

    openOnAcceptPage(encoded);
    await expect.element(offerHeading()).toBeInTheDocument();
    await expect.element(useButton()).toBeEnabled();
    expect(page.getByText(PARTNER_SIGNS).query()).toBeNull();
    expect(signCheckbox().query()).toBeNull();
    await useButton().click();
    await expect
      .element(page.getByText('Invitation used for "Riverbend"'))
      .toBeInTheDocument();
    const stored = await getManagedExchange(saved.id);
    expect(stored?.sharedSecret).toBe(secret);
    expect(stored?.signingIdentity).toEqual({
      kind: "browser",
      fingerprint: other,
    });
  });

  test("several keys under its name wait for one to be chosen", async () => {
    const first = await createSigningIdentity("Riverbend Clinic");
    const second = await createSigningIdentity("Riverbend Clinic");
    (await createSigningIdentity("Harbor Clinic")).file.discard();
    const saved = await createManagedExchange(webrtcUnsigned("Riverbend"));
    const { encoded } = await reinvitation(WEBRTC_ENDPOINT, PARTNER_PIN);
    openOnAcceptPage(encoded);

    await expect
      .element(page.getByText(first.identity.fingerprint))
      .toBeInTheDocument();
    await expect.element(useButton()).toBeDisabled();
    await page
      .getByLabelText("Sign as")
      .selectOptions(second.identity.fingerprint);
    await useButton().click();
    await expect
      .element(page.getByText('Invitation used for "Riverbend"'))
      .toBeInTheDocument();
    expect((await getManagedExchange(saved.id))?.signingIdentity).toEqual({
      kind: "browser",
      fingerprint: second.identity.fingerprint,
    });
  });

  test("a no leaves the exchange and the invitation unused, and makes no key", async () => {
    const saved = await createManagedExchange(webrtcUnsigned("Riverbend"));
    const { encoded } = await reinvitation(WEBRTC_ENDPOINT, PARTNER_PIN);
    openOnAcceptPage(encoded);

    await expect.element(offerHeading()).toBeInTheDocument();
    await expect.element(useButton()).toBeDisabled();
    expect((await getManagedExchange(saved.id))?.sharedSecret).toBe(
      saved.sharedSecret,
    );
    expect(await listSigningIdentities()).toHaveLength(0);

    await page
      .getByRole("button", { name: ACCEPT_AS_NEW_EXCHANGE_LABEL })
      .click();
    await expect
      .element(page.getByRole("checkbox", { name: "Turn on signed receipts" }))
      .toBeInTheDocument();
    await expect.element(continueButton()).toBeDisabled();
  });

  test("says nothing of it for a saved exchange that signs already", async () => {
    const saved = await createManagedExchange(webrtcExchange("Riverbend"));
    const { encoded, secret } = await reinvitation(
      WEBRTC_ENDPOINT,
      PARTNER_PIN,
    );
    openOnAcceptPage(encoded);

    await expect.element(offerHeading()).toBeInTheDocument();
    await expect.element(page.getByText(PARTNER_SIGNS)).not.toBeInTheDocument();
    await useButton().click();
    await expect
      .element(page.getByText('Invitation used for "Riverbend"'))
      .toBeInTheDocument();
    const stored = await getManagedExchange(saved.id);
    expect(stored?.sharedSecret).toBe(secret);
    expect(stored?.signingIdentity).toEqual(saved.signingIdentity);
  });
});

describe("the SFTP exchange page's fresh-invitation box", () => {
  async function renderBox(
    exchange = sftpExchange("Riverbend over SFTP"),
  ): Promise<string> {
    const record = runnableManagedExchangeOrRefuse(
      await createManagedExchange(exchange),
    );
    app.render(
      createElement(PartnerReinvite, {
        record,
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

  const field = () => page.getByLabelText("Invitation link or text");
  const use = () => page.getByRole("button", { name: "Use this invitation" });
  const signs = () => page.getByRole("checkbox", { name: "Sign a receipt" });

  test.each([
    ["a yes makes a key where there is none", false],
    ["a key already there is named with no tick", true],
  ])(
    "from a partner who signs, %s, and the exchange then signs",
    async (_name, held) => {
      const earlier = held
        ? (await createSigningIdentity("Riverbend Clinic")).identity
        : undefined;
      const id = await renderBox();
      const { encoded, secret } = await reinvitation(
        SFTP_ENDPOINT,
        PARTNER_PIN,
      );
      await field().fill(encoded);
      await expect.element(page.getByText(PARTNER_SIGNS)).toBeInTheDocument();
      if (earlier === undefined) {
        await expect.element(use()).toBeDisabled();
        await signs().click();
      } else {
        await expect
          .element(page.getByText(earlier.fingerprint))
          .toBeInTheDocument();
        expect(signs().query()).toBeNull();
        await expect
          .element(page.getByText(CHOOSE_ANOTHER_KEY_ON_THIS_PAGE))
          .toBeInTheDocument();
      }
      await expect.element(use()).toBeEnabled();
      await use().click();
      await expect
        .element(page.getByText("Invitation used"))
        .toBeInTheDocument();

      const [listed, ...others] = await listSigningIdentities();
      expect(others).toEqual([]);
      const stored = await getManagedExchange(id);
      if (stored === undefined || listed.kind !== "usable")
        throw new Error("the exchange or its key is gone");
      expect(stored.sharedSecret).toBe(secret);
      expect(stored.exchangeFile.signing).toEqual({
        mode: "certificate",
        partnerFingerprint: PARTNER_PIN,
      });
      expect(stored.signingIdentity).toEqual({
        kind: "browser",
        fingerprint: (earlier ?? listed.identity).fingerprint,
      });
      expect(await loadManagedSigner(stored)).toBeDefined();
    },
  );

  test("from a partner who signs, a no leaves the invitation unused and makes no key", async () => {
    const id = await renderBox();
    const before = await getManagedExchange(id);
    const { encoded } = await reinvitation(SFTP_ENDPOINT, PARTNER_PIN);
    await field().fill(encoded);
    // Not yet read, the invitation is not used either.
    await expect.element(use()).toBeDisabled();
    await expect.element(page.getByText(PARTNER_SIGNS)).toBeInTheDocument();
    await expect.element(use()).toBeDisabled();
    expect(await getManagedExchange(id)).toEqual(before);
    expect(await listSigningIdentities()).toEqual([]);
  });

  test("an exchange that signs already keeps its key and sees no offer", async () => {
    const exchange: NewManagedExchange = {
      ...sftpExchange("Riverbend over SFTP"),
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "sftp", server: SFTP_SERVER },
        linkageTerms: ACCEPTED_TERMS,
        signing: { mode: "certificate", partnerFingerprint: PARTNER_PIN },
      }),
      signingIdentity: { kind: "browser", fingerprint: `${"O".repeat(42)}A` },
    };
    const id = await renderBox(exchange);
    const { encoded, secret } = await reinvitation(SFTP_ENDPOINT, PARTNER_PIN);
    await field().fill(encoded);
    await use().click();
    await expect.element(page.getByText("Invitation used")).toBeInTheDocument();
    expect(page.getByText(PARTNER_SIGNS).query()).toBeNull();
    const stored = await getManagedExchange(id);
    expect(stored?.sharedSecret).toBe(secret);
    expect(stored?.signingIdentity).toEqual(exchange.signingIdentity);
  });

  test("the key chosen is kept through the confirmation of a changed fingerprint", async () => {
    const pinned = `${"Q".repeat(42)}A`;
    const id = await renderBox({
      ...sftpExchange("Riverbend over SFTP"),
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "sftp", server: SFTP_SERVER },
        linkageTerms: ACCEPTED_TERMS,
        signing: { mode: "none", partnerFingerprint: pinned },
      }),
    });
    const { encoded, secret } = await reinvitation(SFTP_ENDPOINT, PARTNER_PIN);
    await field().fill(encoded);
    await signs().click();
    await use().click();
    const confirm = page.getByRole("button", {
      name: PARTNER_REINVITE_SIGNING_CHANGE_CONFIRM,
    });
    await expect.element(confirm).toBeEnabled();
    await expect.element(signs()).toBeChecked();
    await confirm.click();
    await expect.element(page.getByText("Invitation used")).toBeInTheDocument();
    const stored = await getManagedExchange(id);
    expect(stored?.sharedSecret).toBe(secret);
    expect(stored?.exchangeFile.signing).toEqual({
      mode: "certificate",
      partnerFingerprint: PARTNER_PIN,
    });
  });

  test("an invitation it would not take is refused with no offer to sign", async () => {
    await renderBox();
    const { encoded } = await reinvitation(WEBRTC_ENDPOINT, PARTNER_PIN);
    await field().fill(encoded);
    await use().click();
    await expect
      .element(page.getByText("This is a new exchange"))
      .toBeInTheDocument();
    expect(page.getByText(PARTNER_SIGNS).query()).toBeNull();

    await field().fill("not an invitation");
    await use().click();
    await expect
      .element(page.getByText("The invitation was not read").first())
      .toBeInTheDocument();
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
