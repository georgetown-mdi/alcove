/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  APPLY_TERMS_LABEL,
  ON_WINDOWS_ANSWER_TIMEOUT_MS,
  REVIEW_APPLIED_TERMS_LABEL,
  TERMS_APPLIED_TEXT,
  TERMS_APPLIED_WARNED_TEXT,
} from "@console/termsChangeRecoveryModel";
import { START_UNDER_WAY_HOLD } from "@psi/inviterModel";
import { TERMS_CHANGE_CASES } from "@alcove/consent/testing/termsChangeCases";
import { TERMS_SUMMARY_PARTS } from "@alcove/cli-contract";
import { TermsChangeRecovery } from "@console/TermsChangeRecovery";
import { relayedTermsChangeOf } from "@psi/jobClient/serverJobExchangeDriver";
import { termsChangeRows } from "@alcove/consent/termsChangeRows";

import { createAppMount } from "./renderApp";
import { expectWorkingFolderCommandPerShell } from "./workingFolderCommandBlocks";

import type { BackToEditing } from "@console/useOpenedConfiguration";
import type { TermsSummaryOutput } from "@alcove/cli-contract";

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
  review: { reviewApplied?: BackToEditing; reviewHeldReason?: string } = {},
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
      reviewApplied: () => Promise.resolve(undefined),
      ...review,
    }),
  );
  await page.getByRole("button", { name: APPLY_TERMS_LABEL }).click();
}

/** The rows on the page, each label with its sentences. */
const rowsShown = () =>
  [...app.container.querySelectorAll("dt")].map((label) => [
    label.textContent,
    label.nextElementSibling?.textContent,
  ]);

describe("TermsChangeRecovery: what the change is", () => {
  test.each(TERMS_CHANGE_CASES)(
    "shows the command line's own sentences before Apply: $change",
    async ({ sentences }) => {
      const summary = Object.fromEntries(
        TERMS_SUMMARY_PARTS.map((part) => [part, sentences[part] ?? []]),
      ) as TermsSummaryOutput;
      const termsChange = relayedTermsChangeOf({
        v: 1,
        type: "error",
        termsChange: {
          proposalWritten: true,
          otherTerms: ["not shown beside the sentences"],
          summary,
        },
      })!;
      stubApply({ status: "applied" });
      app.render(
        createElement(TermsChangeRecovery, {
          termsChange,
          jobId: JOB_ID,
          canApply: true,
          onApplied: () => undefined,
          onUnconfirmed: () => undefined,
          reviewApplied: () => Promise.resolve(undefined),
        }),
      );
      const apply = page.getByRole("button", { name: APPLY_TERMS_LABEL });
      await expect.element(apply).toBeVisible();
      expect(rowsShown()).toEqual(
        termsChangeRows(summary, "last").map(({ label, values, muted }) => [
          label,
          values?.join("") ?? muted,
        ]),
      );
      const [lastRow] = [...app.container.querySelectorAll("dd")].slice(-1);
      expect(
        lastRow.compareDocumentPosition(apply.element()) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(app.container.textContent).not.toContain("not shown beside");
    },
  );
});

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
    const reviewApplied = vi.fn<BackToEditing>();
    await applyProposal(undefined, {
      reviewApplied,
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
    expect(reviewApplied).not.toHaveBeenCalled();
  });

  test("the run stays, with the reason, while the file does not open for the review", async () => {
    stubApply({ status: "applied" });
    const notOpened = "There is no alcove.yaml in your working folder.";
    const reviewApplied = vi
      .fn<BackToEditing>()
      .mockResolvedValueOnce(notOpened)
      .mockResolvedValue(undefined);
    await applyProposal(undefined, { reviewApplied });
    const review = page.getByRole("button", {
      name: REVIEW_APPLIED_TERMS_LABEL,
    });
    await review.click();
    await expect.element(page.getByText(notOpened)).toBeVisible();

    await review.click();
    await expect.element(page.getByText(notOpened)).not.toBeInTheDocument();
    expect(reviewApplied.mock.calls).toEqual([
      [REVIEW_APPLIED_TERMS_LABEL],
      [REVIEW_APPLIED_TERMS_LABEL],
    ]);
  });
});

