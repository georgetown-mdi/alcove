/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

// Load Mantine's stylesheet so components render with their real geometry.
import "@mantine/core/styles.css";

import {
  CRONTAB_ACCOUNT_NOTE,
  CRON_PERCENT_NOTE,
  FOLDER_OWNED_BY_IMAGE_ACCOUNT_NOTE,
  PASTED_TEXT_ESCAPING_NOTE,
  PODMAN_CRON_LINGERING_COMMAND,
  PODMAN_CRON_LINGERING_NOTE,
} from "@psi/scheduledRunCommand";
import { RecurringHandoff } from "@console/RecurringHandoff";

import { createAppMount, flushPendingUpdates } from "./renderApp";

import type { JobHandoff } from "@alcove/console-job-api/jobHandoff";

const JOB_ID = "job-9";

/** A zero-setup (Direct) sftp hand-off: a command template with a placeholder
 * credential path. */
const COMMAND_HANDOFF = {
  mode: "zeroSetup",
  channel: "sftp",
  usedKeyFile: false,
  credentialPasted: false,
  usedSigningIdentity: false,
  bindPaths: [],
  template: {
    kind: "command",
    argv: [
      "alcove",
      "sftp://sftp.example.gov:2222/exchange",
      "--server-username=linkage",
      "--server-host-key-fingerprint=SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      "--server-password=@/path/to/your/credential-file",
      "input.csv",
      "./",
    ],
  },
} satisfies JobHandoff;

/** A zero-setup filedrop hand-off whose `--identity` label has a space, to
 * exercise the cron (POSIX) vs Windows (cmd) quoting divergence. */
const SPACED_COMMAND_HANDOFF = {
  mode: "zeroSetup",
  channel: "filedrop",
  usedKeyFile: false,
  credentialPasted: false,
  usedSigningIdentity: false,
  bindPaths: [{ path: "/rendezvous", readOnly: false }],
  template: {
    kind: "command",
    argv: [
      "alcove",
      "file:///rendezvous",
      "--identity=Agency A",
      "input.csv",
      "./",
    ],
  },
} satisfies JobHandoff;

/** An invitation (exchange) sftp hand-off: the command over the working folder's
 * files, which the panel has the operator copy. */
const EXCHANGE_HANDOFF = {
  mode: "exchange",
  channel: "sftp",
  usedKeyFile: true,
  credentialPasted: false,
  usedSigningIdentity: false,
  bindPaths: [],
  template: {
    kind: "workingFolder",
    argv: ["alcove", "exchange", "input.csv", "./"],
  },
} satisfies JobHandoff;

/** The same hand-off where alcove.yaml names a key_store, so there is no
 * .alcove.key. */
const KEY_STORE_HANDOFF = {
  ...EXCHANGE_HANDOFF,
  usedKeyFile: false,
} satisfies JobHandoff;

/** The same invitation hand-off for a run that signed its receipts, which adds
 * the copy-the-identity step and the timestamped-receipt note. */
const SIGNED_EXCHANGE_HANDOFF = {
  ...EXCHANGE_HANDOFF,
  usedSigningIdentity: true,
} satisfies JobHandoff;

/** Stub the same-origin hand-off endpoint at the global fetch boundary. A null body
 * makes it 404 (the unavailable case). `rendezvous` is the console's report,
 * which says where a default signing key outside the working folder is. */
