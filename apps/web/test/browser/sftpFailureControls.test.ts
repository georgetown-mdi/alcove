/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test } from "vitest";

import { createElement, useState } from "react";

import "@mantine/core/styles.css";

import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";

import {
  BrowserSftpConnectTimeoutError,
  BrowserSftpTransport,
} from "@psi/transport/browserSsh/browserSftpTransport";
import {
  BrowserSftpKeyFileMissingError,
  BrowserSftpPasswordMissingError,
} from "@psi/transport/browserSsh/browserSftpSignInRefusal";
import {
  BrowserSshAuthenticationRefusedError,
  BrowserSshConnectionsRefusedError,
  BrowserSshPasswordNotOfferedError,
  BrowserSshPasswordRefusedError,
  BrowserSshRelayClosedError,
  BrowserSshSignInKeyUnusableError,
  BrowserSshSignInUnfinishedError,
  BrowserSshSubsystemRefusedError,
  BrowserSshUnreadLimitError,
} from "@psi/transport/browserSsh/browserSshErrors";
import { AppPage } from "@components/AppPage";
import { BrowserHostKeyFirstUseRefusedError } from "@psi/transport/browserSsh/browserHostKeyTrust";
import { BrowserSftpFileHandlingMismatchError } from "@psi/transport/browserSftpFileHandlingMismatch";
import { BrowserSftpFolderError } from "@psi/transport/browserSftpFolderError";
import { WebAcceptorExchangeSection } from "@web/WebAcceptorExchangeSection";
import { WebInviterExchangeSection } from "@web/WebInviterExchangeSection";
import { browserSftpHostKeyProbe } from "@psi/transport/sftpRunConnection";
import { emptySftpSignIn } from "@exchange/sftpSignIn";
import { failureFor } from "@exchange/runFailure";
import { initialRun } from "@exchange/exchangeRun";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { failureArea, failureControlNames } from "./failureArea";

import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { ExchangeSeat } from "@exchange/exchangeRun";
import type { FailureCause } from "@alcove/failure-causes/failureCause";
import type { FileTransportClient } from "@alcove/file-sync/fileSyncConnection";
import type { GeneratedInvitation } from "@psi/invitation";
import type { RunFailure } from "@exchange/runFailure";

// The failures of a one-off browser SFTP run, on each side of the invitation:
// one whose text names the folder, the relay or the username comes with a
// control that changes it, on each side that can. The inviter sets all three.
// The acceptor sets the username and can enter a relay of its own, and the
// folder is the partner's.

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
});

const EXPIRES = new Date(Date.now() + 60 * 60 * 1000).toISOString();
const SEATS = ["inviter", "acceptor"] as const;

const SERVER = { host: "sftp.example.org", username: "ana" };

/** What the read of the server's key raises where the relay at `relayUrl` does
 * as `stopped` says, and with none, as this browser finds it. */
function firstConnection(relayUrl: string, stopped?: Error): Promise<unknown> {
  return browserSftpHostKeyProbe({
    relayUrl,
    ...(stopped !== undefined && {
      transport: () =>
        new BrowserSftpTransport({
          relayUrl,
          password: "never sent",
          dial: () => Promise.reject(stopped),
        }) as FileTransportClient,
    }),
  })({ channel: "sftp", server: SERVER }).then(
    () => {
      throw new Error("the relay let the run connect");
    },
    (error: unknown) => error,
  );
}

const caused = (cause: FailureCause) =>
  markFailureCause(new Error(failureCauseSentence(cause)), cause);

const RELAY = "wss://relay.example.org/sftp";

/** Nothing listens on the discard port. */
const NO_RELAY = "ws://127.0.0.1:9/sftp";

const noShow = {
  kind: "partner-never-arrived",
  channel: "sftp",
  waitedMs: 60 * 60 * 1000,
} as const;

interface Row {
  name: string;
  error: () => unknown;
  /** Why the text names one of the three and no control changes it. */
  stepElsewhere?: string;
}

