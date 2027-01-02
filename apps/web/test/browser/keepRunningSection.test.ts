/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  captureInstallPrompt,
  resetInstallPromptForTest,
} from "@utils/installPrompt";
import { KeepRunningSection } from "@recurring/KeepRunningSection";
import { checkWorkingFolder } from "@recurring/readinessCheck";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { expectNoAccessibilityViolations } from "./accessibilityRules";
import { expectNoAxeViolations } from "./axeScan";

import type {
  FolderReadiness,
  SignalingReadiness,
} from "@recurring/keepRunningModel";
import type { ReadinessCheckDependencies } from "@recurring/readinessCheck";

// The keep-running section of a scheduled exchange's page: the install button
// shown only where the browser offered to install, the checklist, and the
// readiness check's result states, with the platform readings injected. The
// folder check runs against real origin-private directory handles.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

const app = createAppMount();

const FOLDERS: Array<string> = [];

afterEach(async () => {
  app.unmount();
  resetInstallPromptForTest();
  vi.restoreAllMocks();
  const root = await navigator.storage.getDirectory();
  for (const name of FOLDERS.splice(0))
    await root.removeEntry(name, { recursive: true }).catch(() => undefined);
});

function scheduledRecord(
  workingDirectoryHandle?: FileSystemDirectoryHandle,
  signalingHost = "signaling.example.org",
) {
  const anchor = new Date(Date.now() + 3_600_000).toISOString();
  return buildManagedExchangeRecord({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: {
        channel: "webrtc",
        host: signalingHost,
        port: 3000,
        path: "/api/",
      },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "inviter",
    sharedSecret: "A".repeat(43),
    schedule: {
      anchor,
      intervalDays: 1,
      windowSeconds: 10_800,
      nextWindow: anchor,
      consecutiveMisses: 0,
    },
    ...(workingDirectoryHandle !== undefined ? { workingDirectoryHandle } : {}),
  });
}

function readings(
  folder: FolderReadiness,
  signaling: Extract<SignalingReadiness, "answered" | "noAnswer" | "offline">,
  installed: boolean,
): ReadinessCheckDependencies {
  return {
    isInstalledRuntime: () => installed,
    isOnline: () => signaling !== "offline",
    isOnlineByRequests: () => signaling !== "offline",
    pageProtocol: () => window.location.protocol,
    probeSignalingServer: () => Promise.resolve(signaling === "answered"),
    requestOwnOrigin: () => Promise.resolve("reached"),
    recordNetworkReached: () => undefined,
    checkWorkingFolder: () => Promise.resolve(folder),
  };
}

async function folderNamed(name: string, withInput: boolean) {
  FOLDERS.push(name);
  const folder = await (
    await navigator.storage.getDirectory()
  ).getDirectoryHandle(name, { create: true });
  if (withInput) await folder.getFileHandle("input.csv", { create: true });
  return folder;
}

const installButton = () =>
  page.getByRole("button", { name: "Install Alcove" });

