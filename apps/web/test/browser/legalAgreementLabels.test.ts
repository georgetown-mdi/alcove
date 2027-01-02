/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, test, vi } from "vitest";

import { createElement } from "react";

import { LEGAL_AGREEMENT_LABELS } from "@alcove/consent/termsSettingLabels";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  editorFromCsv,
  editorWithLegalAgreement,
  editorWithTransport,
} from "@psi/inviterEditor";
import { AgreementTab } from "@exchange/AgreementTab";
import { CONNECTION_TUNING_DEFAULT } from "@console/connectionTuningModel";
import { ConsoleReviewCreateSection } from "@console/ConsoleReviewCreateSection";
import { EXCHANGE_FILES_DEFAULT } from "@exchange/exchangeFilesModel";
import { InvitationTerms } from "@components/InvitationTerms";
import { LegalAgreementFieldset } from "@exchange/LegalAgreementFieldset";
import { RECEIPTS_DEFAULT } from "@psi/receiptsModel";
import { RUN_DIAGNOSTICS_DEFAULT } from "@psi/runDiagnosticsModel";
import { reviewValidation } from "@psi/inviterModel";

import { createAppMount } from "./renderApp";

import type { ReactNode } from "react";

// Words no screen could hold by itself, so a label found on one came from the
// one place the labels are held.
vi.mock("@alcove/consent/termsSettingLabels", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  LEGAL_AGREEMENT_LABELS: {
    reference: "Held label one",
    purpose: "Held label two",
    expirationDate: "Held label three",
  },
}));

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../utils/clientConfigMock")).consoleClientConfigMock(
    importOriginal,
  ),
);

const app = createAppMount();

afterEach(app.unmount);

const AGREEMENT = {
  reference: "MOU-2025-0042",
  purpose: "Program evaluation",
  expirationDate: "2099-12-31",
};

const csv = {
  fileName: "clients.csv",
  sizeBytes: 64,
  rawRows: [{ first_name: "Ann", last_name: "Lee", dob: "01/02/1990" }],
  columns: ["first_name", "last_name", "dob"],
  rowCount: 1,
};

const nothing = () => undefined;

const editor = editorWithTransport(
  editorWithLegalAgreement(editorFromCsv("Agency A", csv), {
    ...AGREEMENT,
    expirationDateIncomplete: false,
  }),
  "filedrop",
);

const screens: Array<[string, () => ReactNode]> = [
  [
    "the inviter's form",
    () =>
      createElement(AgreementTab, {
        editor,
        validation: reviewValidation(editor),
        onAgreement: nothing,
        backLabel: "Review & create",
        onBack: nothing,
      }),
  ],
  [
    "the inviter's review",
    () =>
      createElement(ConsoleReviewCreateSection, {
        editor,
        csv,
        problems: [],
        minting: false,
        sftpConnection: null,
        rendezvous: {
          configured: true,
          locator: "alcove",
          folderName: "alcove",
          sharesDataRoot: false,
          sharesDataRootUncertain: false,
        },
        exchangeFiles: EXCHANGE_FILES_DEFAULT,
        onExchangeFiles: nothing,
        connectionTuning: CONNECTION_TUNING_DEFAULT,
        onConnectionTuning: nothing,
        runDiagnostics: RUN_DIAGNOSTICS_DEFAULT,
        onRunDiagnostics: nothing,
        receipts: RECEIPTS_DEFAULT,
        onReceipts: nothing,
        onLifetime: nothing,
        onTransport: nothing,
        onAuthorConnection: nothing,
        onClearConnection: nothing,
        onReset: nothing,
        onCreate: nothing,
        onNavigate: nothing,
      }),
  ],
  [
    "the partner's first step",
    () =>
      createElement(InvitationTerms, {
        linkageTerms: {
          ...getDefaultLinkageTerms("County Health Department"),
          legalAgreement: AGREEMENT,
        },
        allowedRelays: undefined,
        perspective: "review",
      }),
  ],
  [
    "the partner's second step",
    () =>
      createElement(LegalAgreementFieldset, {
        agreement: { ...AGREEMENT, alteredForDisplay: false },
      }),
  ],
];

test.each(screens)(
  "%s takes the three agreement labels from the one place they are held",
  async (_screen, shown) => {
    app.render(shown());
    for (const label of Object.values(LEGAL_AGREEMENT_LABELS)) {
      expect(label).toMatch(/^Held label/);
      await expect.poll(() => app.container.textContent).toContain(label);
    }
  },
);
