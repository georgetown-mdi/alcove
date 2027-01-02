/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement, useState } from "react";

import {
  EMPTY_SAVE_FIELDS,
  WINDOWS_PATH_NOT_OPENED_BY_IMAGE,
} from "@exchange/saveExchangeModel";
import { SaveExchangeSection } from "@exchange/SaveExchangeSection";

import { createAppMount } from "./renderApp";
import { expectSharedFolderPartnerNote } from "./sharedFolderPartnerNote";
import { listenForStatus } from "./spokenStatus";

import type {
  CliTransport,
  SaveExchangeFields,
} from "@exchange/saveExchangeModel";
import type { AlertContent } from "@components/csvIntake";
import type { GeneratedInvitation } from "@psi/invitation";
import type { SavedExchange } from "@exchange/SaveExchangeSection";

// The page after an exchange file is saved: what it shows, in the order it is
// done, and where the focus goes on a save, on Change and on a failed save.

const app = createAppMount();

afterEach(() => {
  app.unmount();
});

const FILE = "alcove-exchange-2027-01-02.yaml";
const FAILED: AlertContent = {
  title: "Could not save the exchange file",
  message: "Try again.",
};

/** The save step with a save that lands, or fails where `fails` says so, a
 * moment after the press, each with an invitation of its own. */
function SavePage({
  transport,
  start,
  fails,
}: {
  transport: CliTransport;
  start: Partial<SaveExchangeFields>;
  fails: () => boolean;
}) {
  const [fields, setFields] = useState({ ...EMPTY_SAVE_FIELDS, ...start });
  const [saved, setSaved] = useState<SavedExchange>();
  const [saving, setSaving] = useState(false);
  const [alert, setAlert] = useState<AlertContent>();
  const [count, setCount] = useState(1);
  const onSave = () => {
    setSaving(true);
    setAlert(undefined);
    setTimeout(() => {
      setSaving(false);
      if (fails()) {
        setAlert(FAILED);
        return;
      }
      setCount(count + 1);
      setSaved({
        invitation: {
          encoded: `INVITATION_${count}`,
          expires: "2027-01-02T08:00:00.000Z",
        } as GeneratedInvitation,
        fileName: FILE,
        fields,
      });
    }, 20);
  };
  return createElement(
    "main",
    null,
    createElement(SaveExchangeSection, {
      transport,
      fields,
      saved,
      saving,
      alert,
      onFields: setFields,
      onSave,
      onBack: () => undefined,
    }),
  );
}

function renderPage(
  transport: CliTransport,
  start: Partial<SaveExchangeFields>,
  fails: () => boolean = () => false,
) {
  app.render(createElement(SavePage, { transport, start, fails }));
}

const save = () => page.getByRole("button", { name: "Save exchange file" });
const folder = () => page.getByRole("textbox", { name: "Shared folder" });
const change = () => page.getByRole("button", { name: "Change shared folder" });
const copyDocker = () =>
  page.getByRole("button", {
    name: "Copy exchange command for Docker",
    exact: true,
  });
const copyInstalled = () =>
  page.getByRole("button", {
    name: "Copy exchange command for an installed Alcove",
  });
const copyWindows = () =>
  page.getByRole("button", {
    name: "Copy exchange command for Docker for Windows",
  });
const commandsShown = (start: string) =>
  [...document.querySelectorAll("pre")]
    .map((block) => block.textContent)
    .filter((text) => text.startsWith(start));
const commandShown = (start: string) => commandsShown(start)[0];
const pageText = () => document.querySelector("main")?.textContent ?? "";

