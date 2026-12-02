/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement, useState } from "react";

import { UsageError } from "@alcove/core";

import "@mantine/core/styles.css";

import {
  EMPTY_HOSTED_SFTP_CONNECTION,
  hostedSftpConnection,
  hostedSftpConnectionErrors,
} from "@exchange/hostedSftpConnection";
import {
  HOST_KEY_CONFIRM_TITLE,
  useHostKeyConfirmation,
} from "@exchange/HostKeyConfirmDialog";
import {
  SFTP_RELAY_UNREADABLE,
  SftpRelaySetting,
} from "@exchange/SftpRelaySetting";
import { HostedSftpConnectionFields } from "@exchange/HostedSftpConnectionFields";
import { establishBrowserHostKeyTrust } from "@psi/transport/browserSsh/browserHostKeyTrust";
import { readSftpRelaySetting } from "@psi/transport/sftpRelaySetting";

import { createAppMount, flushPendingUpdates } from "./renderApp";

import type { HostedSftpConnectionValues } from "@exchange/hostedSftpConnection";
import type { PresentedHostKey } from "@alcove/core";
import type { SftpRelayRead } from "@psi/transport/sftpRelaySetting";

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
    let seen: { values: HostedSftpConnectionValues; password: string } = {
      values: EMPTY_HOSTED_SFTP_CONNECTION,
      password: "",
    };
    function Form() {
      const [values, setValues] = useState(EMPTY_HOSTED_SFTP_CONNECTION);
      const [typed, setTyped] = useState("");
      seen = { values, password: typed };
      return createElement(HostedSftpConnectionFields, {
        values,
        errors: hostedSftpConnectionErrors(values),
        onChange: (change) => setValues((now) => ({ ...now, ...change })),
        password: typed,
        onPasswordChange: setTyped,
      });
    }
    app.render(createElement(Form));

    await userEvent.fill(
      page.getByRole("textbox", { name: "SFTP server" }),
      "sftp.example.org",
    );
    await userEvent.fill(
      page.getByRole("textbox", { name: "Username" }),
      "ana",
    );
    const passwordField = page.getByLabelText("Password", { exact: true });
    await userEvent.fill(passwordField, password);
    await expect.element(passwordField).toHaveAttribute("type", "password");
    await expect.element(passwordField).toHaveAttribute("autocomplete", "off");

    expect(seen.password).toBe(password);
    const connection = hostedSftpConnection(seen.values);
    expect(connection).toEqual({
      channel: "sftp",
      server: { host: "sftp.example.org", username: "ana" },
    });
    expect(JSON.stringify(connection)).not.toContain(password);
    expect(persistedText()).not.toContain(password);
  });
});

describe("this browser's own SFTP relay", () => {
  function renderSetting(onChange?: (setting: SftpRelayRead) => void) {
    app.render(
      createElement(
        SftpRelaySetting,
        onChange === undefined ? {} : { onChange },
      ),
    );
  }

  test("saves a wss url to this browser, and removes it", async () => {
    const changes: Array<SftpRelayRead> = [];
    renderSetting((setting) => changes.push(setting));
    await page.getByRole("button", { name: "Set the SFTP relay" }).click();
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

  test("refuses a url core refuses, with core's reason, and stores nothing", async () => {
    renderSetting();
    await page.getByRole("button", { name: "Set the SFTP relay" }).click();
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

  test("says so where the stored setting cannot be read", async () => {
    localStorage.setItem(RELAY_STORAGE_KEY, "{not json");
    renderSetting();
    await expect.element(page.getByText(SFTP_RELAY_UNREADABLE)).toBeVisible();
  });
});

describe("the first-use check of the server's key", () => {
  const PRESENTED: PresentedHostKey = {
    fingerprint: "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s",
    keyType: "ssh-ed25519",
  };

  let confirm: (presented: PresentedHostKey) => Promise<boolean>;

  function Harness() {
    const confirmation = useHostKeyConfirmation();
    confirm = confirmation.confirmPresentedKey;
    return confirmation.dialog;
  }

  async function trustThroughDialog(
    button: "Trust this key" | "Do not trust it",
  ) {
    app.render(createElement(Harness));
    await flushPendingUpdates();
    const trust = establishBrowserHostKeyTrust(
      {
        channel: "sftp",
        server: { host: "sftp.example.org", username: "ana" },
      },
      { attended: true, relay: "own" },
      {
        probe: () => Promise.resolve(PRESENTED),
        confirmPresentedKey: (presented) => confirm(presented),
        enterServerFingerprint: () =>
          Promise.reject(new Error("not asked through the party's own relay")),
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
    await dialog.getByRole("button", { name: button }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    return outcome;
  }

  test("pins the key the server presented on the operator's yes", async () => {
    const outcome = await trustThroughDialog("Trust this key");
    expect(outcome).toMatchObject({
      value: {
        newPin: PRESENTED.fingerprint,
        connection: {
          server: { hostKeyFingerprint: PRESENTED.fingerprint },
        },
      },
    });
  });

  test("pins nothing and refuses the run on the operator's no", async () => {
    const outcome = await trustThroughDialog("Do not trust it");
    expect("error" in outcome && outcome.error).toBeInstanceOf(UsageError);
    expect(outcome).toMatchObject({
      error: { message: expect.stringContaining("was not trusted") },
    });
  });

  test("answers no to a question a newer one replaces, and asks the newer", async () => {
    const REPLACING: PresentedHostKey = {
      fingerprint: "SHA256:8tX0b0Uq3sYw7hN2v1kQm5rLcZpG9dJfE4aRiOyTnWs",
      keyType: "ecdsa-sha2-nistp256",
    };
    app.render(createElement(Harness));
    await flushPendingUpdates();
    const first = confirm(PRESENTED);
    const dialog = page.getByRole("dialog", { name: HOST_KEY_CONFIRM_TITLE });
    await expect.element(dialog).toMatchTextContent(PRESENTED.fingerprint);
    const second = confirm(REPLACING);
    await expect(first).resolves.toBe(false);
    await expect.element(dialog).toMatchTextContent(REPLACING.fingerprint);
    await dialog.getByRole("button", { name: "Trust this key" }).click();
    await expect(second).resolves.toBe(true);
  });

  test("answers no to an open question when the page holding it unmounts", async () => {
    app.render(createElement(Harness));
    await flushPendingUpdates();
    const asked = confirm(PRESENTED);
    await expect
      .element(page.getByRole("dialog", { name: HOST_KEY_CONFIRM_TITLE }))
      .toBeVisible();
    app.unmount();
    await expect(asked).resolves.toBe(false);
  });
});
