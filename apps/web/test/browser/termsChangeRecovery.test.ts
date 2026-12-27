/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  APPLY_TERMS_LABEL,
  REVIEW_APPLIED_TERMS_LABEL,
  TERMS_APPLIED_TEXT,
  TERMS_APPLIED_WARNED_TEXT,
} from "@console/termsChangeRecoveryModel";
import { START_UNDER_WAY_HOLD } from "@console/mountedConfiguration";
import { TermsChangeRecovery } from "@console/TermsChangeRecovery";

import { createAppMount } from "./renderApp";
import { expectWorkingFolderCommandPerShell } from "./workingFolderCommandBlocks";

const JOB_ID = "job-1";

const app = createAppMount();

afterEach(() => {
  app.unmount();
  vi.unstubAllGlobals();
});

/** The console's apply endpoint, answering `body`, on a console that reports
 * `rendezvous` once `rendezvousHeld` settles. */
function stubApply(
  body: object,
  rendezvous: object = { configured: false },
  rendezvousHeld: Promise<void> = Promise.resolve(),
): void {
  const answers: Record<string, object | undefined> = {
    [`/api/jobs/${JOB_ID}/apply-terms`]: body,
    "/api/jobs/rendezvous": rendezvous,
  };
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      const answer = answers[url];
      if (answer === undefined) throw new Error(`unexpected request ${url}`);
      if (url === "/api/jobs/rendezvous") await rendezvousHeld;
      return new Response(JSON.stringify(answer), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  );
}

/** Render the recovery over a proposal the console can apply, and apply it. */
async function applyProposal(
  onUnconfirmed: () => void = () => undefined,
  review: { onReviewApplied?: () => void; reviewHeldReason?: string } = {},
): Promise<void> {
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
      onUnconfirmed,
      onReviewApplied: () => undefined,
      ...review,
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

  test("the applied terms cannot be reviewed while a start is under way", async () => {
    stubApply({ status: "applied" });
    const onReviewApplied = vi.fn();
    await applyProposal(undefined, {
      onReviewApplied,
      reviewHeldReason: START_UNDER_WAY_HOLD,
    });

    const review = page.getByRole("button", {
      name: REVIEW_APPLIED_TERMS_LABEL,
    });
    await expect.element(review).toBeDisabled();
    await expect
      .element(review)
      .toHaveAccessibleDescription(START_UNDER_WAY_HOLD);
    await review.click({ force: true });
    expect(onReviewApplied).not.toHaveBeenCalled();
  });
});

describe("TermsChangeRecovery: an apply not answered as applied", () => {
  test("names the command-line apply as a run with a terminal, for each shell", async () => {
    stubApply({ status: "error" });
    await applyProposal();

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
      " apply @alcove.proposed-terms",
      { interactive: true },
    );
    // The announced sentence stays the sentence alone.
    expect(page.getByRole("status").element().textContent).not.toContain(
      "docker",
    );
  });

  test("names the installed alcove in PowerShell, and no container, on Windows", async () => {
    stubApply({ status: "error" }, { configured: false, onWindows: true });
    await applyProposal();

    await expect
      .element(page.getByText('alcove terms apply "@alcove.proposed-terms"'))
      .toBeInTheDocument();
    expect(app.container.textContent).toContain(
      "In PowerShell, from your working folder:",
    );
    expect(page.getByRole("status").element().textContent).toContain(
      "with the command below. Then",
    );
    expect(app.container.textContent).not.toMatch(/docker|podman/i);
  });

  test("shows the failure once, after the console says it runs on Windows", async () => {
    let answerRendezvous = (): void => undefined;
    stubApply(
      { status: "error" },
      { configured: false, onWindows: true },
      new Promise((resolve) => {
        answerRendezvous = resolve;
      }),
    );
    const shown = new Set<string>();
    const observer = new MutationObserver(() => {
      for (const block of document.querySelectorAll("pre"))
        shown.add(block.textContent);
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    try {
      await applyProposal();
      // Time for the apply's answer, which is not held, to be handled.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(page.getByRole("status").query()).toBeNull();

      answerRendezvous();
      await expect
        .element(page.getByRole("status"))
        .toMatchTextContent("with the command below. Then");
    } finally {
      observer.disconnect();
    }
    expect([...shown]).toEqual(['alcove terms apply "@alcove.proposed-terms"']);
  });

  test.each([
    { status: "error", unconfirmed: 1 },
    { status: "refused", unconfirmed: 0 },
    { status: "proposal-changed", unconfirmed: 0 },
  ])(
    "tells the page of an unconfirmed apply $unconfirmed times on $status",
    async ({ status, unconfirmed }) => {
      stubApply({ status });
      const onUnconfirmed = vi.fn();
      await applyProposal(onUnconfirmed);

      await expect.element(page.getByRole("status")).toBeInTheDocument();
      expect(onUnconfirmed).toHaveBeenCalledTimes(unconfirmed);
    },
  );
});
