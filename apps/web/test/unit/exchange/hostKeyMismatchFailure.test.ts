import { describe, expect, test } from "vitest";

import {
  AuthenticationError,
  ConnectionError,
  HostKeyRefusedError,
  asConnectionError,
  markStatesItsOwnNextStep,
} from "@alcove/errors/errors";
import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  BrowserSftpFileHandlingMismatchError,
  SFTP_FILE_HANDLING_MISMATCH_TITLE,
} from "@psi/transport/browserSftpFileHandlingMismatch";
import {
  BrowserSftpFolderError,
  SFTP_FOLDER_UNUSABLE_TITLE,
} from "@psi/transport/browserSftpFolderError";
import {
  BrowserSftpKeyFileMissingError,
  BrowserSftpPasswordMissingError,
} from "@psi/transport/browserSsh/browserSftpSignInRefusal";
import {
  BrowserSshAuthenticationRefusedError,
  BrowserSshPasswordNotOfferedError,
  BrowserSshPasswordRefusedError,
  BrowserSshSignInKeyUnusableError,
  BrowserSshSignInUnfinishedError,
  BrowserSshUnreadLimitError,
} from "@psi/transport/browserSsh/browserSshErrors";
import {
  HOST_KEY_MISMATCH_TITLE,
  SFTP_KEY_NOT_TRUSTED_TITLE,
  SFTP_SIGN_IN_REFUSED_TITLE,
  failureFor,
} from "@exchange/runFailure";
import { BROWSER_HOST_KEY_MISMATCH_GUIDANCE } from "@psi/transport/browserSsh/browserHostKeyMismatch";
import { BrowserHostKeyFirstUseRefusedError } from "@psi/transport/browserSsh/browserHostKeyTrust";
import { TEMPORARY_CONNECTION_PROBLEM } from "@console/consoleFailureCause";

// A browser SFTP run whose server key matched no pin, or that stopped before
// signing in: the alert names the refusal, not a dead invitation or a
// temporary connection problem, and states the browser's own step.

const SEATS = ["inviter", "acceptor"] as const;

function mismatch(): AuthenticationError {
  return markStatesItsOwnNextStep(
    markFailureCause(
      new AuthenticationError(
        "The SFTP server's host key matches no pinned key.",
      ),
      { kind: "sftp-host-key-changed", presented: `SHA256:${"A".repeat(43)}` },
    ),
  );
}

describe("a browser SFTP host-key mismatch", () => {
  test.each(SEATS)(
    "takes its own title and recovery step in the %s's alert, with no retry",
    (seat) => {
      const failure = failureFor("security", mismatch(), { seat });
      expect(failure.title).toBe(HOST_KEY_MISMATCH_TITLE);
      expect(failure.message).toContain(BROWSER_HOST_KEY_MISMATCH_GUIDANCE);
      expect(failure.changeSftpConnection).toBe(true);
      expect(failure.retry).toBe("withheld");
    },
  );

  test("shows the presented fingerprint and those the exchange expects", () => {
    const presented = `SHA256:${"A".repeat(43)}`;
    const pinned = ["B", "C"].map((letter) => `SHA256:${letter.repeat(43)}`);
    const refusal = markStatesItsOwnNextStep(
      markFailureCause(
        new HostKeyRefusedError("SFTP host-key verification failed", {
          changedKey: { pinned, presented, acceptedBefore: false },
        }),
        { kind: "sftp-host-key-changed", presented },
      ),
    );
    expect(failureFor("security", refusal, { seat: "inviter" }).message).toBe(
      `The SFTP server presented the fingerprint ${presented}, and this exchange expects ${pinned[0]} and ${pinned[1]}. This run stopped without accepting it. The change may be a planned one or an attack, and only the server's administrator can say which. ${BROWSER_HOST_KEY_MISMATCH_GUIDANCE}`,
    );
  });

  test("asks to check the relay only where the person entered it, naming the server escaped", () => {
    const check = "You entered your own SFTP relay.";
    expect(
      failureFor("security", mismatch(), { seat: "acceptor" }).message,
    ).not.toContain(check);
    expect(
      failureFor("security", mismatch(), {
        seat: "acceptor",
        enteredRelayHost: "sftp.riverb\u0435nd.example.gov",
      }).message,
    ).toContain(
      ` ${check} Check that it leads to sftp.riverb\\u0435nd.example.gov. ` +
        BROWSER_HOST_KEY_MISMATCH_GUIDANCE,
    );
  });

  test("leaves another self-explaining security refusal its invitation title", () => {
    const refusal = markStatesItsOwnNextStep(
      new AuthenticationError(
        "This invitation has expired. Ask for a new one.",
      ),
    );
    const failure = failureFor("security", refusal, { seat: "acceptor" });
    expect(failure.title).toBe("This invitation can no longer be used");
    expect(failure.changeSftpConnection).toBeUndefined();
  });
});

