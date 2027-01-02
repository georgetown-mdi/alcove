/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement, useState } from "react";

import { flushSync } from "react-dom";

import { UsageError } from "@alcove/errors/errors";

import "@mantine/core/styles.css";

import {
  EMPTY_HOSTED_SFTP_CONNECTION,
  hostedSftpConnection,
  hostedSftpConnectionErrors,
} from "@exchange/hostedSftpConnection";
import {
  HOST_KEY_CONFIRM_TITLE,
  HOST_KEY_REPLACE_TITLE,
  HOST_KEY_TRUST_EFFECT,
  useHostKeyConfirmation,
} from "@exchange/HostKeyConfirmDialog";
import {
  SFTP_RELAY_BLANK_SAVE,
  SFTP_RELAY_BLANK_SAVE_STORED,
  SFTP_RELAY_UNREADABLE,
  SftpRelaySetting,
} from "@web/SftpRelaySetting";
import {
  readSftpRelaySetting,
  writeSftpRelaySetting,
} from "@psi/transport/sftpRelaySetting";
import { HostedSftpConnectionFields } from "@web/HostedSftpConnectionFields";
import { NO_SFTP_SIGN_IN } from "@exchange/sftpSignIn";
import { SFTP_PASSWORD_LABEL } from "@web/SftpSignInFields";
import { UNREADABLE_HOST_PASTE } from "@psi/sftpServerFields";
import { establishBrowserHostKeyTrust } from "@psi/transport/browserSsh/browserHostKeyTrust";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { pasteText, shownAndHeldText } from "./pasteText";

import type {
  BrowserHostKeyServer,
  BrowserHostKeyTrustDeps,
} from "@psi/transport/browserSsh/browserHostKeyTrust";
import type { HostedSftpConnectionValues } from "@exchange/hostedSftpConnection";
import type { PresentedHostKey } from "@alcove/file-sync/sshHostKey";
import type { SftpRelayRead } from "@psi/transport/sftpRelaySetting";
import type { SftpSignIn } from "@exchange/sftpSignIn";

// The parts of a hosted SFTP inviter, each on its own: the connection form
// with its run password, this browser's own SFTP relay, and the first-use
// check of the server's key.

const app = createAppMount();

const RELAY_STORAGE_KEY = "alcove-own-sftp-relay";

beforeEach(() => {
  localStorage.removeItem(RELAY_STORAGE_KEY);
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  localStorage.removeItem(RELAY_STORAGE_KEY);
});

/** Every place a page could leave text behind it, as one string. */
function persistedText(): string {
  const stored: Array<string> = [location.href, document.cookie];
  for (const store of [localStorage, sessionStorage])
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (key !== null) stored.push(key, store.getItem(key) ?? "");
    }
  return stored.join("\n");
}

describe("the hosted SFTP connection form", () => {
  test("keeps the typed password out of the connection, the URL and storage", async () => {
    const password = "typed-at-the-run-7Q";
    let seen: { values: HostedSftpConnectionValues; signIn: SftpSignIn } = {
      values: EMPTY_HOSTED_SFTP_CONNECTION,
      signIn: NO_SFTP_SIGN_IN,
    };
    function Form() {
      const [values, setValues] = useState(EMPTY_HOSTED_SFTP_CONNECTION);
      const [signIn, setSignIn] = useState(NO_SFTP_SIGN_IN);
      seen = { values, signIn };
      return createElement(HostedSftpConnectionFields, {
        values,
        errors: hostedSftpConnectionErrors(values),
        onChange: (change) => setValues((now) => ({ ...now, ...change })),
        signIn,
        onSignInChange: setSignIn,
      });
    }
    app.render(createElement(Form));

    await userEvent.fill(
      page.getByRole("textbox", { name: "SFTP server address" }),
      "sftp.example.org",
    );
    await userEvent.fill(
      page.getByRole("textbox", { name: "Username" }),
      "ana",
    );
    const passwordField = page.getByLabelText(SFTP_PASSWORD_LABEL, {
      exact: true,
    });
    await userEvent.fill(passwordField, password);
    await expect.element(passwordField).toHaveAttribute("type", "password");
    await expect
      .element(passwordField)
      .toHaveAttribute("autocomplete", "new-password");
    await expect
      .element(page.getByRole("button", { name: "Toggle password visibility" }))
      .toHaveAttribute("tabindex", "0");

    expect(seen.signIn).toEqual({ method: "password", password });
    const connection = hostedSftpConnection(seen.values);
    expect(connection).toEqual({
      channel: "sftp",
      server: { host: "sftp.example.org", username: "ana" },
    });
    expect(JSON.stringify(connection)).not.toContain(password);
    expect(persistedText()).not.toContain(password);
  });
});