describe("the install offer", () => {
  test("is a button once the browser offers to install, and prompts on press", async () => {
    captureInstallPrompt(window);
    app.render(
      createElement(KeepRunningSection, {
        record: scheduledRecord(),
        isInstalledRuntime: () => false,
      }),
    );
    expect(installButton().query()).toBeNull();
    await expect
      .element(page.getByText("click the install icon", { exact: false }))
      .toBeInTheDocument();

    const prompt = vi.fn(() => Promise.resolve());
    const offer = Object.assign(
      new Event("beforeinstallprompt", { cancelable: true }),
      { prompt, userChoice: Promise.resolve({ outcome: "dismissed" }) },
    );
    window.dispatchEvent(offer);
    expect(offer.defaultPrevented).toBe(true);
    await expect.element(installButton()).toBeInTheDocument();
    expectNoAccessibilityViolations(app.container);
    await expectNoAxeViolations(app.container);

    await installButton().click();
    expect(prompt).toHaveBeenCalledTimes(1);
    await expect
      .element(
        page.getByText("You closed the install prompt", { exact: false }),
      )
      .toBeInTheDocument();
    expect(installButton().query()).toBeNull();
  });

  test("leaves an offer made on a page without the button to the browser, and points a page opened later at the browser's menu", async () => {
    captureInstallPrompt(window);
    app.render(createElement("p", null, "Another page"));
    const prompt = vi.fn(() => Promise.resolve());
    const offer = Object.assign(
      new Event("beforeinstallprompt", { cancelable: true }),
      { prompt, userChoice: Promise.resolve({ outcome: "accepted" }) },
    );
    window.dispatchEvent(offer);
    expect(offer.defaultPrevented).toBe(false);

    app.render(
      createElement(KeepRunningSection, {
        record: scheduledRecord(),
        isInstalledRuntime: () => false,
      }),
    );
    await expect
      .element(page.getByText("click the install icon", { exact: false }))
      .toBeInTheDocument();
    expect(installButton().query()).toBeNull();
    expect(prompt).not.toHaveBeenCalled();
  });

  test("points at the browser's menu when the browser refuses the prompt", async () => {
    captureInstallPrompt(window);
    app.render(
      createElement(KeepRunningSection, {
        record: scheduledRecord(),
        isInstalledRuntime: () => false,
      }),
    );
    await expect
      .element(page.getByText("click the install icon", { exact: false }))
      .toBeInTheDocument();
    window.dispatchEvent(
      Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
        prompt: () =>
          Promise.reject(
            new DOMException("already shown", "InvalidStateError"),
          ),
        userChoice: Promise.resolve({ outcome: "accepted" }),
      }),
    );
    await installButton().click();
    await expect
      .element(page.getByText("click the install icon", { exact: false }))
      .toBeInTheDocument();
    expect(installButton().query()).toBeNull();
  });

  test("in Safari is its own steps and how the exchange gets to the app", async () => {
    app.render(
      createElement(KeepRunningSection, {
        record: scheduledRecord(),
        isInstalledRuntime: () => false,
        browser: "safari",
      }),
    );
    await expect
      .element(page.getByText("File > Add to Dock", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Import a file", { exact: false }))
      .toBeInTheDocument();
    expect(
      page.getByText("click the install icon", { exact: false }).query(),
    ).toBeNull();
  });

  test("is withheld in the installed app", async () => {
    captureInstallPrompt(window);
    app.render(
      createElement(KeepRunningSection, {
        record: scheduledRecord(),
        isInstalledRuntime: () => true,
      }),
    );
    await expect.element(page.getByText("Keep it running")).toBeInTheDocument();
    window.dispatchEvent(
      Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
        prompt: () => Promise.resolve(),
        userChoice: Promise.resolve({ outcome: "accepted" }),
      }),
    );
    await flushPendingUpdates();
    expect(installButton().query()).toBeNull();
    expect(
      page.getByText(/install Alcove|is the installed/i).query(),
    ).toBeNull();
  });

  test("points at the installed app once installed from this page", async () => {
    captureInstallPrompt(window);
    app.render(
      createElement(KeepRunningSection, {
        record: scheduledRecord(),
        isInstalledRuntime: () => false,
      }),
    );
    window.dispatchEvent(new Event("appinstalled"));
    await expect
      .element(page.getByText("Alcove is installed.", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Import a file", { exact: false }))
      .not.toBeInTheDocument();
  });
});

describe("the keep-running checklist", () => {
  test("lists what an unattended run needs, marking what this page can see", async () => {
    app.render(
      createElement(KeepRunningSection, {
        record: scheduledRecord(),
        isInstalledRuntime: () => false,
      }),
    );
    const items = page.getByRole("listitem");
    await expect.element(items.first()).toBeInTheDocument();
    const texts = items.elements().map((item) => item.textContent);
    expect(texts).toHaveLength(5);
    expect(texts[0]).toContain("start at sign-in");
    expect(texts[1]).toContain("awake and online");
    expect(texts[2]).toContain("not an Incognito or Guest window");
    expect(texts[3]).toContain("input.csv");
    expect(texts[3]).toContain("Not yet.");
    expect(texts[4]).toContain(
      "open this exchange in the installed app and choose Notify me between " +
        "visits there",
    );
    expect(
      page.getByRole("button", { name: "Notify me between visits" }).query(),
    ).toBeNull();
    expectNoAccessibilityViolations(app.container);
    await expectNoAxeViolations(app.container);
  });

  test("ends with the notifications switch, off, in the installed app", async () => {
    // Headless Chromium reports the permission as refused.
    vi.spyOn(Notification, "permission", "get").mockReturnValue("default");
    app.render(
      createElement(KeepRunningSection, {
        record: scheduledRecord(),
        isInstalledRuntime: () => true,
      }),
    );
    const last = page.getByRole("listitem").nth(4);
    await expect
      .element(
        last.getByText("hear when a scheduled run finishes", { exact: false }),
      )
      .toBeInTheDocument();
    await expect
      .element(last.getByRole("button", { name: "Notify me between visits" }))
      .toBeInTheDocument();
    expectNoAccessibilityViolations(app.container);
    await expectNoAxeViolations(app.container);
  });
});

