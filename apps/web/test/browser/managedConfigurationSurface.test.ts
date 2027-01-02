/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  assembleExchangeSpec,
  connectionFromLocator,
} from "@alcove/exchange-file/exchangeFile";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  ALLOWED_RELAYS_UNSET_SUMMARY,
  allowedRelaysSummary,
} from "@psi/transport/relayRestriction";
import {
  clearManagedExchanges,
  createManagedExchange,
  getManagedExchange,
} from "@psi/managed/managedExchangeStore";
import { CRON_EXPORT_CONFIG_FILE_NAME } from "@psi/managed/managedCronExport";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { SavedExchanges } from "@recurring/SavedExchanges";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";

import { alertStatus } from "./alertStatus";
import { captureDownloads } from "./captureDownloads";
import { createAppMount } from "./renderApp";

import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";

// A configuration-only exchange against real Chromium and the real store: what an
// imported command-line configuration offers in place of a run, that the Run
// control is nowhere on either surface, and that the configuration it downloads
// is the one the command line loads.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

const linkageTerms = getDefaultLinkageTerms("County Health Dept");

/** The fields an imported command-line configuration installs: no shared secret,
 * which is the whole of what withholds the run. */
function configurationOnly(): NewManagedExchange {
  return {
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms,
    }),
    side: "inviter",
  };
}

const app = createAppMount();

beforeEach(async () => {
  await clearManagedExchanges();
});

afterEach(async () => {
  app.unmount();
  await clearManagedExchanges();
});

