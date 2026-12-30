/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test } from "vitest";

import { commands, page, userEvent } from "vitest/browser";

import { createElement, useState } from "react";

import "@mantine/core/styles.css";

import { AppPage } from "@components/AppPage";
import { NO_SFTP_SIGN_IN } from "@exchange/sftpSignIn";
import { SftpSignInFields } from "@web/SftpSignInFields";

import { refusedKeyFiles, withBcryptRounds } from "../sshKeyFileCases";
import { KEY_FILE_PASSPHRASE } from "../sshKeyFilePassphrase";

import { createAppMount, flushPendingUpdates } from "./renderApp";

import type { SftpSignIn } from "@exchange/sftpSignIn";

// The one control every page takes a one-off SFTP run's sign-in from, against
// key files ssh-keygen wrote.

const keyFileTest = test.skipIf(!(await commands.sshKeyFileToolsAvailable()));

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
});

/** Show the control, and return a reader of what it last gave the page. */
function renderFields(): () => SftpSignIn {
  let held: SftpSignIn = NO_SFTP_SIGN_IN;
  function Fields() {
    const [signIn, setSignIn] = useState(NO_SFTP_SIGN_IN);
    held = signIn;
    return createElement(SftpSignInFields, { signIn, onChange: setSignIn });
  }
  app.render(createElement(AppPage, null, createElement(Fields)));
  return () => held;
}

const radio = (name: string) => page.getByRole("radio", { name });
const chooseButton = () =>
  page.getByRole("button", { name: "Choose private key file" });
const passphrase = () => page.getByLabelText("Passphrase", { exact: true });
const open = () => page.getByRole("button", { name: /^Open key file/ });
const cancel = () => page.getByRole("button", { name: "Cancel" });
const status = () => page.getByRole("status");

async function choose(text: string, name = "id_example"): Promise<void> {
  await userEvent.upload(
    page.elementLocator(
      document.querySelector('input[type="file"]') as HTMLElement,
    ),
    new File([text], name),
  );
}

const encryptedFile = () =>
  commands.makeSshKeyFile({
    kind: "ed25519",
    encrypted: true,
    keygen: ["-a", "1"],
  });

describe("the choice between a password and a private key file", () => {
  test("starts at the password, and drops it for the other choice", async () => {
    const held = renderFields();
    await userEvent.fill(page.getByLabelText("SFTP password"), "typed");
    expect(held()).toEqual({ method: "password", password: "typed" });

    await radio("Private key file").click();
    await expect.element(chooseButton()).toBeVisible();
    expect(page.getByLabelText("SFTP password").query()).toBeNull();
    expect(held()).toEqual({ method: "key-file" });

    await radio("Password").click();
    await expect.element(page.getByLabelText("SFTP password")).toHaveValue("");
  });

  keyFileTest(
    "opens a file with no passphrase as it is chosen, asking for none, and drops it for a file it refuses",
    async () => {
      const held = renderFields();
      await radio("Private key file").click();
      await choose((await commands.makeSshKeyFile({ kind: "ed25519" })).text);
      await expect.element(status()).toHaveTextContent("id_example is open.");
      expect(passphrase().query()).toBeNull();
      expect(held()).toMatchObject({
        method: "key-file",
        keyFile: { name: "id_example", key: { kind: "ed25519" } },
      });

      await choose("not a key", "clients.csv");
      await expect
        .element(page.getByRole("alert"))
        .toMatchTextContent(/^This is not an SSH private key file\./);
      expect(held()).toEqual({ method: "key-file" });
      await expect.element(status()).toHaveTextContent("");
    },
  );
});

describe("a private key file that is refused", () => {
  for (const [refusal, shown] of [
    ["too-large", /^This file is too large /],
    ["public-key-file", /^This is a public key file\./],
    ["putty-file", /^This is a PuTTY key file,/],
    ["unsupported-kind", /^This file's key is of the kind DSA,/],
    ["unsupported-cipher", /protected with ChaCha20-Poly1305,/],
    ["damaged", /^This key file is damaged or incomplete\./],
  ] as const)
    keyFileTest(`shows ${refusal} beside the field`, async () => {
      const held = renderFields();
      await radio("Private key file").click();
      const files = await refusedKeyFiles((spec) =>
        commands.makeSshKeyFile(spec),
      );
      await choose(files[refusal].text);
      await expect.element(page.getByRole("alert")).toMatchTextContent(shown);
      expect(passphrase().query()).toBeNull();
      expect(held()).toEqual({ method: "key-file" });
    });
});

describe("a private key file with a passphrase", () => {
  keyFileTest(
    "stays chosen after a wrong passphrase, opens with the right one, and keeps the focus on its controls",
    async () => {
      const held = renderFields();
      await radio("Private key file").click();
      await userEvent.click(chooseButton());
      await choose((await encryptedFile()).text);

      await expect.element(passphrase()).toHaveFocus();
      await expect
        .element(passphrase())
        .toHaveAccessibleDescription(/^This key file needs its passphrase\./);
      await expect.element(passphrase()).toHaveAttribute("type", "password");
      await expect
        .element(status())
        .toHaveTextContent("id_example is not open yet.");
      expect(page.getByRole("alert").query()).toBeNull();

      await userEvent.fill(passphrase(), "another one");
      await userEvent.keyboard("{Enter}");
      await expect
        .element(page.getByRole("alert"))
        .toMatchTextContent(/^The passphrase does not open this key file\./);
      await expect
        .element(status())
        .toHaveTextContent("id_example is not open yet.");
      expect(held()).toEqual({ method: "key-file" });

      await userEvent.fill(passphrase(), KEY_FILE_PASSPHRASE);
      expect(page.getByRole("alert").query()).toBeNull();
      await open().click();
      await expect.element(status()).toHaveTextContent("id_example is open.");
      expect(passphrase().query()).toBeNull();
      await expect.element(chooseButton()).toHaveFocus();
      expect(held()).toMatchObject({ keyFile: { name: "id_example" } });
    },
  );

  keyFileTest(
    "is worked on until Cancel, which leaves the file and the passphrase in place",
    async () => {
      const held = renderFields();
      await radio("Private key file").click();
      await choose(withBcryptRounds((await encryptedFile()).text, 1024));
      await userEvent.fill(passphrase(), KEY_FILE_PASSPHRASE);
      await open().click();
      await expect
        .element(status())
        .toHaveTextContent(
          "id_example is being opened. This can take a while.",
        );
      await cancel().click();

      await expect.element(passphrase()).toHaveFocus();
      await expect.element(passphrase()).toHaveValue(KEY_FILE_PASSPHRASE);
      await expect
        .element(status())
        .toHaveTextContent("id_example is not open yet.");
      expect(cancel().query()).toBeNull();
      expect(page.getByRole("alert").query()).toBeNull();
      expect(held()).toEqual({ method: "key-file" });
    },
  );

  keyFileTest(
    "gives the page nothing once the other choice is made while it is worked on",
    async () => {
      const held = renderFields();
      await radio("Private key file").click();
      await choose(withBcryptRounds((await encryptedFile()).text, 1024));
      await userEvent.fill(passphrase(), KEY_FILE_PASSPHRASE);
      await open().click();
      await expect.element(cancel()).toBeVisible();
      await radio("Password").click();
      await flushPendingUpdates();
      expect(held()).toEqual({ method: "password", password: "" });

      await radio("Private key file").click();
      await expect.element(status()).toHaveTextContent("");
      expect(passphrase().query()).toBeNull();
    },
  );
});
