import { describe, expect, test } from "vitest";

import { JobApiRequestError } from "@psi/jobClient/serverJobExchangeDriver";
import { failureFor } from "@exchange/runFailure";

import type { ExchangeSeat } from "@exchange/exchangeRun";
import type { JobCreateRefusalReason } from "@alcove/console-job-api/jobCreateRefusal";
import type { JobInputSource } from "@psi/jobClient/serverJobExchangeDriver";
import type { Transport } from "@psi/transportChooser";

const WORK_FILE: JobInputSource = { kind: "workFile", name: "clients.csv" };

// The category each token's alert takes today, by seat where it differs.
const TOKEN_CATEGORIES: Record<
  JobCreateRefusalReason,
  Record<ExchangeSeat, "config" | "exchange">
> = {
  "signing-identity-in-rendezvous": { inviter: "config", acceptor: "config" },
  "sftp-url-directory": { inviter: "config", acceptor: "config" },
  "mounted-key-file-absent": { inviter: "config", acceptor: "config" },
  "mounted-key-file-invalid": { inviter: "config", acceptor: "config" },
  "mounted-key-file-newer": { inviter: "config", acceptor: "config" },
  "mounted-signing-identity-mismatch": {
    inviter: "config",
    acceptor: "config",
  },
  "opened-configuration-not-runnable": {
    inviter: "config",
    acceptor: "config",
  },
  "sftp-credential-console-file": { inviter: "config", acceptor: "config" },
  "working-folder-configuration-present": {
    inviter: "config",
    acceptor: "config",
  },
  "working-folder-console-exchange": { inviter: "config", acceptor: "config" },
  "working-folder-unwritable": { inviter: "exchange", acceptor: "exchange" },
  "coordination-server-changed": { inviter: "config", acceptor: "exchange" },
  "working-folder-invitation-absent": { inviter: "config", acceptor: "config" },
  "rendezvous-retain-required": { inviter: "config", acceptor: "config" },
  "invitation-not-held": { inviter: "config", acceptor: "config" },
  "sftp-server-changed": { inviter: "config", acceptor: "config" },
};

// The titles of the branches below the token copy that a token must not reach:
// the mounted-file 400, which blames the input file, and the generic copy.
const FALLTHROUGH_TITLES = [
  "The console could not start this exchange",
  "Could not prepare the exchange",
  "Exchange failed",
];

const SEATS: ReadonlyArray<ExchangeSeat> = ["inviter", "acceptor"];
const CHANNELS: ReadonlyArray<Transport> = ["filedrop", "sftp", "webrtc"];

describe("the job-create refusal copy", () => {
  test.each(Object.keys(TOKEN_CATEGORIES) as Array<JobCreateRefusalReason>)(
    "%s has its own copy, never the input file's",
    (reason) => {
      for (const seat of SEATS)
        for (const channel of CHANNELS)
          for (const status of [400, 500])
            for (const category of ["config", "exchange"] as const) {
              const failure = failureFor(
                category,
                new JobApiRequestError(status, "refused", undefined, reason),
                { inputSource: WORK_FILE, channel, seat },
              );
              expect(FALLTHROUGH_TITLES).not.toContain(failure.title);
              expect(failure.category).toBe(TOKEN_CATEGORIES[reason][seat]);
              expect(failure.retry).toBe(
                failure.category === "exchange" ? "offered" : "withheld",
              );
            }
    },
  );

  test("the signing-identity copy names the picked location only when one was picked", () => {
    const refusal = new JobApiRequestError(
      400,
      "refused",
      undefined,
      "signing-identity-in-rendezvous",
    );
    const picked = failureFor("config", refusal, {
      inputSource: WORK_FILE,
      channel: "filedrop",
      seat: "inviter",
      identityLocationPicked: true,
    });
    const unpicked = failureFor("config", refusal, {
      inputSource: WORK_FILE,
      channel: "filedrop",
      seat: "inviter",
      identityLocationPicked: false,
    });
    expect(picked.title).toBe(unpicked.title);
    expect(picked.message).toContain("the location you picked");
    expect(unpicked.message).not.toContain("the location you picked");
  });

  test("the signing-identity copy names both files a console with the key outside the working folder refuses over", () => {
    const copy = (identityLocationPicked: boolean, outside: boolean) =>
      failureFor(
        "config",
        new JobApiRequestError(
          400,
          "refused",
          undefined,
          "signing-identity-in-rendezvous",
        ),
        {
          inputSource: WORK_FILE,
          channel: "filedrop",
          identityLocationPicked,
          ...(outside && {
            accountSigningIdentity: {
              folder: "C:\\Users\\dana\\AppData\\Local\\alcove",
              fileName: "alcove-signing-identity.json",
              inSharedFolder: false,
              inSharedFolderUncertain: false,
              alsoInWorkingFolder: false,
            },
          }),
        },
      ).message;
    const files =
      "alcove-signing-identity.json in C:\\Users\\dana\\AppData\\Local\\alcove, " +
      "a file it links to, or .alcove-signing-identity.json in your working folder, is in a folder " +
      "the exchange shares with your partner,";
    expect(copy(false, true)).toContain(
      `The console did not start this exchange: ${files}`,
    );
    expect(copy(true, true)).toContain(
      "The console did not start this exchange: a file at the location you " +
        `picked for your signing key, or ${files}`,
    );
    expect(copy(false, false)).toContain(
      "The console did not start this exchange: a file at your signing key's " +
        "path is in a folder the exchange shares with your partner,",
    );
    expect(copy(true, false)).toContain(
      "a file at the location you picked for your signing key, or at its " +
        "default path in your working folder, is in a folder the exchange " +
        "shares with your partner,",
    );
  });

  test("a WebRTC inviter's working-folder refusals say what to move before trying again", () => {
    const copy = (reason: JobCreateRefusalReason) =>
      failureFor(
        "config",
        new JobApiRequestError(400, "refused", undefined, reason),
        { inputSource: WORK_FILE, channel: "webrtc", seat: "inviter" },
      ).message;
    for (const reason of [
      "working-folder-configuration-present",
      "working-folder-console-exchange",
    ] as const)
      expect(copy(reason)).toMatch(
        /move alcove\.yaml and \.alcove\.key out of your working folder, then try again\. Keep the \.alcove\.key you move: the exchange it belongs to cannot run without it\.$/,
      );
    expect(copy("working-folder-invitation-absent")).toBe(
      "The console did not start this exchange. The alcove.yaml and " +
        ".alcove.key created with this invitation are no longer in your " +
        "working folder. Start over, create a fresh invitation, and send " +
        "your partner the new one.",
    );
  });

  test("an invitation no longer held points to the configuration its first acceptance left, or to opening it again", () => {
    expect(
      failureFor(
        "config",
        new JobApiRequestError(
          400,
          "refused",
          undefined,
          "invitation-not-held",
        ),
        { inputSource: WORK_FILE, channel: "webrtc", seat: "acceptor" },
      ).message,
    ).toBe(
      "The console did not start this exchange. It no longer has the " +
        "invitation you opened. It lets go of one when its exchange starts " +
        "or the console restarts. Go back to the start page. If this " +
        "invitation's alcove.yaml is in your working folder, choose Open " +
        "configuration in my folder on the first step of a new " +
        "exchange. Otherwise, open the invitation again.",
    );
  });

  test("a busy create keeps its own copy whatever token it states", () => {
    const failure = failureFor(
      "exchange",
      new JobApiRequestError(
        409,
        "busy",
        "job-1",
        "coordination-server-changed",
      ),
    );
    expect(failure.title).toBe("This console is already running an exchange");
  });
});