describe("the surface of an imported configuration", () => {
  test("offers the command-line export in place of a run", async () => {
    const created = await createManagedExchange(configurationOnly());

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await expect
      .element(
        page.getByText("was imported without its key file", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    expect(page.getByRole("button", { name: "Run exchange" }).query()).toBe(
      null,
    );
    expect(
      page.getByRole("button", { name: "Back up this exchange" }).query(),
    ).toBe(null);
  });

  test.each([
    ["a configuration only", {}, 1],
    [
      "an exchange that runs here",
      {
        side: "inviter" as const,
        sharedSecret: generateSharedSecret(),
        sftpRelayUrl: "wss://relay.example.org/sftp",
      },
      2,
    ],
  ])(
    "%s stored with an ordered map in its SFTP options opens, and says why no file is made",
    async (_kind, fields, refusals) => {
      const created = await createManagedExchange({
        label: "Riverbend quarterly",
        exchangeFile: assembleExchangeSpec({
          connection: {
            channel: "sftp",
            server: { host: "sftp.example.org", path: "/x", username: "op" },
            providerOptions: {
              algorithms: new Map([["password", "x1y2z3"]]),
            },
          },
          linkageTerms,
        }),
        ...fields,
      });

      app.render(createElement(ManagedRunSurface, { id: created.id }));

      await expect
        .element(
          page.getByRole("heading", { name: "Riverbend quarterly", level: 1 }),
        )
        .toBeInTheDocument();
      await vi.waitFor(() => {
        const text = app.container.textContent;
        expect(
          text.split(
            "its settings hold an ordered map or a set (!!omap or !!set), " +
              "which this app does not keep " +
              "(connection.provider_options.algorithms).",
          ),
        ).toHaveLength(refusals + 1);
        expect(text).not.toContain("x1y2z3");
      });
    },
  );

  test("shows the run command for macOS and Linux and for Windows", async () => {
    const created = await createManagedExchange(configurationOnly());

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await expect
      .element(page.getByText("Windows (in PowerShell), running Alcove"))
      .toBeInTheDocument();

    // The run command is shown for Windows as well, with no account option.
    const runBlocks = Array.from(app.container.querySelectorAll("pre")).map(
      (block) => block.textContent,
    );
    const posixRun = runBlocks.find((code) => code.startsWith("docker run"));
    const windowsRun = runBlocks.find(
      (code) => code.startsWith("docker run") && code.includes("C:\\"),
    );
    expect(posixRun).toContain('--user "$(id -u):$(id -g)"');
    expect(windowsRun).toContain("docker run --rm --mount ");
    expect(windowsRun).not.toContain("--user");
    expect(windowsRun).not.toContain("$(");
  });

  test("downloads the alcove.yaml the command line loads", async () => {
    const created = await createManagedExchange(configurationOnly());
    const downloads = captureDownloads();
    try {
      app.render(createElement(ManagedRunSurface, { id: created.id }));

      await expect
        .element(
          page.getByRole("button", {
            name: `Download ${CRON_EXPORT_CONFIG_FILE_NAME}`,
          }),
        )
        .toBeInTheDocument();
      await page
        .getByRole("button", {
          name: `Download ${CRON_EXPORT_CONFIG_FILE_NAME}`,
        })
        .click();
      await downloads.settled();
    } finally {
      downloads.restore();
    }

    expect(downloads.captured).toHaveLength(1);
    const [file] = downloads.captured;
    expect(file.fileName).toBe(CRON_EXPORT_CONFIG_FILE_NAME);
    expect(file.text).toContain("linkage_terms:");
    expect(file.text).toContain("role: inviter");
  });

  test("the label edit lands on the stored record", async () => {
    const created = await createManagedExchange(configurationOnly());

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await expect
      .element(page.getByRole("textbox", { name: "Label" }))
      .toBeInTheDocument();
    await page.getByRole("textbox", { name: "Label" }).fill("Riverbend yearly");
    await page.getByRole("button", { name: "Save settings" }).click();

    await expect
      .element(page.getByText("Settings saved", { exact: false }))
      .toBeInTheDocument();
    expect((await getManagedExchange(created.id))?.label).toBe(
      "Riverbend yearly",
    );
  });
});

describe("the relay addresses of a configuration imported alone", () => {
  test("are shown, and the export names their STUN server", async () => {
    const base = configurationOnly();
    if (base.exchangeFile.connection.channel !== "webrtc")
      throw new Error("expected webrtc");
    const created = await createManagedExchange({
      ...base,
      exchangeFile: {
        ...base.exchangeFile,
        connection: {
          ...base.exchangeFile.connection,
          turn: [{ url: "turns:relay.example.org:443" }],
          stun: ["stun:stun.example.org:3478"],
          websocketRelay: "wss://relay.example.org/relay",
        },
      },
    });

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await expect
      .element(page.getByText("turns:relay.example.org:443"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("wss://relay.example.org/relay"))
      .toBeInTheDocument();
    expect(app.container.textContent).toContain("stun:stun.example.org:3478");
    expect(app.container.textContent).not.toContain("stun.l.google.com");
  });
});

describe("the export's line naming the invitation relay's registrar", () => {
  const REGISTRAR_LINE = "A command-line run of this exchange registers at";

  test("is shown, as the registrar's origin, where the relay names one", async () => {
    const created = await createManagedExchange({
      ...configurationOnly(),
      side: "acceptor",
      exchangeFile: composeManagedExchangeFile({
        connection: {
          channel: "webrtc",
          host: "signaling.example.org",
          relay: {
            turn: ["turns:relay.partner.example.org:443?transport=tcp"],
            registrar: "https://Registrar.Partner.example.org:443/",
          },
        },
        linkageTerms,
      }),
    });

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await expect
      .element(
        page.getByText(
          `${REGISTRAR_LINE} https://registrar.partner.example.org before ` +
            "it connects, and whoever runs that registrar then learns the " +
            "network address of the machine it runs on.",
        ),
      )
      .toBeInTheDocument();
  });

  test("is absent where the relay names none", async () => {
    const created = await createManagedExchange(configurationOnly());

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await expect
      .element(
        page.getByRole("button", {
          name: `Download ${CRON_EXPORT_CONFIG_FILE_NAME}`,
        }),
      )
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(REGISTRAR_LINE);
  });
});

describe("the settings of the imported document", () => {
  const note = "Filed with the program office for seven years.";

  test("each control starts on the value the imported document states", async () => {
    const created = await createManagedExchange({
      ...configurationOnly(),
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "webrtc", host: "signaling.example.org" },
        linkageTerms,
        includeOwnColumns: "all",
        csvDelimiter: "|",
        retentionDisposition: note,
      }),
    });

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await expect
      .element(
        page.getByRole("combobox", {
          name: "Your own columns in your result file",
        }),
      )
      .toHaveValue("all");
    await expect
      .element(
        page.getByRole("combobox", { name: "How your file separates fields" }),
      )
      .toHaveValue("|");
    await expect
      .element(
        page.getByRole("textbox", {
          name: "Retention note",
        }),
      )
      .toHaveValue(note);
    // Edited here, so not among the settings kept without an editor.
    expect(
      page
        .getByText("keeps unchanged but does not show", { exact: false })
        .query(),
    ).toBeNull();
  });

  test("states under the days of inactivity how often the exchange must run", async () => {
    const created = await createManagedExchange({
      ...configurationOnly(),
      tokenMaxAgeDays: 30,
    });

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    const cadenceNote = page.getByText(
      "This exchange must run within 30 days, or its shared secret expires " +
        "and you re-invite your partner.",
      { exact: true },
    );
    await expect.element(cadenceNote).toBeInTheDocument();

    await page
      .getByRole("checkbox", { name: "Shared secret expires after inactivity" })
      .click();
    await expect.element(cadenceNote).not.toBeInTheDocument();
  });

  test("the days of inactivity step by buttons named for the field", async () => {
    const created = await createManagedExchange({
      ...configurationOnly(),
      tokenMaxAgeDays: 30,
    });

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    const days = page.getByRole("textbox", { name: "Days of inactivity" });
    await expect.element(days).toHaveValue("30");
    await page
      .getByRole("button", { name: "One more day of inactivity" })
      .click();
    await expect.element(days).toHaveValue("31");
    await page
      .getByRole("button", { name: "One fewer day of inactivity" })
      .click();
    await expect.element(days).toHaveValue("30");
  });

  test("the edits land on the stored record and in the download", async () => {
    const created = await createManagedExchange(configurationOnly());
    const downloads = captureDownloads();
    try {
      app.render(createElement(ManagedRunSurface, { id: created.id }));

      await expect
        .element(
          page.getByRole("textbox", {
            name: "Retention note",
          }),
        )
        .toBeInTheDocument();
      await page
        .getByRole("combobox", { name: "Your own columns in your result file" })
        .selectOptions("disclosed");
      await page
        .getByRole("combobox", { name: "How your file separates fields" })
        .selectOptions(";");
      await page.getByRole("textbox", { name: "Retention note" }).fill(note);
      await page.getByRole("button", { name: "Save settings" }).click();

      await expect
        .element(page.getByText("Settings saved", { exact: false }))
        .toBeInTheDocument();
      await page
        .getByRole("button", {
          name: `Download ${CRON_EXPORT_CONFIG_FILE_NAME}`,
        })
        .click();
      await downloads.settled();
    } finally {
      downloads.restore();
    }

    const stored = await getManagedExchange(created.id);
    expect(stored?.exchangeFile.includeOwnColumns).toBe("disclosed");
    expect(stored?.exchangeFile.csvDelimiter).toBe(";");
    expect(stored?.exchangeFile.retentionDisposition).toBe(note);
    const [file] = downloads.captured;
    const downloaded = parseExchangeSpec(
      parseSensitiveYaml(file.text, CRON_EXPORT_CONFIG_FILE_NAME),
    );
    expect(downloaded.includeOwnColumns).toBe("disclosed");
    expect(downloaded.csvDelimiter).toBe(";");
    expect(downloaded.retentionDisposition).toBe(note);
  });

  test("the allowed relays start on the imported list, and an edit lands in the download", async () => {
    const created = await createManagedExchange({
      ...configurationOnly(),
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "webrtc", host: "signaling.example.org" },
        linkageTerms,
        allowedRelays: ["relay.example.org"],
      }),
    });
    const downloads = captureDownloads();
    try {
      app.render(createElement(ManagedRunSurface, { id: created.id }));

      await expect
        .element(page.getByText(allowedRelaysSummary(["relay.example.org"])))
        .toBeInTheDocument();
      await page.getByRole("button", { name: "Change Allowed relays" }).click();
      const field = page.getByRole("textbox", { name: "Allowed relays" });
      await expect.element(field).toHaveValue("relay.example.org");
      await field.fill("relay.example.org\nbackup.example.org:443");
      await page.getByRole("button", { name: "Save settings" }).click();

      await expect
        .element(page.getByText("Settings saved", { exact: false }))
        .toBeInTheDocument();
      await page
        .getByRole("button", {
          name: `Download ${CRON_EXPORT_CONFIG_FILE_NAME}`,
        })
        .click();
      await downloads.settled();
    } finally {
      downloads.restore();
    }

    const stored = await getManagedExchange(created.id);
    expect(stored?.exchangeFile.connection).toMatchObject({
      allowedRelays: ["relay.example.org", "backup.example.org:443"],
    });
    const [file] = downloads.captured;
    expect(
      parseExchangeSpec(
        parseSensitiveYaml(file.text, CRON_EXPORT_CONFIG_FILE_NAME),
      ).connection,
    ).toMatchObject({
      allowedRelays: ["relay.example.org", "backup.example.org:443"],
    });
  });

  test("the allowed relays are not offered where the configuration's run lists no relay", async () => {
    const created = await createManagedExchange(configurationOnly());
    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await expect
      .element(page.getByRole("button", { name: "Save settings" }))
      .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: "Set Allowed relays" }).query(),
    ).toBeNull();
  });

  test("the allowed relays are offered as one line where the configuration's run lists a relay", async () => {
    const relayed = await createManagedExchange({
      ...configurationOnly(),
      exchangeFile: composeManagedExchangeFile({
        connection: {
          channel: "webrtc",
          host: "signaling.example.org",
          relay: { turn: ["turn:partner.example.net"] },
        },
        linkageTerms,
      }),
    });
    app.render(createElement(ManagedRunSurface, { id: relayed.id }));
    await expect
      .element(page.getByText(ALLOWED_RELAYS_UNSET_SUMMARY))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Set Allowed relays" }))
      .toBeInTheDocument();
  });
});