describe("an address pasted into the server field", () => {
  let changes: Array<Partial<HostedSftpConnectionValues>>;

  function renderFields(fixed: { fixed?: boolean } = {}) {
    changes = [];
    function Form() {
      const [values, setValues] = useState({
        ...EMPTY_HOSTED_SFTP_CONNECTION,
        host: "kept.example.org",
      });
      return createElement(HostedSftpConnectionFields, {
        values,
        errors: hostedSftpConnectionErrors(values),
        onChange: (change) => {
          changes.push(change);
          setValues((now) => ({ ...now, ...change }));
        },
        signIn: NO_SFTP_SIGN_IN,
        onSignInChange: () => undefined,
        ...fixed,
      });
    }
    app.render(createElement(Form));
    return page.getByRole("textbox", { name: "SFTP server address" });
  }

  test("fills the fields it states, without the password in it", async () => {
    const host = renderFields();
    await expect.element(host).toBeVisible();
    expect(
      pasteText(
        host.element(),
        "sftp://ana:hunter2@sftp.example.org:2222/drop",
      ),
    ).toBe(false);
    await expect.element(host).toHaveValue("sftp.example.org");
    for (const [name, value] of [
      ["Port", "2222"],
      ["Folder", "/drop"],
      ["Username", "ana"],
    ])
      await expect
        .element(page.getByRole("textbox", { name, exact: true }))
        .toHaveValue(value);
    await expect
      .element(page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true }))
      .toHaveValue("");
    expect(JSON.stringify(changes)).not.toContain("hunter2");
    expect(shownAndHeldText()).not.toContain("hunter2");
  });

  test("fills the username and server from user@host, and no other field", async () => {
    const host = renderFields();
    await expect.element(host).toBeVisible();
    expect(pasteText(host.element(), "ana@sftp.example.org")).toBe(false);
    await expect.element(host).toHaveValue("sftp.example.org");
    await expect
      .element(page.getByRole("textbox", { name: "Username", exact: true }))
      .toHaveValue("ana");
    expect(changes).toEqual([{ host: "sftp.example.org", username: "ana" }]);
  });

  test("is cleared where it is refused, with an alert the field is described with until something is typed", async () => {
    const host = renderFields();
    await expect.element(host).toBeVisible();
    const refusal = page
      .getByRole("alert")
      .filter({ hasText: UNREADABLE_HOST_PASTE });
    pasteText(host.element(), "sftp://ana@sftp.example.org/drop\nhunter2");
    await expect.element(host).toHaveValue("");
    await expect.element(refusal).toBeVisible();
    await expect
      .element(host)
      .toHaveAccessibleDescription(
        expect.stringContaining(UNREADABLE_HOST_PASTE),
      );
    expect(changes).toEqual([{ host: "" }]);
    expect(shownAndHeldText()).not.toContain("hunter2");

    await userEvent.fill(host, "s");
    await expect.element(refusal).not.toBeInTheDocument();
    await userEvent.clear(host);
    await userEvent.tab();
    await expect
      .element(page.getByText("Enter the SFTP server address."))
      .toBeVisible();
    await expect.element(refusal).not.toBeInTheDocument();
  });

  test("changes nothing where the server is read-only", async () => {
    const host = renderFields({ fixed: true });
    await expect.element(host).toHaveAttribute("readonly");
    pasteText(host.element(), "sftp://ana@sftp.example.org/drop");
    pasteText(host.element(), "ana:hunter2@sftp.example.org");
    await flushPendingUpdates();
    expect(changes).toEqual([]);
    await expect.element(host).toHaveValue("kept.example.org");
  });
});

