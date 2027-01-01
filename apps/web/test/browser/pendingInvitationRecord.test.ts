/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import {
  RESUME_IDENTITY_FILE_STEP,
  createSigningIdentity,
  deleteSigningIdentity,
  listSigningIdentities,
} from "@psi/signingIdentityStore";
import {
  RESUME_OTHER_IDENTITY_MESSAGE,
  RESUME_SIGNING_IDENTITY_MISSING_MESSAGE,
} from "@psi/browserSigning";
import {
  readPendingInvitation,
  usePendingInvitationRecord,
  writePendingInvitation,
} from "@exchange/pendingInvitation";
import { AFTER_FILE_DIALOG_MS } from "@components/useDeferredAnnouncement";
import { NO_SFTP_SIGN_IN } from "@exchange/sftpSignIn";
import { PendingInvitationPrune } from "@exchange/PendingInvitationPrune";
import { ResumeInvitationOffer } from "@web/ResumeInvitation";
import { TURN_PROVIDER_TOKEN_LABEL } from "@psi/transport/providerTurn";
import { generateInvitation } from "@psi/invitation";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { listenForStatus } from "./spokenStatus";

import type { BrowserSigningIdentity } from "@psi/signingIdentityStore";
import type { GeneratedInvitation } from "@psi/invitation";
import type { OwnRelay } from "@psi/transport/ownRelaySetting";
import type { RunFailure } from "@exchange/runFailure";

// Each removal of the invitation kept for a resume, driven through the hook the
// inviter screen keeps it with, one event at a time; the app-start prune
// that removes an expired entry on a route where that hook is not mounted; and
// the resume offer, its expiry and the signing identity it resumes with.

const PENDING_KEY = "alcove-pending-invitation";

const DAY_SECONDS = 24 * 60 * 60;

const app = createAppMount();

afterEach(async () => {
  vi.useRealTimers();
  await flushPendingUpdates();
  app.unmount();
  window.sessionStorage.clear();
  for (const entry of await listSigningIdentities())
    await deleteSigningIdentity(
      entry.kind === "usable" ? entry.identity.fingerprint : entry.storedUnder,
    );
});

const CLIENTS_CSV = "first_name,last_name,dob\nAnn,Lee,1990-01-02\n";

const clientsFile = () =>
  new File([CLIENTS_CSV], "clients.csv", { type: "text/csv" });

async function mint(
  lifetimeSeconds?: number,
  ownRelay?: OwnRelay,
): Promise<GeneratedInvitation> {
  return generateInvitation({
    allowedRelays: undefined,
    inviterName: "Dana Okafor",
    file: clientsFile(),
    location: {
      origin: window.location.origin,
      signaling: {
        host: window.location.hostname,
        port: 443,
        path: "/api/",
        secure: true,
      },
    },
    ...(lifetimeSeconds !== undefined ? { lifetimeSeconds } : {}),
    ...(ownRelay !== undefined ? { ownRelay } : {}),
  });
}

function failure(retry: RunFailure["retry"]): RunFailure {
  return { category: "exchange", title: "Failed", message: "Failed", retry };
}

function Keeper(props: {
  invitation: GeneratedInvitation | undefined;
  failure?: RunFailure;
}) {
  usePendingInvitationRecord({
    invitation: props.invitation,
    context: { inviterName: "Dana Okafor", fileName: "clients.csv" },
    outputs: undefined,
    failure: props.failure,
  });
  return null;
}

const kept = () => window.sessionStorage.getItem(PENDING_KEY);

async function expectNothingOffered() {
  await vi.waitFor(() => expect(kept()).toBeNull());
  expect(await readPendingInvitation(new Date())).toBeUndefined();
}

