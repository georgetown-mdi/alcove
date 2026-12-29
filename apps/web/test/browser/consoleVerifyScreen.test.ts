/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

// Load Mantine's stylesheet so components render with their real geometry.
import "@mantine/core/styles.css";

import {
  FINGERPRINT_SOURCE_NOTE,
  OWN_FINGERPRINT_LABEL,
  PARTNER_FINGERPRINT_LABEL,
} from "@components/PartyFingerprintFields";
import { ConsoleVerifyScreen } from "@console/ConsoleVerifyScreen";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { listenForStatus } from "./spokenStatus";

// The console's verify page, whose checks alcove record verify runs on the
// server: what the request sends, what the page announces and where focus
// lands, and that leaving the page closes a request still running.
vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../utils/clientConfigMock")).consoleClientConfigMock(
    importOriginal,
  ),
);

const FOLDER_ENTRIES = [
  { name: "alcove-record-1.json", kind: "file" },
  { name: "alcove-record-2.json", kind: "file" },
  { name: "clients.csv", kind: "file" },
  { name: "alcove-results-1.csv", kind: "file" },
  { name: "alcove-signing-identity.json", kind: "file" },
];

const VERIFIED_ANSWER = {
  status: 200,
  body: {
    status: "verdict",
    verdict: "verified",
    report: "VERIFIED: every check passed.",
    cliMessage: null,
  },
};

/** The job API at the global fetch boundary: the working-folder listing, the
 * input listing when `inputs` is given (else a 404), and `answer` to each
 * verify request once the test releases it. */
function stubJobApi(
  answer: { status: number; body: unknown } = VERIFIED_ANSWER,
  inputs?: unknown,
): {
  verifyBodies: Array<unknown>;
  verifySignals: Array<AbortSignal | undefined>;
  release: () => void;
} {
  const verifyBodies: Array<unknown> = [];
  const verifySignals: Array<AbortSignal | undefined> = [];
  let release = (): void => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const realFetch = window.fetch.bind(window);
  const jsonResponse = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  vi.stubGlobal(
    "fetch",
    (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (!url.startsWith("/api/jobs")) return realFetch(input, init);
      if (url.startsWith("/api/jobs/mounts/folder/entries"))
        return Promise.resolve(
          jsonResponse({
            configured: true,
            readable: true,
            entries: FOLDER_ENTRIES,
          }),
        );
      if (url === "/api/jobs/inputs" && inputs !== undefined)
        return Promise.resolve(jsonResponse(inputs));
      if (url === "/api/jobs/verify") {
        verifyBodies.push(
          JSON.parse(typeof init?.body === "string" ? init.body : "null"),
        );
        verifySignals.push(init?.signal ?? undefined);
        return held.then(() => jsonResponse(answer.body, answer.status));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    },
  );
  return { verifyBodies, verifySignals, release };
}

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  vi.unstubAllGlobals();
});

const chooseButton = (slotLabel: string) =>
  page.getByRole("button", { name: `Choose: ${slotLabel}`, exact: true });

async function pick(slotLabel: string, fileName: string): Promise<void> {
  await chooseButton(slotLabel).click();
  await page.getByRole("button", { name: `Use ${fileName}` }).click();
}

const RECORD_SLOT = "Exchange record or signed receipt";

async function pickRecordInputAndResult(): Promise<void> {
  await pick(RECORD_SLOT, "alcove-record-1.json");
  await pick("Your input CSV", "clients.csv");
  await pick("Your result CSV", "alcove-results-1.csv");
}

const verifyButton = () =>
  page.getByRole("button", { name: "Verify", exact: true });
const workingVerifyButton = () =>
  page.getByRole("button", { name: "Verify (working)", exact: true });
const statusLine = () => page.getByTestId("verify-status");