function stubHandoff(
  body: unknown | null,
  rendezvous: unknown = { configured: false },
): void {
  const realFetch = window.fetch.bind(window);
  vi.stubGlobal(
    "fetch",
    (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (url === `/api/jobs/${JOB_ID}/handoff`) {
        if (body === null)
          return Promise.resolve(new Response(null, { status: 404 }));
        return Promise.resolve(
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      if (url === "/api/jobs/rendezvous")
        return Promise.resolve(
          new Response(JSON.stringify(rendezvous), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      return realFetch(input, init);
    },
  );
}

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  vi.unstubAllGlobals();
});

const HANDOFF_HEADING = "Run this exchange on a schedule";

describe("RecurringHandoff panel", () => {
  test("shows the Direct-run command and both scheduler snippets", async () => {
    stubHandoff(COMMAND_HANDOFF);
    app.render(createElement(RecurringHandoff, { jobId: JOB_ID }));

    await expect
      .element(page.getByRole("heading", { name: HANDOFF_HEADING }))
      .toBeInTheDocument();

    const text = () => app.container.textContent;
    // The command template, including the portable pin and the placeholder credential.
    expect(text()).toContain(
      'docker run --rm --user "$(id -u):$(id -g)" --mount ' +
        '"type=bind,src=/path/to/your/exchange-folder,dst=/work"',
    );
    // The same command for rootless Podman, which takes a user namespace
    // where Docker takes --user.
    expect(text()).toContain(
      "podman run --rm --userns=keep-id:uid=1000,gid=1000 --mount " +
        '"type=bind,src=/path/to/your/exchange-folder,dst=/work"',
    );
    // The Windows form of the command takes no account option.
    const windowsRun = Array.from(app.container.querySelectorAll("pre"))
      .map((block) => block.textContent)
      .find((code) => code.startsWith("docker run") && code.includes("C:\\"));
    expect(windowsRun).toContain(
      'docker run --rm --mount "type=bind,src=C:\\path\\to\\your\\exchange-folder,dst=/work"',
    );
    expect(windowsRun).not.toContain("--user");
    expect(windowsRun).not.toContain("$(");
    expect(text()).toContain("Windows (in PowerShell), running Alcove");
    expect(text()).toContain("sftp://sftp.example.gov:2222/exchange");
    expect(text()).toContain("--server-host-key-fingerprint=SHA256:");
    expect(text()).toContain(
      "--server-password=@/path/to/your/credential-file",
    );
    expect(text()).toContain("input.csv ./");
    expect(text()).not.toContain("$(date");

    // Both scheduler snippets, and the line for an installed Alcove.
    expect(text()).toContain("0 2 * * * /usr/bin/docker run");
    expect(text()).toContain("Register-ScheduledTask");
    expect(text()).toContain(
      'cd "/path/to/your/exchange-folder" && "/path/to/alcove"',
    );
    // Which crontab the line goes in, and the account option a folder handed
    // to the image's account leaves out.
    expect(text()).toContain(CRONTAB_ACCOUNT_NOTE);
    expect(text()).toContain(PASTED_TEXT_ESCAPING_NOTE);
    expect(text()).toContain(CRON_PERCENT_NOTE);
    expect(text()).toContain(PODMAN_CRON_LINGERING_NOTE);
    expect(
      Array.from(app.container.querySelectorAll("pre")).map(
        (block) => block.textContent,
      ),
    ).toContain(PODMAN_CRON_LINGERING_COMMAND);
    expect(text()).toContain(FOLDER_OWNED_BY_IMAGE_ACCOUNT_NOTE);
    // The input file the command reads is named as one to put in the folder.
    expect(text()).toContain("Put your input file in that folder as input.csv");

    // A Direct run has no key file to copy.
    expect(text()).toContain("no shared secret");
    expect(text()).not.toContain(".alcove.key");

    await expect
      .element(
        page.getByRole("link", {
          name: "recurring exchange reference (opens in a new tab)",
        }),
      )
      .toHaveAttribute(
        "href",
        "https://alcoveproject.org/docs/CLI#recurring-exchange",
      );
  });

  test("quotes a spaced Direct label POSIX for cron and cmd-style for Windows", async () => {
    stubHandoff(SPACED_COMMAND_HANDOFF);
    app.render(createElement(RecurringHandoff, { jobId: JOB_ID }));

    await expect
      .element(page.getByRole("heading", { name: HANDOFF_HEADING }))
      .toBeInTheDocument();

    const text = () => app.container.textContent;
    // The cron line honors POSIX single quotes; the Windows line's cmd-honored
    // double quotes are doubled inside its PowerShell string.
    expect(text()).toContain("'--identity=Agency A'");
    expect(text()).toContain('""--identity=Agency A""');
    // The shared folder is mounted at its fixed mount point, on Windows too.
    expect(text()).toContain(
      '--mount "type=bind,src=/path/to/your/shared-directory,' +
        'dst=/rendezvous"',
    );
    expect(text()).toContain(
      '--mount ""type=bind,src=C:\\path\\to\\your\\shared-directory,' +
        'dst=/rendezvous""',
    );
    expect(text()).toContain(
      "The Docker commands mount /path/to/your/shared-directory at " +
        "/rendezvous. Replace each /path/to/your/ path " +
        "(C:\\path\\to\\your\\ in the Windows commands) with your own folder, " +
        "and leave /rendezvous as written.",
    );
  });

  test("shows the step copying the exchange files, and the command, for an invitation run", async () => {
    stubHandoff(EXCHANGE_HANDOFF);
    app.render(createElement(RecurringHandoff, { jobId: JOB_ID }));

    await expect
      .element(page.getByRole("heading", { name: HANDOFF_HEADING }))
      .toBeInTheDocument();

    const text = () => app.container.textContent;
    // The step copying both files and the exchange command the hand-off states.
    expect(text()).toContain(
      "Copy alcove.yaml and .alcove.key from your working folder",
    );
    expect(text()).toContain("exchange input.csv ./");
    expect(text()).toContain("alcove-results-<time>.csv");
    // Both scheduler snippets.
    expect(text()).toContain("0 2 * * *");
    expect(text()).toContain("Register-ScheduledTask");
    // An unsigned run is told nothing about copying a signing identity.
    expect(text()).not.toContain("Copy your signing key");
    // The secret is in the key file, so no key store is named.
    expect(text()).not.toContain("key_store");
  });

  test("an exchange whose secret is in a key store has alcove.yaml copied alone, and names no .alcove.key", async () => {
    stubHandoff(KEY_STORE_HANDOFF);
    app.render(createElement(RecurringHandoff, { jobId: JOB_ID }));

    await expect
      .element(page.getByRole("heading", { name: HANDOFF_HEADING }))
      .toBeInTheDocument();

    const text = () => app.container.textContent;
    expect(text()).toContain(
      "Copy alcove.yaml from your working folder into a folder on the " +
        "scheduling machine",
    );
    expect(text()).toContain(
      "the shared secret is in the Vault secret that key_store in alcove.yaml " +
        "names",
    );
    expect(text()).toContain(
      "so the scheduled run must be able to sign in to that Vault.",
    );
    expect(text()).toContain(
      "To check, run alcove doctor key-store in that folder the way the " +
        "scheduled run runs: with the installed Alcove, or in a container " +
        "started with the same options as the command below. Run it as the " +
        "account the schedule uses.",
    );
    expect(text()).toContain(
      "A container also needs the file holding the Vault sign-in token " +
        "mounted in it, which the commands below do not do. That file is the " +
        "one key_store.auth.service_account_token in alcove.yaml names, or " +
        "/var/run/secrets/kubernetes.io/serviceaccount/token where it names " +
        "none.",
    );
    for (const block of app.container.querySelectorAll("pre"))
      expect(block.textContent).not.toContain("serviceaccount");
    expect(text()).toContain(
      "To schedule it on this computer, do not copy this file:",
    );
    expect(text()).not.toContain(".alcove.key");
    expect(text()).toContain("exchange input.csv ./");
  });

  test("the step copying a signing key names where the console keeps the default one", async () => {
    const signingFolderIdentity = {
      folder: "C:\\Users\\dana\\AppData\\Local\\alcove",
      fileName: "alcove-signing-identity.json",
      inSharedFolder: false,
      inSharedFolderUncertain: false,
      alsoInWorkingFolder: false,
    };
    for (const [rendezvous, place] of [
      [{ configured: false }, "in your working folder"],
      [
        { configured: false, signingFolderIdentity },
        `as ${signingFolderIdentity.fileName} in ${signingFolderIdentity.folder}`,
      ],
    ] as const) {
      stubHandoff(SIGNED_EXCHANGE_HANDOFF, rendezvous);
      app.render(createElement(RecurringHandoff, { jobId: JOB_ID }));
      await expect
        .element(page.getByText("This run signs its receipt"))
        .toMatchTextContent(
          `with the signing key at the location you chose on the console: the default one, or the file you picked or your alcove.yaml names. The console keeps the default one ${place}. Copy that key's file`,
        );
      app.unmount();
      vi.unstubAllGlobals();
    }
  });

  test("the panel shows before the console says where its default key is, and names no place when it cannot", async () => {
    let fail = (): void => {};
    const failed = new Promise<Response>((resolve) => {
      fail = () => resolve(new Response(null, { status: 500 }));
    });
    let asked = 0;
    stubHandoff(SIGNED_EXCHANGE_HANDOFF);
    const answered = window.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== "/api/jobs/rendezvous")
        return answered(input, init);
      asked += 1;
      return failed.then((response) => response.clone());
    });
    app.render(createElement(RecurringHandoff, { jobId: JOB_ID }));

    const step = page.getByText("This run signs its receipt");
    const noPlace =
      "the default one, or the file you picked or your alcove.yaml names. Copy that key's file";
    await expect.element(step).toMatchTextContent(noPlace);
    await expect.poll(() => asked, { timeout: 5000 }).toBe(1);
    fail();
    await expect.poll(() => asked, { timeout: 5000 }).toBe(3);
    await flushPendingUpdates();
    await expect.element(step).toMatchTextContent(noPlace);
  });

  test("a signed WebRTC run's hand-off has the working folder's alcove.yaml and .alcove.key copied, and its signing key mounted", async () => {
    stubHandoff({
      mode: "exchange",
      channel: "webrtc",
      usedKeyFile: true,
      credentialPasted: false,
      usedSigningIdentity: true,
      bindPaths: [
        { path: "/path/to/your/signing-identity.json", readOnly: true },
      ],
      template: {
        kind: "workingFolder",
        argv: [
          "alcove",
          "exchange",
          "--log-file=exchange.log",
          "input.csv",
          "./",
        ],
      },
    } satisfies JobHandoff);
    app.render(createElement(RecurringHandoff, { jobId: JOB_ID }));

    await expect
      .element(page.getByRole("heading", { name: HANDOFF_HEADING }))
      .toBeInTheDocument();

    const text = () => app.container.textContent;
    expect(text()).toContain(
      "Copy alcove.yaml and .alcove.key from your working folder into a " +
        "folder on the scheduling machine",
    );
    expect(text()).toContain(
      "To schedule it on this computer, do not copy these two files: use your " +
        "working folder as the exchange folder in the commands below.",
    );
    expect(text()).toContain(
      "your partner's fingerprint once a run has recorded it",
    );
    const identityPath = "/path/to/your/signing-identity.json";
    expect(text()).toContain(
      `set signing.identity_file in alcove.yaml to ${identityPath}`,
    );
    expect(text()).toContain(`dst=${identityPath},readonly`);
    expect(text()).not.toContain("into that folder");
    expect(text()).toContain("every Docker schedule line below");
    expect(text()).toContain("exchange --log-file=exchange.log input.csv ./");
  });

  test("a WebRTC run with nothing to set first shows no heading for it", async () => {
    stubHandoff({ ...EXCHANGE_HANDOFF, channel: "webrtc" });
    app.render(createElement(RecurringHandoff, { jobId: JOB_ID }));

    await expect
      .element(page.getByRole("heading", { name: HANDOFF_HEADING }))
      .toBeInTheDocument();
    expect(app.container.textContent).toContain("exchange input.csv ./");
    expect(page.getByText("Before you schedule it").query()).toBeNull();
  });

  test("the invitation run's command and schedule lines are the hand-off's own", async () => {
    stubHandoff({
      ...EXCHANGE_HANDOFF,
      template: {
        ...EXCHANGE_HANDOFF.template,
        argv: ["alcove", "exchange", "clients.csv", "matches.csv"],
      },
    } satisfies JobHandoff);
    app.render(createElement(RecurringHandoff, { jobId: JOB_ID }));

    await expect
      .element(page.getByRole("heading", { name: HANDOFF_HEADING }))
      .toBeInTheDocument();

    const text = () => app.container.textContent;
    expect(text()).toMatch(
      /0 2 \* \* \* \/usr\/bin\/docker run .* exchange clients\.csv matches\.csv/,
    );
    expect(text()).toContain("Register-ScheduledTask");
    expect(text()).not.toContain("input.csv");
  });

  test("adds the copy-the-identity step for a run that signed its receipts", async () => {
    stubHandoff(SIGNED_EXCHANGE_HANDOFF);
    app.render(createElement(RecurringHandoff, { jobId: JOB_ID }));

    await expect
      .element(page.getByRole("heading", { name: HANDOFF_HEADING }))
      .toBeInTheDocument();

    const text = () => app.container.textContent;
    // Copy the identity rather than minting a new one: a fresh key would have a
    // fingerprint the partner has not pinned.
    expect(text()).toContain(
      "Copy your signing key to the scheduling machine, outside that folder",
    );
    expect(text()).toContain("do not run alcove signing fingerprint there");
    // The schedule accumulates a receipt trail rather than overwriting one file.
    expect(text()).toContain("timestamped receipt");
  });

  test("names a path Docker cannot mount and shows the installed-Alcove lines instead", async () => {
    stubHandoff({
      ...SPACED_COMMAND_HANDOFF,
      bindPaths: [{ path: "/srv/a,b", readOnly: false }],
    } satisfies JobHandoff);
    app.render(createElement(RecurringHandoff, { jobId: JOB_ID }));

    await expect
      .element(page.getByRole("heading", { name: HANDOFF_HEADING }))
      .toBeInTheDocument();

    const text = () => app.container.textContent;
    expect(text()).toContain(
      "The Docker commands are not shown because /srv/a,b contains a comma",
    );
    expect(text()).not.toContain("docker run --rm");
    expect(text()).not.toContain("Register-ScheduledTask");
    expect(text()).toContain("'--identity=Agency A' input.csv ./");
    expect(text()).toContain(
      'cd "/path/to/your/exchange-folder" && "/path/to/alcove"',
    );
    expect(text()).toContain(CRONTAB_ACCOUNT_NOTE);
    expect(text()).toContain(PASTED_TEXT_ESCAPING_NOTE);
    expect(text()).toContain(CRON_PERCENT_NOTE);
    expect(text()).not.toContain(FOLDER_OWNED_BY_IMAGE_ACCOUNT_NOTE);
  });

  test.each([
    ["a Direct run", SPACED_COMMAND_HANDOFF],
    ["an invitation run", EXCHANGE_HANDOFF],
  ])(
    "withholds every command for %s whose path holds a line break",
    async (_name, handoff) => {
      stubHandoff({
        ...handoff,
        bindPaths: [{ path: "/srv/a\nb", readOnly: false }],
      } satisfies JobHandoff);
      app.render(createElement(RecurringHandoff, { jobId: JOB_ID }));

      await expect
        .element(page.getByRole("heading", { name: HANDOFF_HEADING }))
        .toBeInTheDocument();

      const text = () => app.container.textContent;
      expect(text()).toContain(
        "No command to run or schedule this exchange is shown because " +
          "/srv/a\\x0ab contains a line break",
      );
      expect(text()).toContain(
        "Move that folder to a path without such a character, and set the " +
          "new path in the configuration.",
      );
      expect(text()).not.toContain("docker run --rm");
      expect(text()).not.toContain("Register-ScheduledTask");
      expect(text()).not.toContain("/path/to/alcove");
      expect(text()).not.toContain("input.csv ./");
      expect(text()).not.toContain("Schedule it");
      expect(text()).not.toContain("Run the exchange");
      expect(text()).not.toContain(
        "Run this command on the scheduling machine",
      );
      expect(text()).toContain("Put your input file in that folder");
      expect(text()).toContain("recurring exchange reference");
    },
  );

  test("renders nothing for a hand-off whose argv is not an alcove command", async () => {
    stubHandoff({
      ...COMMAND_HANDOFF,
      template: { kind: "command", argv: ["x"] },
    });
    app.render(createElement(RecurringHandoff, { jobId: JOB_ID }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(app.container.textContent).not.toContain(HANDOFF_HEADING);
  });

  test("renders nothing when the hand-off is unavailable (non-blocking)", async () => {
    stubHandoff(null);
    app.render(createElement(RecurringHandoff, { jobId: JOB_ID }));
    // Give the fetch a tick to resolve to a 404, then confirm the panel never
    // appears (only the provider's injected <style> occupies the container).
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(app.container.textContent).not.toContain(HANDOFF_HEADING);
  });
});