describe("a browser SFTP sign-in refusal", () => {
  // The inviter's missing or refused password or key file is given again beside
  // a retry on the same invitation; the acceptor's is set on its columns step,
  // where the alert sends it.
  const signInStep = {
    inviter: {
      retry: "offered",
      changeSftpConnection: undefined,
      signInRefused: true,
    },
    acceptor: {
      retry: "withheld",
      changeSftpConnection: true,
      signInRefused: undefined,
    },
  } as const;
  const sameForBothSeats = <T>(step: T) => ({ inviter: step, acceptor: step });

  const refusals = [
    {
      name: "a refused password",
      error: () => new BrowserSshPasswordRefusedError("ana"),
      title: SFTP_SIGN_IN_REFUSED_TITLE,
      step: signInStep,
    },
    {
      name: "a password sign-in whose connection ended",
      error: () => new BrowserSshSignInUnfinishedError("ana", "password"),
      title: SFTP_SIGN_IN_REFUSED_TITLE,
      step: signInStep,
    },
    {
      name: "an empty password",
      error: () => new BrowserSftpPasswordMissingError(),
      title: SFTP_SIGN_IN_REFUSED_TITLE,
      step: signInStep,
    },
    {
      name: "a server that takes no password",
      error: () => new BrowserSshPasswordNotOfferedError("ana"),
      title: SFTP_SIGN_IN_REFUSED_TITLE,
      step: signInStep,
    },
    {
      name: "a refused key file",
      error: () => new BrowserSshAuthenticationRefusedError("ana", "key-file"),
      title: SFTP_SIGN_IN_REFUSED_TITLE,
      step: signInStep,
    },
    {
      name: "a key-file sign-in whose connection ended",
      error: () => new BrowserSshSignInUnfinishedError("ana", "key-file"),
      title: SFTP_SIGN_IN_REFUSED_TITLE,
      step: signInStep,
    },
    {
      name: "a key file this browser cannot sign with",
      error: () =>
        new BrowserSshSignInKeyUnusableError({
          cause: new Error("no signature"),
          credential: "key-file",
        }),
      message:
        "This browser could not sign with the key in your private key file, " +
        "so it did not try to sign in to the SFTP server. Choose the file of " +
        "another key, then run the exchange again.\ncaused by: no signature",
      title: SFTP_SIGN_IN_REFUSED_TITLE,
      step: signInStep,
    },
    {
      name: "a run with no key file open",
      error: () => new BrowserSftpKeyFileMissingError(),
      title: SFTP_SIGN_IN_REFUSED_TITLE,
      step: signInStep,
    },
    {
      name: "a declined first-use question",
      error: () => new BrowserHostKeyFirstUseRefusedError(),
      message:
        "The SFTP server's fingerprint was not trusted, so this run did not " +
        "sign in, and saved no fingerprint. Ask the server's administrator " +
        "for its fingerprint, then run again, and trust the one shown only " +
        "if it is the same.",
      title: SFTP_KEY_NOT_TRUSTED_TITLE,
      step: sameForBothSeats({
        retry: "offered",
        changeSftpConnection: undefined,
        signInRefused: undefined,
      }),
    },
  ] as const;

  for (const refusal of refusals)
    test.each(SEATS)(
      `${refusal.name} leads the %s's alert with its own message and step`,
      (seat) => {
        const error = refusal.error();
        const failure = failureFor("exchange", error, { seat });
        const step = refusal.step[seat];
        expect(failure.title).toBe(refusal.title);
        expect(failure.message).toBe(
          "message" in refusal ? refusal.message : error.message,
        );
        expect(failure.message).not.toContain(TEMPORARY_CONNECTION_PROBLEM);
        expect(failure.reportedCause).toBeUndefined();
        expect(failure.retry).toBe(step.retry);
        expect(failure.changeSftpConnection).toBe(step.changeSftpConnection);
        expect(failure.signInRefused).toBe(step.signInRefused);
        expect(failure.stepOutsideApp).toBeUndefined();
      },
    );
});

