/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, onTestFinished, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  CONSOLE_TERMS_APPLY_IDLE,
  CONSOLE_TERMS_UPDATE_IDLE,
} from "@console/termsUpdateModel";
import {
  deleteSigningIdentity,
  listSigningIdentities,
} from "@psi/signingIdentityStore";
import { APPLY_TERMS_LABEL } from "@console/termsChangeRecoveryModel";
import { AcceptorConsentStep } from "@exchange/AcceptorConsentStep";
import { AsyncConfirmButton } from "@components/AsyncConfirmButton";
import { EXCHANGE_FILES_DEFAULT } from "@exchange/exchangeFilesModel";
import { INITIAL_CSV_DELIMITER_CHOICE } from "@components/csvDelimiterChoice";
import { KeptConfigurationSigning } from "@console/KeptConfigurationSigning";
import { LoadEarlierSigningKey } from "@exchange/PartnerSignsOffer";
import { Lobby } from "@exchange/Lobby";
import { MAKE_TERMS_UPDATE_LABEL } from "@psi/termsUpdateLabels";
import { ManageExchangeOffer } from "@web/ManageExchangeOffer";
import { REOPEN_CONFIGURATION_LABEL } from "@console/mountedConfiguration";
import { ReopenConfigurationButton } from "@console/ReopenConfigurationButton";
import { ResumeInvitationElsewhere } from "@web/ResumeInvitation";
import { SignedReceiptCard } from "@web/SignedReceiptCard";
import { TermsUpdateApply } from "@console/TermsUpdateApply";
import { TermsUpdateOffer } from "@console/TermsUpdateOffer";
import { WebLobby } from "@web/WebLobby";
import { WebReviewCreateSection } from "@web/WebReviewCreateSection";
import { WorkingFolderCard } from "@console/WorkingFolderCard";
import { editorFromCsv } from "@psi/inviterEditor";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { acceptorTerms } from "./acceptFixtures";
import { accessibleName } from "./accessibilityRules";
import { stubConsoleJobApi } from "./consoleStates";

import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { ReactElement } from "react";

// A button that starts work keeps the focus while it works and after the work
// left it on the page, and says that it is working. A browser drops the focus
// of a button that is disabled for the time.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  vi.unstubAllGlobals();
});

const nothing = () => undefined;
const never = <TAnswer>() => new Promise<TAnswer>(nothing);

const button = (label: string) =>
  page.getByRole("button", { name: new RegExp(`^${label}( \\(working\\))?$`) });

/** `label`'s button has the focus, some frames after the last change. */
async function expectWorkingWithFocus(label: string, working: boolean) {
  await new Promise((resolve) => setTimeout(resolve, 100));
  const { activeElement } = document;
  expect(activeElement === document.body ? "nothing" : "something").toBe(
    "something",
  );
  expect(activeElement).toBe(button(label).element());
  expect(accessibleName(button(label).element())).toBe(
    working ? `${label} (working)` : label,
  );
}

const csv = {
  fileName: "clients.csv",
  sizeBytes: 1024,
  rawRows: [{ first_name: "Ann", last_name: "Lee", dob: "01/02/1990" }],
  columns: ["first_name", "last_name", "dob"],
  rowCount: 1,
};

