/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  COMMAND_LINE_CREDENTIAL_NOTE,
  ManagedSftpSignInKey,
} from "@recurring/ManagedSftpSignInKey";
import { BrowserSshSignInKeyUnusableError } from "@psi/transport/browserSsh/browserSshErrors";
import { REPLACE_SFTP_SIGN_IN_KEY_STEP } from "@psi/managed/managedFailureCopy";
import { managedSftpAuthorizedKeysLine } from "@psi/managed/managedSftpClientKey";

import { createAppMount, flushPendingUpdates } from "./renderApp";

/**
 * The sign-in key panel on an SFTP exchange's page, for each answer the key
 * store gives: a held key, no SFTP exchange, a stored key no run can use, and a
 * read that failed, which must not send the operator to remove an exchange
 * whose key may still be held.
 */

vi.mock("@psi/managed/managedSftpClientKey", () => ({
  managedSftpAuthorizedKeysLine: vi.fn(),
}));

const mockedAuthorizedKeysLine = vi.mocked(managedSftpAuthorizedKeysLine);

const LINE = "ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTY= alcove";
const REMOVE_ADVICE = "remove this exchange";
const READ_FAILED =
  "The sign-in key could not be read; reload the page to try again.";

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  vi.clearAllMocks();
});

describe("the SFTP sign-in key panel", () => {
  test("a held key shows its authorized_keys line", async () => {
    mockedAuthorizedKeysLine.mockResolvedValueOnce(LINE);

    app.render(createElement(ManagedSftpSignInKey, { id: "exchange-1" }));

    await expect.element(page.getByText(LINE)).toBeInTheDocument();
    expect(mockedAuthorizedKeysLine).toHaveBeenCalledWith("exchange-1");
    expect(page.getByText(READ_FAILED).query()).toBeNull();
    expect(page.getByText(COMMAND_LINE_CREDENTIAL_NOTE).query()).toBeNull();
  });

  test("beside a command-line credential, says the line is added beside it", async () => {
    mockedAuthorizedKeysLine.mockResolvedValueOnce(LINE);

    app.render(
      createElement(ManagedSftpSignInKey, {
        id: "exchange-1",
        commandLineCredential: true,
      }),
    );

    await expect.element(page.getByText(LINE)).toBeInTheDocument();
    await expect
      .element(page.getByText(COMMAND_LINE_CREDENTIAL_NOTE))
      .toBeInTheDocument();
  });

  test("an exchange that does not run over SFTP here shows no panel", async () => {
    mockedAuthorizedKeysLine.mockResolvedValueOnce(undefined);

    app.render(createElement(ManagedSftpSignInKey, { id: "exchange-1" }));

    await flushPendingUpdates();
    expect(mockedAuthorizedKeysLine).toHaveBeenCalledWith("exchange-1");
    expect(page.getByText("SFTP sign-in key").query()).toBeNull();
    expect(page.getByText(READ_FAILED).query()).toBeNull();
  });

  test("a stored key no run can use gives the alert's step, without advising a reload", async () => {
    mockedAuthorizedKeysLine.mockRejectedValueOnce(
      new BrowserSshSignInKeyUnusableError({
        cause: new Error("not a key pair"),
      }),
    );

    app.render(createElement(ManagedSftpSignInKey, { id: "exchange-1" }));

    await expect
      .element(page.getByText(REPLACE_SFTP_SIGN_IN_KEY_STEP, { exact: false }))
      .toBeInTheDocument();
    expect(page.getByText("reload", { exact: false }).query()).toBeNull();
    expect(page.getByText(LINE).query()).toBeNull();
  });

  test("a failed read says the key could not be read, without advising removal", async () => {
    mockedAuthorizedKeysLine.mockRejectedValueOnce(
      new Error("the key store could not be opened"),
    );

    app.render(createElement(ManagedSftpSignInKey, { id: "exchange-1" }));

    await expect.element(page.getByText(READ_FAILED)).toBeInTheDocument();
    expect(page.getByText(REMOVE_ADVICE, { exact: false }).query()).toBeNull();
    expect(page.getByText(LINE).query()).toBeNull();
  });
});