const FAILURES: ReadonlyArray<Row> = [
  ...(["missing", "not-readable", "not-writable"] as const).flatMap((problem) =>
    ["/exchanges/county", ""].map((folder) => ({
      name: `a ${problem} ${folder === "" ? "home directory" : "folder"}`,
      error: () => new BrowserSftpFolderError(problem, folder),
    })),
  ),
  {
    name: "a relay that did not open",
    error: () => firstConnection(NO_RELAY),
  },
  ...[
    { name: "could not reach the server", code: 4001 },
    { name: "shut down", code: 1001 },
    { name: "refused the connection", code: 1008 },
  ].map(({ name, code }) => ({
    name: `a relay that ${name}`,
    error: () =>
      firstConnection(RELAY, new BrowserSshRelayClosedError(code, "", false)),
  })),
  {
    name: "a server that did not answer through the relay",
    error: () =>
      firstConnection(
        RELAY,
        new BrowserSftpConnectTimeoutError("handshake", 30_000),
      ),
  },
  {
    name: "a server that refuses the relay's connections",
    error: () => new BrowserSshConnectionsRefusedError(),
  },
  {
    name: "a server that did not start SFTP",
    error: () => new BrowserSftpConnectTimeoutError("sftp-start", 30_000),
  },
  {
    name: "a server that refused SFTP",
    error: () => new BrowserSshSubsystemRefusedError(),
  },
  {
    name: "a server that sent too much",
    error: () => new BrowserSshUnreadLimitError(1),
  },
  {
    name: "a refused password",
    error: () => new BrowserSshPasswordRefusedError("ana"),
  },
  {
    name: "a server that takes no password",
    error: () => new BrowserSshPasswordNotOfferedError("ana"),
  },
  {
    name: "a missing password",
    error: () => new BrowserSftpPasswordMissingError(),
  },
  {
    name: "a refused key file",
    error: () => new BrowserSshAuthenticationRefusedError("ana", "key-file"),
  },
  {
    name: "a missing key file",
    error: () => new BrowserSftpKeyFileMissingError(),
  },
  {
    name: "a key file that cannot sign",
    error: () =>
      new BrowserSshSignInKeyUnusableError({
        cause: new Error("no signature"),
        credential: "key-file",
      }),
  },
  {
    name: "a sign-in that ended",
    error: () => new BrowserSshSignInUnfinishedError("ana", "password"),
  },
  {
    name: "a fingerprint that was not trusted",
    error: () => new BrowserHostKeyFirstUseRefusedError(),
  },
  ...[
    { thisSideOn: false },
    { thisSideOn: true, separateFolders: true as const },
  ].map((folders) => ({
    name: `a partner that may use ${folders.thisSideOn ? "one folder" : "two folders"}`,
    error: () =>
      new BrowserSftpFileHandlingMismatchError({
        kind: "file-handling-mismatch",
        setting: "retain-files",
        channel: "sftp",
        ...folders,
      }),
  })),
  {
    name: "a server that created no lock file",
    error: () => caused({ kind: "sftp-lock-file-not-created" }),
  },
  {
    name: "a partner that never arrived",
    error: () => caused(noShow),
    stepElsewhere: "it asks the partner to use the invitation's folders",
  },
  {
    name: "a relay lost during a run",
    error: () =>
      new Error("The server could not be reached.", {
        cause: new BrowserSshRelayClosedError(1006, "", true),
      }),
    stepElsewhere: "the relay had worked, and Try again connects to it again",
  },
];

/** A failed run's section on `seat`, with the sign-in its page holds. */
function FailedRun({
  seat,
  failure,
}: {
  seat: ExchangeSeat;
  failure: RunFailure;
}) {
  const [value, onChange] = useState(emptySftpSignIn("password"));
  const [username, setUsername] = useState("ana");
  const shared = {
    run: initialRun(seat),
    outputs: undefined,
    failure,
    runRecord: undefined,
    runSecret: {
      kind: "sftp-sign-in",
      value,
      onChange,
      username: { value: username, onChange: setUsername },
    },
    onTryAgain: () => undefined,
    onAbandon: () => undefined,
  } as const;
  const endpoint = { channel: "sftp", host: SERVER.host } as const;
  return seat === "inviter"
    ? createElement(WebInviterExchangeSection, {
        ...shared,
        invitation: {
          encoded: "TOKEN",
          deepLink: "https://psi.alcoveproject.org/accept#TOKEN",
          expires: EXPIRES,
        } as GeneratedInvitation,
        inviterName: "County Health Department",
        warnings: [],
        partnerAcceptsByCli: false,
        onStartOver: () => undefined,
      })
    : createElement(WebAcceptorExchangeSection, {
        ...shared,
        invitation: {
          source: "reviewed",
          terms: { expires: EXPIRES, connectionEndpoint: endpoint },
          endpoint,
          invitationReference: "00000000-0000-4000-8000-000000000001",
        } as unknown as AcceptableInvitation,
        runWarnings: [],
        onTryAgainWithDefaultRelay: () => undefined,
        onFixColumns: () => undefined,
        onChangeConnectionSettings: () => undefined,
      });
}

/** The way back to where each side's SFTP connection is set. */
const CONNECTION_CONTROLS = {
  inviter: ["Change SFTP connection"],
  acceptor: ["Change SFTP connection", "Back to your columns"],
} as const;

async function show(seat: ExchangeSeat, error: unknown) {
  const failure = failureFor("exchange", error, { seat, channel: "sftp" });
  app.render(
    createElement(AppPage, null, createElement(FailedRun, { seat, failure })),
  );
  const area = await failureArea();
  const buttons = failureControlNames();
  return {
    text: `${failure.title} ${failure.message} ${failure.reportedCause ?? ""}`,
    buttons,
    changesConnection: CONNECTION_CONTROLS[seat].some((name) =>
      buttons.includes(name),
    ),
    takesUsername:
      area.getByRole("textbox", { name: "Username" }).query() !== null,
  };
}

describe.each(SEATS)("on the %s's side", (seat) => {
  test.each(
    FAILURES.filter(({ stepElsewhere }) => stepElsewhere === undefined),
  )("$name comes with a control for what its text names", async ({ error }) => {
    const { text, buttons, changesConnection, takesUsername } = await show(
      seat,
      await error(),
    );
    expect(buttons, text).toContain("Try again");
    if (/\brelay\b/i.test(text)) expect(changesConnection, text).toBe(true);
    if (/\busername\b|\buser ana\b/i.test(text))
      expect(takesUsername, text).toBe(true);
    if (/\b(folders?|directory)\b/i.test(text)) {
      if (seat === "inviter") expect(changesConnection, text).toBe(true);
      else expect(text).toMatch(/\bask (your partner|them)\b/i);
    }
  });

  test.each(
    FAILURES.filter(({ stepElsewhere }) => stepElsewhere !== undefined),
  )(
    "$name names what no control here would fix: $stepElsewhere",
    async ({ error }) => {
      const { text, changesConnection, takesUsername } = await show(
        seat,
        await error(),
      );
      expect(text).toMatch(/\b(relay|folders?)\b/i);
      expect({ changesConnection, takesUsername }).toEqual({
        changesConnection: false,
        takesUsername: false,
      });
    },
  );
});