const byState: Array<[string, (working: boolean) => ReactElement]> = [
  [
    "Review invitation",
    (working) =>
      createElement(Lobby, {
        invitation: {
          pasted: "abc",
          setPasted: nothing,
          pasteError: undefined,
          reviewingPaste: working,
          reviewPasted: never,
          fileError: undefined,
          clearFileError: nothing,
          readingFile: false,
          reviewFile: never,
        },
        invitationFileChooser: null,
        onExampleData: nothing,
        exampleDataNote: "",
        howItRuns: "",
        relayPointer: "",
      }),
  ],
  [
    "Create invitation",
    (working) =>
      createElement(WebReviewCreateSection, {
        editor: editorFromCsv("Dana Okafor", csv),
        csv,
        problems: [],
        minting: working,
        exchangeFiles: EXCHANGE_FILES_DEFAULT,
        onExchangeFiles: nothing,
        onLifetime: nothing,
        onTransport: nothing,
        onReset: nothing,
        onCreate: nothing,
        onNavigate: nothing,
        sftpSaveFilePreferred: false,
        onUseCliForSftp: nothing,
        onRunHereForSftp: nothing,
      }),
  ],
  [
    "Save as a recurring exchange",
    (working) =>
      createElement(ManageExchangeOffer, {
        status: working ? "depositing" : "idle",
        onManage: nothing,
      }),
  ],
  [
    MAKE_TERMS_UPDATE_LABEL,
    (working) =>
      createElement(TermsUpdateOffer, {
        state: working ? { status: "making" } : CONSOLE_TERMS_UPDATE_IDLE,
        onMake: nothing,
        onReopen: nothing,
      }),
  ],
  [
    APPLY_TERMS_LABEL,
    (working) =>
      createElement(TermsUpdateApply, {
        state: working ? { status: "applying" } : CONSOLE_TERMS_APPLY_IDLE,
        preview: {
          status: "done",
          outcome: {
            kind: "preview",
            preview: {
              delta: {
                received: undefined,
                sent: undefined,
                partnerDeduplicate: undefined,
                otherTerms: [],
              },
              stated: ["terms"],
            },
            update: "update",
            previewDigest: "digest",
          },
        },
        chosenFile: undefined,
        onChooseFile: nothing,
        pasted: "",
        onPastedChange: nothing,
        onApply: nothing,
        onReopen: nothing,
        onPreviewAgain: nothing,
      }),
  ],
  [
    REOPEN_CONFIGURATION_LABEL,
    (working) =>
      createElement(ReopenConfigurationButton, {
        onReopen: nothing,
        loading: working,
      }),
  ],
  [
    "Accept and continue",
    (working) =>
      createElement(AcceptorConsentStep, {
        invitation: {
          terms: { linkageTerms: acceptorTerms },
        } as AcceptableInvitation,
        consented: true,
        onConsent: nothing,
        name: "Dana Okafor",
        nameError: undefined,
        onName: nothing,
        delimiterChoice: INITIAL_CSV_DELIMITER_CHOICE,
        onDelimiterChoice: nothing,
        fileMissing: false,
        parseAlert: undefined,
        sanitizedNotice: undefined,
        pairRefused: false,
        ready: true,
        onAccept: nothing,
        intake: null,
        parsing: working,
        fileAssurance: "",
        fileMissingText: "",
      }),
  ],
];

test.each(byState)("%s", async (label, shown) => {
  app.render(shown(false));
  await expect.element(button(label)).toBeEnabled();
  (button(label).element() as HTMLElement).focus();
  app.render(shown(true));
  await expectWorkingWithFocus(label, true);
  app.render(shown(false));
  await expectWorkingWithFocus(label, false);
});

test("Check again, for an invitation open in another tab", async () => {
  let answer = nothing;
  app.render(
    createElement(ResumeInvitationElsewhere, {
      onCheckAgain: () =>
        new Promise<void>((resolve) => {
          answer = () => {
            resolve();
          };
        }),
    }),
  );
  await userEvent.click(button("Check again"));
  await expectWorkingWithFocus("Check again", true);
  answer();
  await expectWorkingWithFocus("Check again", false);
});

test("Open an invitation file", async () => {
  const read = vi.spyOn(Blob.prototype, "text").mockImplementation(never);
  onTestFinished(() => read.mockRestore());
  app.render(createElement(WebLobby));
  const label = "Open an invitation file";
  await expect.element(button(label)).toBeEnabled();
  (button(label).element() as HTMLElement).focus();
  await userEvent.upload(
    page.elementLocator(document.querySelector('input[type="file"]')!),
    new File(["an invitation"], "invitation.txt"),
  );
  await expectWorkingWithFocus(label, true);
});

test("Turn on signed receipts, over a kept configuration", async () => {
  vi.stubGlobal("fetch", never);
  app.render(
    createElement(KeptConfigurationSigning, {
      makesKeyFor: "County",
      fingerprint: undefined,
      review: "current",
      turnsOn: false,
      onWindows: false,
      sharesFolders: false,
      onKey: nothing,
      onReviewAgain: nothing,
    }),
  );
  await userEvent.click(button("Turn on signed receipts"));
  await expectWorkingWithFocus("Turn on signed receipts", true);
});

