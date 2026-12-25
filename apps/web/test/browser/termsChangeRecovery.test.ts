/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  APPLY_TERMS_LABEL,
  TERMS_APPLIED_TEXT,
  TERMS_APPLIED_WARNED_TEXT,
} from "@console/termsChangeRecoveryModel";
import { TermsChangeRecovery } from "@console/TermsChangeRecovery";

import { createAppMount } from "./renderApp";
import { expectWorkingFolderCommandPerShell } from "./workingFolderCommandBlocks";

const JOB_ID = "job-1";

const app = createAppMount();

afterEach(() => {
  app.unmount();
  vi.unstubAllGlobals();
});

/** The console's apply endpoint, answering `body`. */
function stubApply(body: object): void {
  vi.stubGlobal("fetch", (input: RequestInfo | URL): Promise<Response> => {
    if (String(input) !== `/api/jobs/${JOB_ID}/apply-terms`)
      return Promise.reject(new Error(`unexpected request ${String(input)}`));
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
  });
}

/** The console's apply endpoint, answering that the apply did not complete,
 * an outcome whose copy names the command-line apply. */
function stubApplyError(): void {
  stubApply({ status: "error" });
}

/** Render the recovery over a proposal the console can apply, and apply it. */
async function applyProposal(): Promise<void> {
  app.render(
    createElement(TermsChangeRecovery, {
      termsChange: {
        proposalWritten: true,
        delta: {
          received: undefined,
          sent: undefined,
          partnerDeduplicate: undefined,
          otherTerms: ["legal agreement"],
        },
      },
      jobId: JOB_ID,
      canApply: true,
      onApplied: () => undefined,
      onReviewApplied: () => undefined,
    }),
  );
  await page.getByRole("button", { name: APPLY_TERMS_LABEL }).click();
}

describe("TermsChangeRecovery: an applied change", () => {
  test("shows the CLI's warning, and no instruction to start again", async () => {
    stubApply({ status: "applied", cliWarning: "every run will be refused" });
    await applyProposal();

    await expect
      .element(page.getByText(TERMS_APPLIED_WARNED_TEXT))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "The command line warned while applying the update. Every run will " +
            "be refused.",
        ),
      )
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(TERMS_APPLIED_TEXT);
  });

  test("shows no warning where the CLI gave none", async () => {
    stubApply({ status: "applied" });
    await applyProposal();

    await expect
      .element(page.getByText(TERMS_APPLIED_TEXT))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain("The command line warned");
  });
});

describe("TermsChangeRecovery: applying the change from the command line", () => {
  test("names the apply as a run with a terminal, for each shell", async () => {
    stubApplyError();
    app.render(
      createElement(TermsChangeRecovery, {
        termsChange: {
          proposalWritten: true,
          delta: {
            received: undefined,
            sent: undefined,
            partnerDeduplicate: undefined,
            otherTerms: ["legal agreement"],
          },
        },
        jobId: JOB_ID,
        canApply: true,
        onApplied: () => undefined,
        onReviewApplied: () => undefined,
      }),
    );

    await page.getByRole("button", { name: APPLY_TERMS_LABEL }).click();

    await expect
      .element(
        page.getByText(
          "apply it from the command line with the command below",
          {
            exact: false,
          },
        ),
      )
      .toBeInTheDocument();
    const blocks = expectWorkingFolderCommandPerShell(
      app.container,
      `apply @${JOB_ID}/alcove.proposed-terms`,
      { interactive: true },
    );
    expect(blocks.windows).toMatch(
      new RegExp(` apply "@${JOB_ID}/alcove\\.proposed-terms"$`),
    );
    // The announced sentence stays the sentence alone.
    expect(page.getByRole("status").element().textContent).not.toContain(
      "docker",
    );
  });

  test("names the proposal beside alcove.yaml for a run of the working folder's own file", async () => {
    stubApplyError();
    app.render(
      createElement(TermsChangeRecovery, {
        termsChange: {
          proposalWritten: true,
          delta: {
            received: undefined,
            sent: undefined,
            partnerDeduplicate: undefined,
            otherTerms: ["legal agreement"],
          },
        },
        jobId: JOB_ID,
        canApply: true,
        inWorkingFolder: true,
        onApplied: () => undefined,
        onReviewApplied: () => undefined,
      }),
    );

    await page.getByRole("button", { name: APPLY_TERMS_LABEL }).click();

    await expect
      .element(
        page.getByText(
          "apply it from the command line with the command below",
          {
            exact: false,
          },
        ),
      )
      .toBeInTheDocument();
    expectWorkingFolderCommandPerShell(
      app.container,
      " apply alcove.proposed-terms",
      { interactive: true },
    );
    expect(app.container.textContent).not.toContain(`@${JOB_ID}/`);
  });
});