describe("a sign-in refused as the run connects again", () => {
  test.each(SEATS)(
    "leads the %s's alert as one refused at the start does",
    (seat) => {
      const refusal = new BrowserSshPasswordRefusedError("ana");
      expect(
        failureFor("exchange", asConnectionError(refusal, "transport"), {
          seat,
        }),
      ).toEqual(failureFor("exchange", refusal, { seat }));
    },
  );
});

describe("a browser SFTP partner that handles the files differently", () => {
  test.each(SEATS)(
    "takes its own title and copy in the %s's alert, naming no configuration key, with a retry",
    (seat) => {
      const cause = {
        kind: "file-handling-mismatch",
        setting: "retain-files",
        thisSideOn: false,
      } as const;
      const failure = failureFor(
        "exchange",
        new BrowserSftpFileHandlingMismatchError(cause),
        { seat },
      );
      expect(failure.title).toBe(SFTP_FILE_HANDLING_MISMATCH_TITLE);
      expect(failure.message).toBe(
        `${failureCauseSentence(cause)} Your partner may use two folders ` +
          "while you use one. Ask them to use the one folder the invitation " +
          "names and not keep the files, then try again. If you made the " +
          "invitation, you can instead make a new one with Use separate " +
          'folders, or with "Keep every exchange file" on.',
      );
      expect(failure.message).not.toMatch(/retain_files|lockless_rendezvous/);
      expect(failure.message).not.toContain(TEMPORARY_CONNECTION_PROBLEM);
      expect(failure.reportedCause).toBeUndefined();
      expect(failure.retry).toBe("offered");
    },
  );

  test.each([
    [
      "two folders",
      { separateFolders: true },
      "Your partner may use one folder while you use two. Ask them to use " +
        "the two folders the invitation names and keep the files, then try " +
        "again.",
    ],
    [
      "one folder",
      {},
      "Ask your partner to keep the exchange files too, then try again. If " +
        "you made the invitation, you can instead make a new one with " +
        '"Keep every exchange file" off.',
    ],
  ] as const)(
    "asks the partner to keep the files where this side keeps them in %s",
    (_, folders, step) => {
      const cause = {
        kind: "file-handling-mismatch",
        setting: "retain-files",
        thisSideOn: true,
        channel: "sftp",
        ...folders,
      } as const;
      expect(
        failureFor(
          "exchange",
          new BrowserSftpFileHandlingMismatchError(cause),
          { seat: "acceptor" },
        ).message,
      ).toBe(`${failureCauseSentence(cause)} ${step}`);
    },
  );
});

test("a server that sent too much is named, with the step and a retry", () => {
  const failure = failureFor(
    "exchange",
    new ConnectionError("the send failed", "transport", {
      cause: new BrowserSshUnreadLimitError(1),
    }),
    { seat: "inviter" },
  );
  expect(failure).toEqual({
    category: "exchange",
    title: "The SFTP server made this browser hold too much data",
    message:
      "The SFTP server made this browser hold more data at once than the " +
      "browser allows, so the run was stopped. Run the exchange again. If " +
      "this keeps happening, tell the SFTP server's administrator.",
    retry: "offered",
  });
});

describe("a browser SFTP run stopped at an exchange folder", () => {
  const FOLDER = "/exchanges/\u202Ealcove";
  const SHOWN = sanitizeForDisplay(FOLDER);

  test.each([
    [
      "missing",
      `The folder ${SHOWN} does not exist on the SFTP server. Ask your partner or the ` +
        "server's administrator which folder to use, then try again.",
    ],
    [
      "not-readable",
      `The SFTP account is not allowed to read the folder ${SHOWN}. Ask the ` +
        "server's administrator to allow it, then try again.",
    ],
    [
      "not-writable",
      `The SFTP account is not allowed to write to the folder ${SHOWN}. Ask ` +
        "the server's administrator to allow it, then try again.",
    ],
  ] as const)(
    "names the %s folder, escaped, with a retry",
    (problem, message) => {
      const failure = failureFor(
        "exchange",
        new BrowserSftpFolderError(problem, FOLDER),
        { seat: "acceptor" },
      );
      expect(failure).toMatchObject({
        title: SFTP_FOLDER_UNUSABLE_TITLE,
        message,
        retry: "offered",
      });
      expect(failure.reportedCause).toBeUndefined();
    },
  );
});