describe("the console verify page while a check runs", () => {
  test("withholds every input, and shows the verdict for the selection sent", async () => {
    const { verifyBodies, release } = stubJobApi();
    app.render(createElement(ConsoleVerifyScreen));

    await pickRecordInputAndResult();
    await verifyButton().click();

    await expect.element(statusLine()).toHaveTextContent("Checking...");
    for (const name of [
      `Choose: ${RECORD_SLOT}`,
      `Clear: ${RECORD_SLOT}`,
      "Choose: Your input CSV",
      "Clear: Your result CSV",
    ])
      await expect
        .element(page.getByRole("button", { name, exact: true }))
        .toBeDisabled();
    for (const label of [OWN_FINGERPRINT_LABEL, PARTNER_FINGERPRINT_LABEL])
      await expect.element(page.getByLabelText(label)).toBeDisabled();
    await expect
      .element(page.getByLabelText("How your file separates fields"))
      .toBeDisabled();
    await expect
      .element(workingVerifyButton())
      .toHaveAttribute("aria-disabled", "true");
    (workingVerifyButton().element() as HTMLElement).click();

    release();

    await expect
      .element(page.getByText("VERIFIED: every check passed.", { exact: true }))
      .toBeInTheDocument();
    expect(verifyBodies).toHaveLength(1);
    expect(verifyBodies[0]).toMatchObject({
      files: {
        record: ["alcove-record-1.json"],
        input: ["clients.csv"],
        result: ["alcove-results-1.csv"],
      },
    });
    await expect
      .element(page.getByText("alcove-record-1.json", { exact: true }))
      .toBeInTheDocument();
    await expect.element(chooseButton(RECORD_SLOT)).toBeEnabled();
  });

  test("keeps the focus on Verify until the verdict takes it, and says nothing after the verdict", async () => {
    const { release } = stubJobApi();
    app.render(createElement(ConsoleVerifyScreen));
    await pick(RECORD_SLOT, "alcove-record-1.json");
    await expect.element(verifyButton()).toBeEnabled();
    const listening = listenForStatus();
    onTestFinished(() => listening.stop());

    await verifyButton().click();
    await expect.element(workingVerifyButton()).toHaveFocus();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(document.activeElement).toBe(workingVerifyButton().element());

    release();
    await expect.element(page.getByTestId("verdict")).toHaveFocus();
    await expect.element(statusLine()).toHaveTextContent("Ready to verify.");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(listening.heard()).toEqual(["Checking..."]);
  });

  test("closes the request when the page is left mid-check, and shows nothing", async () => {
    const { verifySignals, release } = stubJobApi();
    app.render(createElement(ConsoleVerifyScreen));

    await pick(RECORD_SLOT, "alcove-record-1.json");
    await verifyButton().click();
    await expect.element(statusLine()).toHaveTextContent("Checking...");
    expect(verifySignals).toHaveLength(1);
    expect(verifySignals[0]?.aborted).toBe(false);

    app.unmount();
    expect(verifySignals[0]?.aborted).toBe(true);

    release();
    await flushPendingUpdates();
    expect(document.body.textContent).not.toContain(
      "VERIFIED: every check passed.",
    );
  });
});

describe("the console verify page's fingerprints", () => {
  test("sends the fingerprint in each party's box, and says where to get them", async () => {
    const { verifyBodies, release } = stubJobApi();
    release();
    app.render(createElement(ConsoleVerifyScreen));

    await expect
      .element(page.getByText(FINGERPRINT_SOURCE_NOTE))
      .toBeInTheDocument();
    await pick(RECORD_SLOT, "alcove-record-1.json");
    await page.getByLabelText(OWN_FINGERPRINT_LABEL).fill("one");
    await page.getByLabelText(PARTNER_FINGERPRINT_LABEL).fill("other");
    await verifyButton().click();
    await expect
      .element(page.getByText("VERIFIED: every check passed.", { exact: true }))
      .toBeInTheDocument();
    expect(verifyBodies[0]).toMatchObject({
      partnerFingerprints: ["one", "other"],
    });

    await page.getByLabelText(OWN_FINGERPRINT_LABEL).fill("");
    await expect
      .element(page.getByText("VERIFIED: every check passed.", { exact: true }))
      .not.toBeInTheDocument();
  });
});