describe("the invitation kept for a resume is removed", () => {
  test("when its expiry passes while the screen is open", async () => {
    const invitation = await mint(60);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    app.render(createElement(Keeper, { invitation }));
    await vi.waitFor(() => expect(kept()).not.toBeNull());

    vi.advanceTimersByTime(Date.parse(invitation.expires) - Date.now() - 1000);
    expect(kept()).not.toBeNull();
    vi.advanceTimersByTime(1000);
    expect(kept()).toBeNull();
    expect(await readPendingInvitation(new Date())).toBeUndefined();
  });

  test("when its expiry, further out than one timer holds, passes while the screen is open", async () => {
    const invitation = await mint(30 * DAY_SECONDS);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    app.render(createElement(Keeper, { invitation }));
    await vi.waitFor(() => expect(kept()).not.toBeNull());

    vi.advanceTimersByTime(Date.parse(invitation.expires) - Date.now() - 1000);
    expect(kept()).not.toBeNull();
    vi.advanceTimersByTime(1000);
    expect(kept()).toBeNull();
  });

  test("when its expiry passed while the page was hidden, once the page is shown", async () => {
    const invitation = await mint(30 * DAY_SECONDS);
    vi.useFakeTimers({ toFake: ["Date"] });
    app.render(createElement(Keeper, { invitation }));
    await vi.waitFor(() => expect(kept()).not.toBeNull());

    vi.setSystemTime(Date.parse(invitation.expires) + 1000);
    expect(kept()).not.toBeNull();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(kept()).toBeNull();
  });

  test("when the run fails in a way the same invitation cannot retry, with nothing else", async () => {
    const invitation = await mint();
    app.render(createElement(Keeper, { invitation }));
    await vi.waitFor(() => expect(kept()).not.toBeNull());

    app.render(
      createElement(Keeper, { invitation, failure: failure("offered") }),
    );
    await flushPendingUpdates();
    expect(kept()).not.toBeNull();

    app.render(
      createElement(Keeper, { invitation, failure: failure("withheld") }),
    );
    await expectNothingOffered();
  });

  test("when the screen drops the invitation, with no failure before it", async () => {
    const invitation = await mint();
    app.render(createElement(Keeper, { invitation }));
    await vi.waitFor(() => expect(kept()).not.toBeNull());

    app.render(createElement(Keeper, { invitation: undefined }));
    await expectNothingOffered();
  });

  test("not when the screen closes with the invitation still live", async () => {
    const invitation = await mint();
    app.render(createElement(Keeper, { invitation }));
    await vi.waitFor(() => expect(kept()).not.toBeNull());

    app.unmount();
    await flushPendingUpdates();
    expect(await readPendingInvitation(new Date())).toBeDefined();
  });
});