test.each([
  ["Browse", "POST /api/jobs/working-folder/dialog"],
  ["Use this folder", "PUT /api/jobs/working-folder"],
])("%s, on the working folder's card", async (label, held) => {
  stubConsoleJobApi({
    routes: { "GET /api/jobs/working-folder": { body: { folder: "/work" } } },
  });
  const answered = window.fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    `${init?.method ?? "GET"} ${String(input)}` === held
      ? never<Response>()
      : answered(input, init),
  );
  app.render(createElement(WorkingFolderCard, { onChanged: nothing }));
  await userEvent.click(button("Change folder"));
  await userEvent.fill(
    page.getByRole("textbox", { name: "New folder" }),
    "/other",
  );
  await userEvent.click(button(label));
  await expectWorkingWithFocus(label, true);
});

const signedReceiptCard = () =>
  createElement(SignedReceiptCard, {
    choice: { kind: "on", identity: undefined },
    partyName: "County",
    startsOpen: true,
    onChoice: nothing,
  });

test("Make a new signing key, for a signed receipt", async () => {
  const label = 'Make a new signing key for "County"';
  let go = nothing;
  const held = new Promise<void>((resolve) => {
    go = () => {
      resolve();
    };
  });
  const { subtle } = crypto;
  const generateKey = subtle.generateKey.bind(subtle) as (
    ...args: Array<unknown>
  ) => Promise<CryptoKeyPair>;
  const made = vi.spyOn(subtle, "generateKey").mockImplementation((async (
    ...args: Array<unknown>
  ) => {
    await held;
    return generateKey(...args);
  }) as typeof subtle.generateKey);
  onTestFinished(async () => {
    made.mockRestore();
    for (const entry of await listSigningIdentities())
      await deleteSigningIdentity(
        entry.kind === "usable"
          ? entry.identity.fingerprint
          : entry.storedUnder,
      );
  });
  app.render(signedReceiptCard());
  await userEvent.click(button(label));
  await expectWorkingWithFocus(label, true);
  go();
  await expect.element(page.getByText('Made "County"')).toBeInTheDocument();
  await expect.element(button(label)).toBeEnabled();
  await expectWorkingWithFocus(label, false);
});

test.each([
  ["on the signed receipt's card", signedReceiptCard],
  [
    "in the offer to a partner who signs",
    () =>
      createElement(LoadEarlierSigningKey, {
        chosen: undefined,
        onLoaded: nothing,
      }),
  ],
])("Load a signing key from a file, %s", async (_where, shown) => {
  const label = "Load a signing key from a file";
  let answer = nothing;
  const read = vi.spyOn(Blob.prototype, "text").mockImplementation(
    () =>
      new Promise((resolve) => {
        answer = () => {
          resolve("not a signing key");
        };
      }),
  );
  onTestFinished(() => read.mockRestore());
  app.render(shown());
  await expect.element(button(label)).toBeEnabled();
  (button(label).element() as HTMLElement).focus();
  await userEvent.upload(
    page.elementLocator(document.querySelector('input[type="file"]')!),
    new File(["not a signing key"], "key.json", { type: "application/json" }),
  );
  await expectWorkingWithFocus(label, true);
  answer();
  await expect
    .element(page.getByText("The signing key was not added").first())
    .toBeInTheDocument();
  await expectWorkingWithFocus(label, false);
});

test("the button that asked, after Cancel while the confirmed step still works", async () => {
  const onConfirm = vi.fn(never<void>);
  const show = (records: boolean) =>
    app.render(
      createElement(
        "main",
        null,
        createElement("h1", null, "Your records"),
        records &&
          createElement(AsyncConfirmButton, {
            triggerLabel: "Clear the records",
            title: "Clear the records?",
            confirmLabel: "Clear them",
            failureTitle: "",
            failureText: "",
            onConfirm,
            children: "These records have no other copy.",
          }),
      ),
    );
  show(true);
  await userEvent.click(button("Clear the records"));
  await userEvent.click(button("Clear them"));
  await expectWorkingWithFocus("Clear them", true);
  await userEvent.click(button("Cancel"));
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expectWorkingWithFocus("Clear the records", false);
  await expect
    .element(button("Clear the records"))
    .toHaveAttribute("aria-disabled", "true");
  await userEvent.keyboard("{Enter}");
  await flushPendingUpdates();
  expect(page.getByRole("dialog").query()).toBeNull();
  expect(onConfirm).toHaveBeenCalledOnce();

  show(false);
  await expect
    .element(page.getByRole("heading", { name: "Your records" }))
    .toHaveFocus();
});