describe("the readiness check", () => {
  test("a ready browser reads as ready, and names what it did not check", async () => {
    app.render(
      createElement(KeepRunningSection, {
        record: scheduledRecord(),
        isInstalledRuntime: () => true,
        readinessCheck: readings("ready", "answered", true),
      }),
    );
    await page
      .getByRole("button", { name: "Check readiness for next window" })
      .click();
    await expect
      .element(page.getByRole("status"))
      .toMatchTextContent(/^Ready for the next window/);
    await expect
      .element(
        page.getByText("This browser connected to the coordination server."),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("does not contact your partner", { exact: false }),
      )
      .toBeInTheDocument();
    expect(page.getByRole("alert").query()).toBeNull();
    expectNoAccessibilityViolations(app.container);
    await expectNoAxeViolations(app.container);
  });

  test("each failing reading names its remedy", async () => {
    app.render(
      createElement(KeepRunningSection, {
        record: scheduledRecord(),
        isInstalledRuntime: () => false,
        readinessCheck: readings("inputMissing", "noAnswer", false),
      }),
    );
    await page
      .getByRole("button", { name: "Check readiness for next window" })
      .click();
    await expect
      .element(page.getByRole("status"))
      .toMatchTextContent(/^Not ready for the next window/);
    await expect
      .element(page.getByText("This page is a browser tab", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("The folder has no file named input.csv", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "This browser could not connect to the coordination server",
          {
            exact: false,
          },
        ),
      )
      .toBeInTheDocument();
    expectNoAccessibilityViolations(app.container);
    await expectNoAxeViolations(app.container);
  });

  test("an offline browser is told to connect", async () => {
    app.render(
      createElement(KeepRunningSection, {
        record: scheduledRecord(),
        isInstalledRuntime: () => true,
        readinessCheck: readings("ready", "offline", true),
      }),
    );
    await page
      .getByRole("button", { name: "Check readiness for next window" })
      .click();
    await expect
      .element(page.getByText("This device is offline", { exact: false }))
      .toBeInTheDocument();
  });

  test("a saved address a run refuses is reported, and no server is contacted", async () => {
    const probe = vi.fn(() => Promise.resolve(true));
    app.render(
      createElement(KeepRunningSection, {
        record: scheduledRecord(undefined, "a@b"),
        isInstalledRuntime: () => true,
        readinessCheck: {
          ...readings("ready", "answered", true),
          probeSignalingServer: probe,
        },
      }),
    );
    await page
      .getByRole("button", { name: "Check readiness for next window" })
      .click();
    await expect
      .element(
        page.getByText(
          "The coordination server address this exchange saved cannot be used",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "Change the coordination server under Connection settings",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    expect(probe).not.toHaveBeenCalled();
  });
});

describe("the folder check", () => {
  test("a held folder holding input.csv is ready", async () => {
    const folder = await folderNamed("keep-running-ready", true);
    await expect(checkWorkingFolder(folder)).resolves.toBe("ready");
  });

  test("a held folder without input.csv is missing its input", async () => {
    const folder = await folderNamed("keep-running-empty", false);
    await expect(checkWorkingFolder(folder)).resolves.toBe("inputMissing");
  });

  test("no held folder is none", async () => {
    await expect(checkWorkingFolder(undefined)).resolves.toBe("none");
  });

  test("a permission no longer granted is reported without a prompt", async () => {
    const folder = await folderNamed("keep-running-revoked", true);
    const request = vi.fn();
    await expect(
      checkWorkingFolder(folder, {
        query: () => Promise.resolve("prompt"),
        request,
      }),
    ).resolves.toBe("notGranted");
    expect(request).not.toHaveBeenCalled();
  });

  test("a denied permission is reported without a prompt", async () => {
    const folder = await folderNamed("keep-running-denied", true);
    const request = vi.fn();
    await expect(
      checkWorkingFolder(folder, {
        query: () => Promise.resolve("denied"),
        request,
      }),
    ).resolves.toBe("notGranted");
    expect(request).not.toHaveBeenCalled();
  });
});