describe("the surface of a configuration on a channel this app does not run", () => {
  test("names the channel, withholds the run, and states each notice", async () => {
    const created = await createManagedExchange({
      label: "Riverbend quarterly",
      exchangeFile: {
        ...assembleExchangeSpec({
          connection: connectionFromLocator({
            channel: "sftp",
            host: "sftp.example.org",
            path: "/exchange",
          }),
          linkageTerms,
        }),
        expectedPartnerDeduplicate: true,
      },
    });

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await expect
      .element(page.getByText("SFTP (channel: sftp)", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("expected_partner_deduplicate", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", {
          name: `Download ${CRON_EXPORT_CONFIG_FILE_NAME}`,
        }),
      )
      .toBeInTheDocument();
    expect(page.getByRole("button", { name: "Run exchange" }).query()).toBe(
      null,
    );
    expect(page.getByRole("textbox", { name: "Allowed relays" }).query()).toBe(
      null,
    );
  });

  test("names a signing block as the reason it does not run here", async () => {
    const identityFile = "@/run/signing/alcove-signing-identity.json";
    const created = await createManagedExchange({
      ...configurationOnly(),
      exchangeFile: {
        ...configurationOnly().exchangeFile,
        signing: { mode: "certificate", identityFile },
      },
    });

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await expect
      .element(
        page.getByText("states signing, which this app cannot run", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", {
          name: `Download ${CRON_EXPORT_CONFIG_FILE_NAME}`,
        }),
      )
      .toBeInTheDocument();
    expect(page.getByRole("button", { name: "Run exchange" }).query()).toBe(
      null,
    );
    expect(page.getByText(identityFile, { exact: false }).query()).toBe(null);
  });

  test("notes a credential named by @path, on the page and the export", async () => {
    const connection = connectionFromLocator({
      channel: "sftp",
      host: "sftp.example.org",
      path: "/exchange",
    });
    if (connection.channel !== "sftp") throw new Error("not an sftp locator");
    const created = await createManagedExchange({
      label: "Riverbend quarterly",
      exchangeFile: assembleExchangeSpec({
        connection: {
          ...connection,
          server: { ...connection.server, password: "@/secrets/sftp-password" },
        },
        linkageTerms,
      }),
    });

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    const referenceTitle = page.getByText("Files Alcove reads when it runs");
    await expect.element(referenceTitle).toBeInTheDocument();
    // Nothing here can act on the reference, so it is information.
    expect(alertStatus(referenceTitle.element())).toBe("info");
    const note = page.getByText(
      "The file keeps connection.server.password as an @",
      { exact: false },
    );
    await expect.element(note).toBeInTheDocument();
    expect(note.element().textContent).not.toContain("/secrets/sftp-password");
    // The image's command mounts the file the reference names, at its own
    // path, so the run finds it there.
    await expect
      .element(
        page
          .getByText(
            "--mount type=bind,src=/secrets/sftp-password," +
              "dst=/secrets/sftp-password,readonly",
            { exact: false },
          )
          .first(),
      )
      .toBeInTheDocument();
  });

  test("withholds every command for a credential path holding a line break", async () => {
    const connection = connectionFromLocator({
      channel: "sftp",
      host: "sftp.example.org",
      path: "/exchange",
    });
    if (connection.channel !== "sftp") throw new Error("not an sftp locator");
    const created = await createManagedExchange({
      label: "Riverbend quarterly",
      exchangeFile: assembleExchangeSpec({
        connection: {
          ...connection,
          server: { ...connection.server, password: "@/secrets/a\nb" },
        },
        linkageTerms,
      }),
    });

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await expect
      .element(
        page.getByText(
          "No command to run or schedule this exchange is shown because " +
            "/secrets/a\\x0ab contains a line break",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    expect(
      page.getByText("alcove exchange --log-file", { exact: false }).query(),
    ).toBe(null);
    expect(page.getByText("Schedule it", { exact: false }).query()).toBe(null);
    expect(
      page
        .getByText("change the name in the command", { exact: false })
        .query(),
    ).toBe(null);
    expect(
      page
        .getByRole("button", {
          name: `Download ${CRON_EXPORT_CONFIG_FILE_NAME}`,
        })
        .query(),
    ).not.toBe(null);
  });
});

describe("the list row of an imported configuration", () => {
  test("says what it is and opens instead of running", async () => {
    await createManagedExchange(configurationOnly());

    app.render(createElement(SavedExchanges));

    await expect
      .element(
        page.getByText("Configuration only - edit it here, run it with Alcove"),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Open exchange" }))
      .toBeInTheDocument();
    expect(page.getByRole("button", { name: "Run" }).query()).toBe(null);
    expect(page.getByText("Back up this exchange").query()).toBe(null);
  });

  test("states a signing block beside the Open exchange action in place of Run", async () => {
    await createManagedExchange({
      ...configurationOnly(),
      exchangeFile: {
        ...configurationOnly().exchangeFile,
        signing: { mode: "certificate" },
      },
    });

    app.render(createElement(SavedExchanges));

    await expect
      .element(
        page.getByText(
          "Configuration only - this app cannot run its signing settings",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Open exchange" }))
      .toBeInTheDocument();
    expect(page.getByRole("button", { name: "Run" }).query()).toBe(null);
  });
});