describe("TermsChangeRecovery: an apply not answered as applied", () => {
  test("names the command-line apply as a run with a terminal, for each shell", async () => {
    stubApply({ status: "error" });
    await applyProposal();

    await expect
      .element(
        page.getByText(
          "apply them from the command line with the command below",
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
    const announced = page.getByRole("status");
    await expect.element(announced).toMatchTextContent("with the command");
    expect(announced.element().textContent).not.toContain("docker");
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
    await expect
      .element(page.getByRole("status"))
      .toMatchTextContent("with the command below. Then");
    expect(app.container.textContent).not.toMatch(/docker|podman/i);
  });

  describe("while the console has not said whether it runs on Windows", () => {
    /** Every command shown since the test began. */
    let shown: Set<string>;
    let observer: MutationObserver;
    let startedAt: number;
    /** The fake time since the test began, which a matcher that polls moves
     * on by a little at each poll. */
    const elapsed = () => Date.now() - startedAt;

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      startedAt = Date.now();
      shown = new Set();
      observer = new MutationObserver(() => {
        for (const block of document.querySelectorAll("pre"))
          shown.add(block.textContent);
      });
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    });

    afterEach(() => {
      observer.disconnect();
      vi.useRealTimers();
    });

    /** Apply with `status` on a Windows console that says so once the returned
     * function is called. */
    async function applyUnanswered(
      status: string,
      onUnconfirmed?: () => void,
    ): Promise<() => void> {
      let answer = (): void => undefined;
      stubApply(
        { status },
        { configured: false, onWindows: true },
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      await applyProposal(onUnconfirmed);
      return answer;
    }

    /** {@link applyUnanswered} for an unconfirmed apply, once the page is told
     * of it, which does not wait for the answer. */
    async function applyUnconfirmed(): Promise<() => void> {
      let told = (): void => undefined;
      const unconfirmed = new Promise<void>((resolve) => {
        told = resolve;
      });
      const answer = await applyUnanswered("error", told);
      await unconfirmed;
      return answer;
    }

    const failure = () => page.getByRole("status");

    test("the failure shows once, when it says so", async () => {
      const answer = await applyUnconfirmed();
      await vi.advanceTimersByTimeAsync(ON_WINDOWS_ANSWER_TIMEOUT_MS / 2);
      expect(failure().element().textContent).toBe("");

      answer();
      await expect
        .element(failure())
        .toMatchTextContent("with the command below. Then");
      expect([...shown]).toEqual([
        'alcove terms apply "@alcove.proposed-terms"',
      ]);
      expect(app.container.textContent).not.toContain(
        "you paste between double quotes",
      );
    });

    test("the container's commands show after the time limit, and a later answer changes nothing", async () => {
      const answer = await applyUnconfirmed();
      await vi.advanceTimersByTimeAsync(ON_WINDOWS_ANSWER_TIMEOUT_MS / 2);
      expect(failure().element().textContent).toBe("");

      await vi.advanceTimersByTimeAsync(ON_WINDOWS_ANSWER_TIMEOUT_MS / 2);
      await expect
        .element(failure())
        .toMatchTextContent("with the command below for your system. Then");
      expect(elapsed()).toBeLessThan(ON_WINDOWS_ANSWER_TIMEOUT_MS * 1.5);
      const text = app.container.textContent;
      expect(text).toContain("docker run");

      answer();
      await vi.advanceTimersByTimeAsync(ON_WINDOWS_ANSWER_TIMEOUT_MS);
      expect(app.container.textContent).toBe(text);
      expect([...shown].join()).not.toContain("alcove terms apply");
    });

    test("a failure that names no command shows without the answer", async () => {
      await applyUnanswered("refused");
      await expect
        .element(failure())
        .toMatchTextContent("The command-line tool refused their terms");
      expect(elapsed()).toBeLessThan(ON_WINDOWS_ANSWER_TIMEOUT_MS);
      expect([...shown]).toEqual([]);
    });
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

      await expect.element(page.getByRole("status")).toMatchTextContent(/\w/);
      expect(onUnconfirmed).toHaveBeenCalledTimes(unconfirmed);
    },
  );
});
