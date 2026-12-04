/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

// Load Mantine's stylesheet so components render with their real geometry.
import "@mantine/core/styles.css";

import { ConsoleVerifyScreen } from "@console/ConsoleVerifyScreen";

import { createAppMount, flushPendingUpdates } from "./renderApp";

// The console's verify page while alcove verify-receipt runs on the server:
// every input is withheld, so the verdict that comes back is shown against
// the selection it was asked for.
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
];

/** The job API at the global fetch boundary: the working-folder listing, and
 * a verify answer held until the test releases it. */
function stubJobApi(): {
  verifyBodies: Array<unknown>;
  release: () => void;
} {
  const verifyBodies: Array<unknown> = [];
  let release = (): void => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const realFetch = window.fetch.bind(window);
  const jsonResponse = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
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
      if (url === "/api/jobs/verify") {
        verifyBodies.push(
          JSON.parse(typeof init?.body === "string" ? init.body : "null"),
        );
        return held.then(() =>
          jsonResponse({
            status: "verdict",
            verdict: "verified",
            report: "VERIFIED: every check passed.",
            cliMessage: null,
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    },
  );
  return { verifyBodies, release };
}

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  vi.unstubAllGlobals();
});

async function pick(slotLabel: string, fileName: string): Promise<void> {
  await page.getByRole("button", { name: `Choose: ${slotLabel}` }).click();
  await page.getByRole("button", { name: `Use ${fileName}` }).click();
}

describe("the console verify page while a check runs", () => {
  test("withholds every input, and shows the verdict for the selection sent", async () => {
    const { verifyBodies, release } = stubJobApi();
    app.render(createElement(ConsoleVerifyScreen));

    await pick("Exchange record or signed receipt", "alcove-record-1.json");
    await pick("Your input CSV", "clients.csv");
    await pick("Your result CSV", "alcove-results-1.csv");
    await page.getByRole("button", { name: "Verify", exact: true }).click();

    await expect
      .element(page.getByText("Checking...", { exact: true }))
      .toBeInTheDocument();
    for (const name of [
      "Choose: Exchange record or signed receipt",
      "Clear: Exchange record or signed receipt",
      "Choose: Your input CSV",
      "Clear: Your result CSV",
      "Verify",
    ])
      await expect
        .element(page.getByRole("button", { name, exact: true }))
        .toBeDisabled();
    await expect
      .element(page.getByLabelText("Your partner's certificate fingerprint"))
      .toBeDisabled();
    await expect
      .element(page.getByLabelText("How your file separates fields"))
      .toBeDisabled();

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
    await expect
      .element(
        page.getByRole("button", {
          name: "Choose: Exchange record or signed receipt",
        }),
      )
      .toBeEnabled();
  });
});