describe("this browser's own SFTP relay", () => {
  function renderSetting(onChange?: (setting: SftpRelayRead) => void) {
    function Setting() {
      const [setting, setSetting] = useState(readSftpRelaySetting);
      return createElement(SftpRelaySetting, {
        setting,
        onChange: (changed) => {
          setSetting(changed);
          onChange?.(changed);
        },
      });
    }
    app.render(createElement(Setting));
  }

  test("saves a wss url to this browser, and removes it", async () => {
    const changes: Array<SftpRelayRead> = [];
    renderSetting((setting) => changes.push(setting));
    await page.getByRole("button", { name: "Set SFTP relay" }).click();
    await userEvent.fill(
      page.getByRole("textbox", { name: "SFTP relay url" }),
      "  wss://relay.example.org/sftp ",
    );
    await page.getByRole("button", { name: "Save" }).click();
    await expect
      .element(page.getByText("SFTP relay: wss://relay.example.org/sftp"))
      .toBeVisible();
    expect(readSftpRelaySetting()).toEqual({
      kind: "set",
      url: "wss://relay.example.org/sftp",
    });

    await page.getByRole("button", { name: "Remove SFTP relay" }).click();
    await expect.element(page.getByText("No SFTP relay set.")).toBeVisible();
    expect(readSftpRelaySetting()).toEqual({ kind: "none" });
    expect(changes.map((change) => change.kind)).toEqual(["set", "none"]);
  });

  test("shows and stores the accepted form of a url typed with a capital letter and :443", async () => {
    renderSetting();
    await page.getByRole("button", { name: "Set SFTP relay" }).click();
    await userEvent.fill(
      page.getByRole("textbox", { name: "SFTP relay url" }),
      "wss://Relay.Example.org:443/sftp",
    );
    await page.getByRole("button", { name: "Save" }).click();
    await expect
      .element(
        page.getByText("SFTP relay: wss://relay.example.org/sftp", {
          exact: true,
        }),
      )
      .toBeVisible();
    expect(readSftpRelaySetting()).toEqual({
      kind: "set",
      url: "wss://relay.example.org/sftp",
    });
  });

  test("refuses a url the library refuses, with the library's reason, and stores nothing", async () => {
    renderSetting();
    await page.getByRole("button", { name: "Set SFTP relay" }).click();
    await userEvent.fill(
      page.getByRole("textbox", { name: "SFTP relay url" }),
      "https://relay.example.org/sftp",
    );
    await page.getByRole("button", { name: "Save" }).click();
    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent("The SFTP relay url");
    expect(localStorage.getItem(RELAY_STORAGE_KEY)).toBeNull();
  });

  test("refuses a blank Save where none is set, and stores nothing", async () => {
    renderSetting();
    await page.getByRole("button", { name: "Set SFTP relay" }).click();
    await userEvent.fill(
      page.getByRole("textbox", { name: "SFTP relay url" }),
      "   ",
    );
    await page.getByRole("button", { name: "Save" }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(SFTP_RELAY_BLANK_SAVE);
    expect(localStorage.getItem(RELAY_STORAGE_KEY)).toBeNull();
  });

  test("refuses a blank Save over a stored relay, pointing to Remove, and keeps the relay", async () => {
    writeSftpRelaySetting("wss://relay.example.org/sftp");
    const changes: Array<SftpRelayRead> = [];
    renderSetting((setting) => changes.push(setting));
    await page.getByRole("button", { name: "Change SFTP relay" }).click();
    await userEvent.clear(
      page.getByRole("textbox", { name: "SFTP relay url" }),
    );
    await page.getByRole("button", { name: "Save" }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(SFTP_RELAY_BLANK_SAVE_STORED);
    expect(readSftpRelaySetting()).toEqual({
      kind: "set",
      url: "wss://relay.example.org/sftp",
    });
    expect(changes).toEqual([]);
  });

  test("says a failed save or removal changed nothing, and what to do", async () => {
    const own: SftpRelayRead = {
      kind: "set",
      url: "wss://relay.example.org/sftp",
    };
    const changes: Array<SftpRelayRead> = [];
    app.render(
      createElement(SftpRelaySetting, {
        setting: own,
        onChange: (setting) => changes.push(setting),
        write: () => {
          throw new Error("The operation is insecure.");
        },
      }),
    );
    await page.getByRole("button", { name: "Remove SFTP relay" }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(
        "The SFTP relay was not removed (The operation is insecure). " +
          "Allow this site to store data, then try again.",
      );
    await expect
      .element(page.getByText(`SFTP relay: ${own.url}`))
      .toBeVisible();

    await page.getByRole("button", { name: "Change SFTP relay" }).click();
    await page.getByRole("button", { name: "Save" }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(
        "This browser did not save the SFTP relay (The operation is " +
          "insecure). Allow this site to store data, then try again.",
      );
    expect(changes).toEqual([]);
  });

  test("says so where the stored setting cannot be read, naming the controls it offers", async () => {
    localStorage.setItem(RELAY_STORAGE_KEY, "{not json");
    renderSetting();
    await expect.element(page.getByText(SFTP_RELAY_UNREADABLE)).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Change SFTP relay" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Remove SFTP relay" }))
      .toBeVisible();
  });
});

describe("the first-use check of the server's key", () => {
  const PRESENTED: PresentedHostKey = {
    fingerprint: "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s",
    keyType: "ssh-ed25519",
  };

  const SERVER: BrowserHostKeyServer = { host: "sftp.example.org" };

  let confirm: BrowserHostKeyTrustDeps["confirmPresentedKey"];

  function Harness() {
    const confirmation = useHostKeyConfirmation();
    confirm = confirmation.confirmPresentedKey;
    return confirmation.dialog;
  }

  /** Mounts the harness before it returns, so `confirm` is this mount's. */
  function mountHarness() {
    flushSync(() => app.render(createElement(Harness)));
  }

  async function trustThroughDialog(
    button: "Trust this fingerprint" | "Do not trust it",
  ) {
    mountHarness();
    const trust = establishBrowserHostKeyTrust(
      {
        channel: "sftp",
        server: { host: "sftp.example.org", username: "ana" },
      },
      { attended: true },
      {
        probe: () => Promise.resolve(PRESENTED),
        confirmPresentedKey: (presented, server) => confirm(presented, server),
      },
    );
    // Settled here, so a refusal is not unhandled while the dialog is open.
    const outcome = trust.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    const dialog = page.getByRole("dialog", { name: HOST_KEY_CONFIRM_TITLE });
    await expect.element(dialog).toMatchTextContent(PRESENTED.fingerprint);
    await expect.element(dialog).toMatchTextContent(PRESENTED.keyType);
    await expect.element(dialog).toMatchTextContent(HOST_KEY_TRUST_EFFECT);
    await expect.element(dialog.getByText("sftp.example.org")).toBeVisible();
    await expect
      .element(dialog.getByText("Port", { exact: true }))
      .not.toBeInTheDocument();
    await dialog.getByRole("button", { name: button }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    return outcome;
  }

  test("pins the key the server presented on the operator's yes, for the run only", async () => {
    const outcome = await trustThroughDialog("Trust this fingerprint");
    expect(outcome).toMatchObject({
      value: {
        newPin: PRESENTED.fingerprint,
        connection: {
          server: { hostKeyFingerprint: PRESENTED.fingerprint },
        },
      },
    });
    expect(persistedText()).not.toContain(PRESENTED.fingerprint);
  });

  test.each([
    {
      saved: [`SHA256:${"A".repeat(43)}`],
      says: [
        "a fingerprint other than the saved one.",
        "If they do not, keep the saved one and ask whoever runs the SFTP relay: it may lead to another server.",
        "The new fingerprint takes the place of the saved one.",
        "Saved fingerprintSHA256:",
      ],
      keep: "Keep the saved fingerprint",
    },
    {
      saved: [`SHA256:${"A".repeat(43)}`, `SHA256:${"B".repeat(43)}`],
      says: [
        "a fingerprint other than the saved ones.",
        "If they do not, keep the saved ones and ask whoever runs the SFTP relay: it may lead to another server.",
        "The new fingerprint replaces all the saved ones. If several machines share this address, runs that reach another one will stop.",
        "Saved fingerprintsSHA256:",
      ],
      keep: "Keep the saved fingerprints",
    },
  ])(
    "asks whether a new fingerprint replaces $saved.length saved",
    async ({ saved, says, keep }) => {
      mountHarness();
      const kept = confirm(PRESENTED, SERVER, saved);
      const dialog = page.getByRole("dialog", { name: HOST_KEY_REPLACE_TITLE });
      for (const text of [...says, ...saved, PRESENTED.fingerprint])
        await expect.element(dialog).toMatchTextContent(text);
      await dialog.getByRole("button", { name: keep, exact: true }).click();
      await expect(kept).resolves.toBe(false);

      const replaced = confirm(PRESENTED, SERVER, saved);
      await dialog
        .getByRole("button", { name: "Use the new fingerprint" })
        .click();
      await expect(replaced).resolves.toBe(true);
    },
  );

  test("wraps a fingerprint and a server name wider than the dialog", async () => {
    const fingerprint = `SHA256:${"W".repeat(200)}`;
    const host = `sftp-${"long".repeat(50)}.example.org`;
    mountHarness();
    const asked = confirm({ ...PRESENTED, fingerprint }, { host });
    const dialog = page.getByRole("dialog", { name: HOST_KEY_CONFIRM_TITLE });
    for (const text of [fingerprint, host]) {
      const shown = dialog.getByText(text, { exact: true });
      await expect.element(shown).toBeVisible();
      const element = shown.element();
      expect(element.scrollWidth, text).toBeLessThanOrEqual(
        element.clientWidth,
      );
    }
    await dialog.getByRole("button", { name: "Do not trust it" }).click();
    await expect(asked).resolves.toBe(false);
  });

  test("pins nothing and refuses the run on the operator's no", async () => {
    const outcome = await trustThroughDialog("Do not trust it");
    expect("error" in outcome && outcome.error).toBeInstanceOf(UsageError);
    expect(outcome).toMatchObject({
      error: { message: "This run did not sign in to the SFTP server." },
    });
  });

  test("answers no to a question a newer one replaces, and asks the newer", async () => {
    const REPLACING: PresentedHostKey = {
      fingerprint: "SHA256:8tX0b0Uq3sYw7hN2v1kQm5rLcZpG9dJfE4aRiOyTnWs",
      keyType: "ecdsa-sha2-nistp256",
    };
    mountHarness();
    const first = confirm(PRESENTED, SERVER);
    const dialog = page.getByRole("dialog", { name: HOST_KEY_CONFIRM_TITLE });
    await expect.element(dialog).toMatchTextContent(PRESENTED.fingerprint);
    const second = confirm(REPLACING, SERVER);
    await expect(first).resolves.toBe(false);
    await expect.element(dialog).toMatchTextContent(REPLACING.fingerprint);
    await dialog
      .getByRole("button", { name: "Trust this fingerprint" })
      .click();
    await expect(second).resolves.toBe(true);
  });

  test("answers no to an open question when the page holding it unmounts", async () => {
    mountHarness();
    const asked = confirm(PRESENTED, SERVER);
    await expect
      .element(page.getByRole("dialog", { name: HOST_KEY_CONFIRM_TITLE }))
      .toBeVisible();
    app.unmount();
    await expect(asked).resolves.toBe(false);
  });
});