describe("a saved shared-folder exchange", () => {
  test("is one list: the file, the invitation with its expiry, the command", async () => {
    renderPage("filedrop", { sharedDirectory: "/exchanges/alcove" });
    await expectSharedFolderPartnerNote();
    await save().click();
    await expect.element(change()).toBeVisible();
    await expect.element(save()).not.toBeInTheDocument();
    await expect.element(folder()).not.toBeInTheDocument();

    const shown = pageText();
    const inOrder = [
      "Shared folder: /exchanges/alcove",
      FILE,
      "Your browser is saving this file",
      "Send the invitation to your partner",
      "This invitation expires",
      "Invitation as text",
      "Download invitation.txt",
      "Send it only to your partner. Delete it after your run.",
      "Run the exchange",
      "the same three result files you would download here",
      "docker run",
      "alcove exchange your-data.csv",
    ].map((text) => shown.indexOf(text));
    expect(inOrder).not.toContain(-1);
    expect(inOrder).toEqual([...inOrder].sort((a, b) => a - b));
    for (const gone of [
      "no credentials",
      "only the transport differs",
      "does not run shared-folder exchanges",
      "once it is sent",
    ])
      expect(shown).not.toContain(gone);
    await expectSharedFolderPartnerNote();
  });

  test("has each command on one line, with Copy", async () => {
    renderPage("filedrop", { sharedDirectory: "/exchanges/alcove" });
    await save().click();
    await expect.element(copyDocker()).toBeVisible();
    await expect.element(copyInstalled()).toBeVisible();
    expect(commandShown("docker run")).toContain(
      "--mount type=bind,src=/exchanges/alcove,dst=/exchanges/alcove ",
    );
    for (const block of document.querySelectorAll("pre"))
      expect(getComputedStyle(block).whiteSpace).toBe("pre");
  });

  test("names a folder of the operator's own to run from, and one Docker command at another path", async () => {
    renderPage("filedrop", { sharedDirectory: "/exchanges/alcove" });
    await save().click();
    await expect.element(copyDocker()).toBeVisible();
    for (const said of [
      "put it in a folder of your own, not the shared folder, with the exchange file and your data file.",
      "Linux/macOS, running Alcove from its Docker image. Replace /path/to/your/exchange-folder with the folder that holds those files.",
      "With Alcove installed, run from the folder that holds those files:",
    ])
      expect(pageText()).toContain(said);
    expect(pageText()).not.toContain("Windows");
    expect(commandsShown("docker run")).toHaveLength(1);
    expect(copyWindows().query()).toBeNull();
  });

  test("on Windows says how to use the image, and then has both its commands", async () => {
    renderPage("filedrop", { sharedDirectory: "C:\\Shared\\alcove" });
    await save().click();
    await expect.element(copyInstalled()).toBeVisible();
    await expect
      .element(
        page.getByText(WINDOWS_PATH_NOT_OPENED_BY_IMAGE, { exact: true }),
      )
      .toBeVisible();
    expect(copyDocker().query()).toBeNull();
    expect(copyWindows().query()).toBeNull();

    await change().click();
    await userEvent.fill(folder(), "/rendezvous");
    await save().click();
    await expect.element(page.getByText("INVITATION_2")).toBeInTheDocument();
    await expect.element(copyDocker()).toBeVisible();
    await expect.element(copyWindows()).toBeVisible();
    await expect.element(copyInstalled()).toBeVisible();
    const commands = commandsShown("docker run");
    expect(commands).toHaveLength(2);
    expect(commands[0]).toContain(
      "src=/path/to/your/shared-directory,dst=/rendezvous",
    );
    expect(commands[1]).toContain(
      "src=C:\\path\\to\\your\\shared-directory,dst=/rendezvous",
    );
    for (const said of [
      "Linux/macOS, running Alcove from its Docker image. Replace /path/to/your/exchange-folder with the folder that holds those files, and /path/to/your/shared-directory with the shared folder.",
      "Windows (in PowerShell), running Alcove from its Docker image. Replace C:\\path\\to\\your\\exchange-folder with the folder that holds those files, and C:\\path\\to\\your\\shared-directory with the shared folder.",
      "With Alcove installed, where that machine has the shared folder at /rendezvous, run from the folder that holds those files:",
    ])
      expect(pageText()).toContain(said);
    expect(pageText()).not.toContain("cannot open a folder");
  });

  test("gives the focus to the page's heading, and says where the invitation is", async () => {
    renderPage("filedrop", { sharedDirectory: "/exchanges/alcove" });
    const status = listenForStatus();
    await save().click();
    await expect.element(page.getByRole("heading", { level: 1 })).toHaveFocus();
    await expect
      .poll(() => status.heard())
      .toContain(
        `Your browser is saving ${FILE}. The invitation for your partner and the command to run are below.`,
      );
    status.stop();
  });

  test("Change opens the form with its values and the focus in it, and a save replaces the invitation", async () => {
    renderPage("filedrop", { sharedDirectory: "/exchanges/alcove" });
    await save().click();
    await change().click();
    await expect.element(folder()).toHaveFocus();
    await expect.element(folder()).toHaveValue("/exchanges/alcove");

    // Until the next save, the commands are those of the file saved before.
    await userEvent.fill(folder(), "/exchanges/next");
    await expect.element(page.getByText("INVITATION_1")).toBeInTheDocument();
    expect(commandShown("docker run")).not.toContain("/exchanges/next");

    await save().click();
    await expect.element(page.getByText("INVITATION_2")).toBeInTheDocument();
    await expect
      .element(page.getByText("INVITATION_1"))
      .not.toBeInTheDocument();
    await expect.element(folder()).not.toBeInTheDocument();
    await expect.element(page.getByRole("heading", { level: 1 })).toHaveFocus();
    expect(commandShown("docker run")).toContain("dst=/exchanges/next ");
  });

  test("a failed save keeps the form and the focus, and says nothing was saved again", async () => {
    let failing = true;
    renderPage(
      "filedrop",
      { sharedDirectory: "/exchanges/alcove" },
      () => failing,
    );
    await save().click();
    await expect.element(page.getByText(FAILED.title)).toBeVisible();
    await expect.element(save()).toHaveFocus();
    await expect.element(folder()).toHaveValue("/exchanges/alcove");

    failing = false;
    await save().click();
    await change().click();
    failing = true;
    const status = listenForStatus();
    await save().click();
    await expect.element(page.getByText(FAILED.title)).toBeVisible();
    await expect.element(save()).toHaveFocus();
    expect(status.heard().join("\n")).not.toContain("Your browser is saving");
    status.stop();
  });
});

test("a saved SFTP exchange closes to its server, and keeps what is left to add", async () => {
  renderPage("sftp", { host: "sftp.example.org", username: "ana" });
  await save().click();
  await expect.element(copyInstalled()).toBeVisible();
  for (const said of [
    "put it in one folder with the exchange file and your data file.",
    "With Alcove installed, run from the folder that holds those files:",
  ])
    expect(pageText()).toContain(said);
  expect(pageText()).not.toContain("not the shared folder");
  const changeSftp = page.getByRole("button", {
    name: "Change SFTP connection",
  });
  await expect.element(changeSftp).toBeVisible();
  await expect.element(copyInstalled()).toBeVisible();
  expect(copyDocker().query()).toBeNull();
  for (const said of [
    "What is left to add to the file is your SFTP key or password",
    "This file runs the SFTP exchange in the Alcove command-line tool",
  ])
    await expect.element(page.getByText(said, { exact: false })).toBeVisible();

  await changeSftp.click();
  const host = page.getByRole("textbox", { name: "SFTP server address" });
  await expect.element(host).toHaveFocus();
  await expect.element(host).toHaveValue("sftp.example.org");
});
