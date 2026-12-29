/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, onTestFinished, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  CONSOLE_TERMS_APPLY_IDLE,
  CONSOLE_TERMS_UPDATE_IDLE,
} from "@console/termsUpdateModel";
import { APPLY_TERMS_LABEL } from "@console/termsChangeRecoveryModel";
import { EXCHANGE_FILES_DEFAULT } from "@exchange/exchangeFilesModel";
import { KeptConfigurationSigning } from "@console/KeptConfigurationSigning";
import { Lobby } from "@exchange/Lobby";
import { MAKE_TERMS_UPDATE_LABEL } from "@psi/termsUpdateLabels";
import { ManageExchangeOffer } from "@web/ManageExchangeOffer";
import { REOPEN_CONFIGURATION_LABEL } from "@console/mountedConfiguration";
import { ReopenConfigurationButton } from "@console/ReopenConfigurationButton";
import { ResumeInvitationElsewhere } from "@web/ResumeInvitation";
import { TermsUpdateApply } from "@console/TermsUpdateApply";
import { TermsUpdateOffer } from "@console/TermsUpdateOffer";
import { WebLobby } from "@web/WebLobby";
import { WebReviewCreateSection } from "@web/WebReviewCreateSection";
import { WorkingFolderCard } from "@console/WorkingFolderCard";
import { editorFromCsv } from "@psi/inviterEditor";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { accessibleName } from "./accessibilityRules";
import { stubConsoleJobApi } from "./consoleStates";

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