describe("the app-start prune", () => {
  test("removes an expired entry on a route without the inviter screen", async () => {
    const invitation = await mint();
    writePendingInvitation(invitation, {
      inviterName: "Dana Okafor",
      fileName: "clients.csv",
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse(invitation.expires) + 1000);

    app.render(createElement(PendingInvitationPrune));
    await vi.waitFor(() => expect(kept()).toBeNull());
  });

  test("keeps an entry that can still be waited on", async () => {
    writePendingInvitation(await mint(), {
      inviterName: "Dana Okafor",
      fileName: "clients.csv",
    });

    app.render(createElement(PendingInvitationPrune));
    await vi.waitFor(async () =>
      expect(await readPendingInvitation(new Date())).toBeDefined(),
    );
    await flushPendingUpdates();
    expect(kept()).not.toBeNull();
  });
});

describe("the resume offer", () => {
  test("gives way and removes the entry when the invitation expires while shown", async () => {
    writePendingInvitation(await mint(), {
      inviterName: "Dana Okafor",
      fileName: "clients.csv",
    });
    const pending = await readPendingInvitation(new Date());
    if (pending === undefined) throw new Error("no pending invitation");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const expires = new Date(Date.now() + 60_000).toISOString();

    app.render(
      createElement(ResumeInvitationOffer, {
        pending: { ...pending, invitation: { ...pending.invitation, expires } },
        turnToken: "",
        onTurnTokenChange: () => undefined,
        sftpSignIn: NO_SFTP_SIGN_IN,
        onSftpSignInChange: () => undefined,
        onResume: () => undefined,
        onExpired: () => undefined,
        onDiscard: () => undefined,
      }),
    );
    const offer = page.getByRole("heading", {
      name: "Your invitation is still open",
    });
    // vi.waitFor, not expect.element: under the faked setTimeout the offer's
    // effects run only as the clock advances, which vi.waitFor does per check.
    await vi.waitFor(() => expect(offer.query()).not.toBeNull());

    vi.advanceTimersByTime(Date.parse(expires) - Date.now() - 1000);
    expect(kept()).not.toBeNull();
    vi.advanceTimersByTime(1000);
    expect(kept()).toBeNull();
    await vi.waitFor(() =>
      expect(
        page
          .getByRole("status")
          .filter({ hasText: "Your earlier invitation has expired" })
          .query(),
      ).not.toBeNull(),
    );
    expect(offer.query()).toBeNull();
  });

  test("gives way when the page is shown after a 30-day invitation expired while hidden", async () => {
    writePendingInvitation(await mint(30 * DAY_SECONDS), {
      inviterName: "Dana Okafor",
      fileName: "clients.csv",
    });
    const pending = await readPendingInvitation(new Date());
    if (pending === undefined) throw new Error("no pending invitation");
    vi.useFakeTimers({ toFake: ["Date"] });

    app.render(
      createElement(ResumeInvitationOffer, {
        pending,
        turnToken: "",
        onTurnTokenChange: () => undefined,
        sftpSignIn: NO_SFTP_SIGN_IN,
        onSftpSignInChange: () => undefined,
        onResume: () => undefined,
        onExpired: () => undefined,
        onDiscard: () => undefined,
      }),
    );
    await expect
      .element(
        page.getByRole("heading", { name: "Your invitation is still open" }),
      )
      .toBeInTheDocument();
    await flushPendingUpdates();

    vi.setSystemTime(Date.parse(pending.invitation.expires) + 1000);
    document.dispatchEvent(new Event("visibilitychange"));
    await expect
      .element(
        page
          .getByRole("status")
          .filter({ hasText: "Your earlier invitation has expired" }),
      )
      .toBeInTheDocument();
    expect(kept()).toBeNull();
  });
});

describe("the resume offer of an invitation created to sign", () => {
  /** Keep an invitation, signed with `signingFingerprint` and run over
   * `ownRelay` where given, and show its resume offer. */
  async function offer(signingFingerprint?: string, ownRelay?: OwnRelay) {
    writePendingInvitation(await mint(undefined, ownRelay), {
      inviterName: "Dana Okafor",
      fileName: "clients.csv",
      ...(signingFingerprint !== undefined ? { signingFingerprint } : {}),
    });
    const pending = await readPendingInvitation(new Date());
    if (pending === undefined) throw new Error("no pending invitation");
    const onResume =
      vi.fn<
        (
          invitation: GeneratedInvitation,
          signer: BrowserSigningIdentity | undefined,
        ) => void
      >();
    const onDiscard = vi.fn<() => void>();
    app.render(
      createElement(ResumeInvitationOffer, {
        pending,
        turnToken: "",
        onTurnTokenChange: () => undefined,
        sftpSignIn: NO_SFTP_SIGN_IN,
        onSftpSignInChange: () => undefined,
        onResume,
        onExpired: () => undefined,
        onDiscard,
      }),
    );
    await expect
      .element(
        page.getByRole("heading", { name: "Your invitation is still open" }),
      )
      .toBeInTheDocument();
    return { onResume, onDiscard };
  }

  const chooseAgain = () =>
    page.getByRole("button", { name: "Choose file again" });

  async function chooseTheFileAgain() {
    await expect.element(chooseAgain()).toBeEnabled();
    await userEvent.upload(
      page.getByLabelText("Choose clients.csv again"),
      clientsFile(),
    );
  }

  test("signs the resumed run with the identity it was created with", async () => {
    const { identity, file } = await createSigningIdentity("Dana Okafor");
    file.discard();
    const { onResume } = await offer(identity.fingerprint);

    await chooseTheFileAgain();
    await vi.waitFor(() => expect(onResume).toHaveBeenCalledTimes(1));
    expect(onResume.mock.calls[0][1]?.fingerprint).toBe(identity.fingerprint);
  });

  test("keeps the focus on the button that chose a file it refuses", async () => {
    await offer();
    await expect.element(chooseAgain()).toBeEnabled();
    (chooseAgain().element() as HTMLElement).focus();
    await userEvent.upload(
      page.getByLabelText("Choose clients.csv again"),
      // Large enough that the read outlasts a frame.
      new File([`other\n${"1\n".repeat(400_000)}`], "other.csv", {
        type: "text/csv",
      }),
    );
    await expect
      .element(page.getByText("This file does not match the invitation"))
      .toBeInTheDocument();
    await flushPendingUpdates();
    expect(document.activeElement).toBe(chooseAgain().element());
  });

  /** An identity made and then deleted from this browser, with the text of
   * the file it was offered as. */
  async function goneIdentity(name: string) {
    const { identity, file } = await createSigningIdentity(name);
    const contents = file.contents();
    file.discard();
    await deleteSigningIdentity(identity.fingerprint);
    return { identity, contents };
  }

  const loadIdentityButton = () =>
    page.getByRole("button", { name: "Load signing key file" });

  async function loadIdentityFile(contents: string) {
    await expect.element(loadIdentityButton()).toBeEnabled();
    (loadIdentityButton().element() as HTMLElement).focus();
    const input = document.querySelector<HTMLInputElement>(
      'input[type="file"][accept="application/json,.json"]',
    );
    if (input === null) throw new Error("no identity file input");
    await userEvent.upload(
      page.elementLocator(input),
      new File([contents], "alcove-signing-identity.json", {
        type: "application/json",
      }),
    );
  }

  const storedFingerprints = async () =>
    (await listSigningIdentities()).map((entry) =>
      entry.kind === "usable" ? entry.identity.fingerprint : entry.storedUnder,
    );

  test("whose identity is gone from this browser says so and offers its identity file in place of the file choice", async () => {
    const { identity } = await goneIdentity("Dana Okafor");
    const { onResume } = await offer(identity.fingerprint);

    await expect
      .element(page.getByText(RESUME_SIGNING_IDENTITY_MISSING_MESSAGE))
      .toBeInTheDocument();
    expect(chooseAgain().query()).toBeNull();
    await expect.element(loadIdentityButton()).toBeEnabled();
    await expect
      .element(page.getByRole("button", { name: "Discard invitation" }))
      .toBeEnabled();
    expect(onResume).not.toHaveBeenCalled();
  });

  test("whose identity is gone takes that identity's file, stores it, and goes on to the file choice", async () => {
    const { identity, contents } = await goneIdentity("Dana Okafor");
    const { onResume } = await offer(identity.fingerprint);

    await loadIdentityFile(contents);
    await expect
      .element(page.getByText('Loaded "Dana Okafor".').first())
      .toBeVisible();
    expect(
      page.getByText(RESUME_SIGNING_IDENTITY_MISSING_MESSAGE).query(),
    ).toBeNull();
    expect(loadIdentityButton().query()).toBeNull();
    expect(await storedFingerprints()).toEqual([identity.fingerprint]);
    await expect.element(chooseAgain()).toHaveFocus();

    await chooseTheFileAgain();
    await vi.waitFor(() => expect(onResume).toHaveBeenCalledTimes(1));
    const signer = onResume.mock.calls[0][1];
    expect(signer?.fingerprint).toBe(identity.fingerprint);
    expect(signer?.handle.privateKey.extractable).toBe(false);
  });

  const TURN_KEY_RELAY: OwnRelay = {
    turn: [],
    stun: [],
    provider: { provider: "cloudflare", keyId: "turn-key-for-tests" },
  };
  const loadedLine = 'Loaded "Dana Okafor".';

  test("whose identity is gone goes on to the TURN key's token, where its run needs one, once the file dialog has closed, and then says once that the key is loaded", async () => {
    const { identity, contents } = await goneIdentity("Dana Okafor");
    await offer(identity.fingerprint, TURN_KEY_RELAY);
    const status = listenForStatus();
    onTestFinished(status.stop);
    const token = page.getByLabelText(TURN_PROVIDER_TOKEN_LABEL, {
      exact: true,
    });
    const focused = new Promise<{ at: number; heard: Array<string> }>(
      (resolve) => {
        const listen = ({ target }: FocusEvent) => {
          if (target !== token.query()) return;
          document.removeEventListener("focusin", listen);
          resolve({ at: performance.now(), heard: status.heard() });
        };
        document.addEventListener("focusin", listen);
      },
    );

    const chosenAt = performance.now();
    await loadIdentityFile(contents);
    await expect.element(page.getByText(loadedLine).first()).toBeVisible();
    const { at, heard } = await focused;
    expect(at - chosenAt).toBeGreaterThanOrEqual(AFTER_FILE_DIALOG_MS);
    expect(heard).toEqual([]);
    await expect.poll(status.heard).toEqual([loadedLine]);
    await expect.element(token).toHaveFocus();
    await new Promise((resolve) => setTimeout(resolve, AFTER_FILE_DIALOG_MS));
    expect(status.heard()).toEqual([loadedLine]);
  });

  test("whose identity is gone leaves the focus with a person who moves on while the file dialog closes", async () => {
    const { identity, contents } = await goneIdentity("Dana Okafor");
    await offer(identity.fingerprint, TURN_KEY_RELAY);
    const status = listenForStatus();
    onTestFinished(status.stop);

    await loadIdentityFile(contents);
    await expect.element(page.getByText(loadedLine).first()).toBeVisible();
    const discard = page.getByRole("button", { name: "Discard invitation" });
    (discard.element() as HTMLElement).focus();
    // Spoken after the focus would have moved.
    await expect.poll(status.heard).toEqual([loadedLine]);
    await expect.element(discard).toHaveFocus();
  });

  test("whose identity is gone refuses another identity's file in one sentence, stores nothing, and takes the right one after", async () => {
    const { identity, contents } = await goneIdentity("Dana Okafor");
    const other = await goneIdentity("Dana Okafor");
    const { onResume } = await offer(identity.fingerprint);

    const readText = Blob.prototype.text;
    const slow = vi
      .spyOn(Blob.prototype, "text")
      .mockImplementation(async function (this: Blob) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        return readText.call(this);
      });
    onTestFinished(() => slow.mockRestore());
    await loadIdentityFile(other.contents);
    await expect
      .element(page.getByText(RESUME_OTHER_IDENTITY_MESSAGE).first())
      .toBeInTheDocument();
    expect(document.activeElement).toBe(loadIdentityButton().element());
    expect(await storedFingerprints()).toEqual([]);
    expect(chooseAgain().query()).toBeNull();

    await loadIdentityFile(contents);
    await expect.element(chooseAgain()).toBeEnabled();
    expect(page.getByText(RESUME_OTHER_IDENTITY_MESSAGE).query()).toBeNull();
    expect(await storedFingerprints()).toEqual([identity.fingerprint]);
    expect(onResume).not.toHaveBeenCalled();
  });

  test("whose identity is gone refuses a file whose key is not its certificate's as the signed-receipt card does, storing nothing", async () => {
    const { identity, contents } = await goneIdentity("Dana Okafor");
    const other = await goneIdentity("Dana Okafor");
    const mismatched = {
      ...(JSON.parse(contents) as Record<string, unknown>),
      privateKey: (JSON.parse(other.contents) as Record<string, unknown>)
        .privateKey,
    };
    await offer(identity.fingerprint);

    await loadIdentityFile(JSON.stringify(mismatched));
    const refusal = page
      .getByRole("status")
      .filter({ hasText: "The signing key was not added" });
    await expect
      .element(refusal)
      .toMatchTextContent(/does not match its certificate/);
    await expect.element(refusal).toMatchTextContent(RESUME_IDENTITY_FILE_STEP);
    await expect
      .element(refusal)
      .not.toMatchTextContent(/make a new (signing )?key/i);
    expect(await storedFingerprints()).toEqual([]);
    await expect.element(loadIdentityButton()).toBeEnabled();
  });

  test("whose identity is gone says a file the browser cannot read could not be read, storing nothing", async () => {
    const { identity, contents } = await goneIdentity("Dana Okafor");
    await offer(identity.fingerprint);
    const read = vi
      .spyOn(File.prototype, "text")
      .mockRejectedValue(new Error("the file is gone"));

    try {
      await loadIdentityFile(contents);
      const refusal = page
        .getByRole("status")
        .filter({ hasText: "The signing key was not added" });
      await expect
        .element(refusal)
        .toMatchTextContent(
          "This browser could not read that file. Choose it again, or " +
            "discard the invitation.",
        );
      await expect.element(refusal).not.toMatchTextContent(/could not save/);
    } finally {
      read.mockRestore();
    }
    expect(await storedFingerprints()).toEqual([]);
    await expect.element(loadIdentityButton()).toBeEnabled();
  });

  test("whose identity is gone can be discarded instead", async () => {
    const { identity } = await goneIdentity("Dana Okafor");
    const { onResume, onDiscard } = await offer(identity.fingerprint);

    await page.getByRole("button", { name: "Discard invitation" }).click();
    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(onResume).not.toHaveBeenCalled();
    expect(await storedFingerprints()).toEqual([]);
  });

  test("created without signing resumes unsigned", async () => {
    const { onResume } = await offer();

    await chooseTheFileAgain();
    await vi.waitFor(() => expect(onResume).toHaveBeenCalledTimes(1));
    expect(onResume.mock.calls[0][1]).toBeUndefined();
    expect(
      page.getByText(RESUME_SIGNING_IDENTITY_MISSING_MESSAGE).query(),
    ).toBeNull();
  });
});
