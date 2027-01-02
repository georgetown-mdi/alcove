import { describe, expect, test } from "vitest";

import {
  installBrowser,
  installOffer,
  installOfferText,
  keepRunningChecklist,
  readinessLines,
  readinessReady,
  readinessTitle,
  separateStorageNote,
} from "@recurring/keepRunningModel";

import type {
  InstallBrowser,
  ReadinessReport,
} from "@recurring/keepRunningModel";

// The keep-running section's pure model: which install offer stands, which
// checklist items this page can mark, and the readiness result's lines.

describe("installOffer", () => {
  test("the installed app offers nothing to install", () => {
    expect(
      installOffer({
        installedRuntime: true,
        installedFromThisPage: false,
        promptAvailable: true,
      }),
    ).toBe("installedRuntime");
  });

  test("an install from this page points at the installed app", () => {
    expect(
      installOffer({
        installedRuntime: false,
        installedFromThisPage: true,
        promptAvailable: false,
      }),
    ).toBe("installedFromThisPage");
  });

  test("a held browser offer shows the button, and its absence the instructions", () => {
    const base = { installedRuntime: false, installedFromThisPage: false };
    expect(installOffer({ ...base, promptAvailable: true })).toBe("button");
    expect(installOffer({ ...base, promptAvailable: false })).toBe(
      "instructions",
    );
  });
});

const AGENTS = {
  chromeOnWindows:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
  edgeOnWindows:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0",
  operaOnWindows:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 OPR/124.0.0.0",
  firefoxOnWindows:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:143.0) Gecko/20100101 Firefox/143.0",
  safariOnMac:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
  safariOnIphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
  chromeOnIphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.0.0 Mobile/15E148 Safari/604.1",
  chromeOnAndroidTablet:
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
} as const;

describe("installBrowser", () => {
  test.each([
    ["chromeOnWindows", 0, "chrome"],
    ["chromeOnWindows", 10, "chrome"],
    ["edgeOnWindows", 0, "edge"],
    ["operaOnWindows", 0, "other"],
    ["firefoxOnWindows", 0, "other"],
    ["safariOnMac", 0, "safari"],
    ["safariOnMac", 5, "other"],
    ["safariOnIphone", 5, "other"],
    ["chromeOnIphone", 5, "other"],
    ["chromeOnAndroidTablet", 5, "other"],
  ] as const)("%s with %i touch points is %s", (agent, touch, browser) => {
    expect(
      installBrowser({ userAgent: AGENTS[agent], maxTouchPoints: touch }),
    ).toBe(browser);
  });
});

describe("installOfferText", () => {
  test("the installed app shows no install sentence", () => {
    expect(installOfferText("installedRuntime", "chrome")).toBeUndefined();
  });

  test("the instructions are this browser's own", () => {
    const text = (browser: InstallBrowser) =>
      installOfferText("instructions", browser);
    expect(text("chrome")).toContain("install icon");
    expect(text("chrome")).not.toMatch(/Edge|Safari|Dock/);
    expect(text("edge")).toContain("More tools > Apps > Install Alcove");
    expect(text("edge")).not.toMatch(/Chrome|Safari|Dock/);
    expect(text("safari")).toContain("File > Add to Dock");
    expect(text("safari")).toContain("need desktop Chrome or Edge");
    expect(text("other")).toContain("from Chrome or Edge on a desktop");
    expect(text("other")).not.toMatch(/icon|menu|Dock/);
  });
});

describe("separateStorageNote", () => {
  const MOVES =
    /Download a backup here, then Import a file .* An SFTP exchange there asks for your private key file or password again\.$/;

  test.each(["safari", "other"] as const)(
    "says how the exchange gets to the app and what an SFTP exchange asks for there: %s",
    (browser) => {
      expect(separateStorageNote("instructions", browser)).toMatch(MOVES);
    },
  );

  test.each(["chrome", "edge"] as const)(
    "is absent in %s, whose app has the browser's exchanges",
    (browser) => {
      expect(separateStorageNote("instructions", browser)).toBeUndefined();
    },
  );

  test("is absent in the installed app, beside the install button, and after an install from this page", () => {
    for (const offer of [
      "installedRuntime",
      "button",
      "installedFromThisPage",
    ] as const) {
      expect(separateStorageNote(offer, "safari")).toBeUndefined();
    }
  });
});

describe("keepRunningChecklist", () => {
  test("marks the folder item, the one this page can see", () => {
    const items = keepRunningChecklist({
      folderGrantSupported: true,
      hasWorkingFolder: false,
    });
    expect(items.map(({ id, done }) => [id, done])).toEqual([
      ["startAtSignIn", undefined],
      ["stayAwake", undefined],
      ["browserProfile", undefined],
      ["folder", false],
    ]);
    expect(items[3].instruction).toContain("input.csv");
  });

  test.each([true, false])(
    "names the sign-in an SFTP exchange needs saved, saved: %s",
    (sftpSignInSaved) => {
      const items = keepRunningChecklist({
        folderGrantSupported: true,
        hasWorkingFolder: true,
        sftpSignInSaved,
      });
      expect(items).toHaveLength(5);
      expect(items.find(({ id }) => id === "sftpSignIn")).toEqual({
        id: "sftpSignIn",
        instruction: "Save your SFTP key or password under SFTP sign-in.",
        done: sftpSignInSaved,
      });
    },
  );

  test("a browser without folder grants names the limit instead", () => {
    const [, , , folder] = keepRunningChecklist({
      folderGrantSupported: false,
      hasWorkingFolder: false,
    });
    expect(folder.instruction).toContain("cannot give a site a folder");
    expect(folder.instruction).toContain("Use desktop Chrome or Edge");
    expect(folder.done).toBe(false);
  });
});

describe("readiness result", () => {
  const ready: ReadinessReport = {
    installedRuntime: true,
    folder: "ready",
    signaling: "answered",
  };

  test("every check passing reads as ready", () => {
    expect(readinessReady(ready)).toBe(true);
    expect(readinessTitle(ready)).toBe("Ready for the next window");
    expect(readinessLines(ready).every((line) => line.ok)).toBe(true);
  });

  test.each([
    [{ installedRuntime: false }, "browser tab"],
    [{ folder: "none" as const }, "No folder is chosen"],
    [{ folder: "notGranted" as const }, "no longer has permission"],
    [{ folder: "inputMissing" as const }, "no file named input.csv"],
    [{ folder: "unreadable" as const }, "could not be read"],
    [{ folder: "unsupported" as const }, "cannot give a site a folder"],
    [{ signaling: "noAnswer" as const }, "could not connect"],
    [{ signaling: "offline" as const }, "offline"],
    [
      { signaling: "inviterAddressRefused" as const },
      "Change the coordination server under Connection settings on this " +
        "exchange's page.",
    ],
    [
      { signaling: "acceptorAddressRefused" as const },
      "Ask your partner for a new invitation",
    ],
  ])("a failing check names its remedy (%o)", (change, phrase) => {
    const report = { ...ready, ...change };
    expect(readinessReady(report)).toBe(false);
    expect(readinessTitle(report)).toBe("Not ready for the next window");
    const failing = readinessLines(report).filter((line) => !line.ok);
    expect(failing).toHaveLength(1);
    expect(failing[0].message).toContain(phrase);
  });
});