describe("the console verify page's field delimiter", () => {
  test("starts on the configuration's delimiter, sending none, and returns to it", async () => {
    const { verifyBodies, release } = stubJobApi();
    release();
    app.render(createElement(ConsoleVerifyScreen));

    await pickRecordInputAndResult();
    const select = page.getByLabelText("How your file separates fields");
    await expect.element(select).toHaveValue("configured");
    await expect
      .element(
        select.getByRole("option", {
          name: "As the configuration you choose sets it (comma if none)",
        }),
      )
      .toBeInTheDocument();

    const verifyAndWait = async (): Promise<void> => {
      await verifyButton().click();
      await expect
        .element(
          page.getByText("VERIFIED: every check passed.", { exact: true }),
        )
        .toBeInTheDocument();
    };

    await verifyAndWait();
    expect(verifyBodies[0]).not.toHaveProperty("csvDelimiter");

    await select.selectOptions(";");
    await verifyAndWait();
    expect(verifyBodies[1]).toMatchObject({ csvDelimiter: ";" });

    await select.selectOptions("configured");
    await verifyAndWait();
    expect(verifyBodies).toHaveLength(3);
    expect(verifyBodies[2]).not.toHaveProperty("csvDelimiter");
  });
});

describe("the console verify page's line where the separator is refused", () => {
  const MISSING = "To verify, enter the field separator your file uses.";

  test("asks for it, and says so and what follows only outside the field", async () => {
    stubJobApi();
    app.render(createElement(ConsoleVerifyScreen));
    await pickRecordInputAndResult();
    await expect.element(statusLine()).toHaveTextContent("Ready to verify.");
    const listening = listenForStatus();
    onTestFinished(() => listening.stop());

    await page
      .getByLabelText("How your file separates fields")
      .selectOptions("Other");
    await expect.element(statusLine()).toHaveTextContent(MISSING);
    await expect.element(verifyButton()).toBeDisabled();
    await expect.poll(() => listening.heard()).toEqual([MISSING]);

    await userEvent.click(page.getByLabelText("Field separator character"));
    await userEvent.keyboard("ab");
    await expect.element(statusLine()).toHaveTextContent(MISSING);
    await userEvent.keyboard("{Backspace}{Backspace}|");
    await expect.element(statusLine()).toHaveTextContent("Ready to verify.");
    await expect.element(verifyButton()).toBeEnabled();
    await flushPendingUpdates();
    expect(listening.heard()).toEqual([MISSING]);

    await userEvent.tab();
    await expect
      .poll(() => listening.heard())
      .toEqual([MISSING, "Ready to verify."]);
  });
});

describe("the console verify page's announcements and focus", () => {
  test("returns focus to the slot's Choose button after a pick and after a Clear", async () => {
    stubJobApi();
    app.render(createElement(ConsoleVerifyScreen));

    const identitySlot = "Your signing key (--identity-file)";
    await pick(identitySlot, "alcove-signing-identity.json");
    await expect.element(chooseButton(identitySlot)).toHaveFocus();

    await page
      .getByRole("button", { name: `Clear: ${identitySlot}`, exact: true })
      .click();
    await expect.element(chooseButton(identitySlot)).toHaveFocus();
  });

  test("states what to choose in a polite status region, as shown", async () => {
    stubJobApi();
    app.render(createElement(ConsoleVerifyScreen));

    const line = "Choose the exchange record or signed receipt to verify.";
    await expect.element(statusLine()).toHaveTextContent(line);
    const region = page.getByTestId("inputs-announcement");
    await expect.element(region).toHaveTextContent(line);
    await expect.element(region).toHaveAttribute("role", "status");
  });

  test("keeps a failed verdict's report outside the alert", async () => {
    const report = "VERIFICATION FAILED\n  commitment: does not match";
    const { release } = stubJobApi({
      status: 200,
      body: { status: "verdict", verdict: "failed", report, cliMessage: null },
    });
    release();
    app.render(createElement(ConsoleVerifyScreen));

    await pick(RECORD_SLOT, "alcove-record-1.json");
    await verifyButton().click();

    await expect
      .element(
        page.getByTestId("verdict").getByText(/commitment: does not match/),
      )
      .toBeInTheDocument();
    const alerts = [...document.querySelectorAll('[role="alert"]')];
    expect(
      alerts.some((alert) => alert.textContent.includes("Verification failed")),
    ).toBe(true);
    for (const alert of alerts)
      expect(alert.textContent).not.toContain("does not match");
  });

  test("names the slot whose file is no longer in the folder", async () => {
    const { release } = stubJobApi({
      status: 400,
      body: { reason: "file-not-in-folder", field: "identityFile" },
    });
    release();
    app.render(createElement(ConsoleVerifyScreen));

    await pick(RECORD_SLOT, "alcove-record-1.json");
    await pick(
      "Your signing key (--identity-file)",
      "alcove-signing-identity.json",
    );
    await verifyButton().click();

    await expect
      .element(
        page.getByText(
          'The file chosen for "Your signing key" is not in your working folder. Choose it again, then verify again.',
          { exact: true },
        ),
      )
      .toBeInTheDocument();
  });
});

describe("the console verify page's input folder", () => {
  const inputListing = {
    configured: true,
    readable: true,
    files: [
      { name: "cohort.csv", sizeBytes: 64, modifiedAt: 1_700_000_000_000 },
    ],
    separateFromWorkingFolder: true,
  };
  const inputFolderButton = () =>
    page.getByRole("button", {
      name: "Choose from your input folder: Your input CSV",
      exact: true,
    });

  test("offers the input folder's files, and sends the one chosen by name", async () => {
    const { verifyBodies, release } = stubJobApi(VERIFIED_ANSWER, inputListing);
    release();
    app.render(createElement(ConsoleVerifyScreen));

    await pick(RECORD_SLOT, "alcove-record-1.json");
    await inputFolderButton().click();
    await page.getByRole("button", { name: "Use cohort.csv" }).click();
    await expect
      .element(page.getByText("cohort.csv (input folder)", { exact: true }))
      .toBeInTheDocument();
    await page
      .getByRole("button", {
        name: "Choose: Your result CSV",
        exact: true,
      })
      .click();
    await page
      .getByRole("button", { name: "Use alcove-results-1.csv" })
      .click();
    await verifyButton().click();

    await expect
      .element(page.getByText("VERIFIED: every check passed.", { exact: true }))
      .toBeInTheDocument();
    expect(verifyBodies).toEqual([
      {
        files: {
          record: ["alcove-record-1.json"],
          result: ["alcove-results-1.csv"],
        },
        inputFile: { name: "cohort.csv" },
      },
    ]);
  });

  test("says that it is ready once the record is chosen", async () => {
    stubJobApi();
    app.render(createElement(ConsoleVerifyScreen));
    await expect.element(verifyButton()).toBeInTheDocument();
    const listening = listenForStatus();
    onTestFinished(() => listening.stop());
    await pick(RECORD_SLOT, "alcove-record-1.json");
    await expect.poll(() => listening.heard().at(-1)).toBe("Ready to verify.");
  });

  test("keeps offering the input folder while a listing refresh is pending and after one fails", async () => {
    stubJobApi(VERIFIED_ANSWER, inputListing);
    const answered = window.fetch.bind(window);
    let failRefresh = (): void => {};
    const refreshFails = new Promise<void>((resolve) => {
      failRefresh = resolve;
    });
    let inputsRequests = 0;
    vi.stubGlobal(
      "fetch",
      (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
        String(input) === "/api/jobs/inputs" && ++inputsRequests > 1
          ? refreshFails.then(() => new Response(null, { status: 500 }))
          : answered(input, init),
    );
    app.render(createElement(ConsoleVerifyScreen));

    await expect.element(inputFolderButton()).toBeInTheDocument();
    await inputFolderButton().click();
    await expect
      .element(page.getByText("Loading your input folder...", { exact: true }))
      .toBeInTheDocument();
    await expect.element(inputFolderButton()).toBeInTheDocument();

    failRefresh();
    await expect
      .element(
        page.getByText("Could not read your input folder", { exact: true }),
      )
      .toBeInTheDocument();
    await expect.element(inputFolderButton()).toBeInTheDocument();
  });
});
