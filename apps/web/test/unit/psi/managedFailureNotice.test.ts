import { describe, expect, test } from "vitest";

import { betweenVisitNotice } from "@psi/managed/betweenVisitNotice";
import { dateTimeLabel } from "@psi/formatting";
import { managedRunTierFailure } from "@recurring/managedRunLaunchModel";
import { savedExchangeRow } from "@recurring/savedExchangesModel";

import {
  MANAGED_FAILURE_TIER_EVIDENCE,
  TIER_EVIDENCE_NOW as NOW,
  PRESENTED_FINGERPRINT,
} from "../../utils/managedFailureTierEvidence";
import { SFTP_RECORD_FINGERPRINT } from "../../utils/sftpNoShow";

import type { ManagedFailedTier } from "@psi/managed/managedFailureNotice";

// Which group's notice each failure tier shows, which scheduled window's end
// notifies of it, and the notification's text.

const FIX_HERE = ["You need to do something before the next run", "none"];
const ASK_PARTNER = ["You need to settle something with your partner", "none"];
const RUN_AGAIN = ["The run could not be completed", "retry"];
const NEW_INVITATION = [
  "This exchange may need a fresh invitation",
  "reinvite",
];
const NEEDS_INVITATION = ["This exchange needs a fresh invitation", "reinvite"];
const CONFIRM = [
  "This run failed and needs you to check with your partner",
  "confirm",
];

const TIERS: Record<
  ManagedFailedTier,
  [
    group: Array<string>,
    notified: Array<"failed" | "missed">,
    notification?: string,
  ]
> = {
  input: [
    FIX_HERE,
    ["failed", "missed"],
    "The input file could not be read. Check that a CSV file, not a " +
      "spreadsheet, is in place " +
      "(input.csv in this exchange's folder, where it has one) and that " +
      "this app can still open the folder. " +
      "Later runs stop the same way until this is fixed.",
  ],
  "terms-shortfall": [
    FIX_HERE,
    ["failed", "missed"],
    "Your input file lacks columns this exchange needs. Use a file that " +
      "has them, or open this app and set the exchange up again. " +
      "Later runs stop the same way until this is fixed.",
  ],
  // The evidence names no column; one that does: the test below.
  "matching-column-blank": [
    FIX_HERE,
    ["failed", "missed"],
    "A column used for matching has no usable value in any row. Correct the " +
      "input file. Later runs stop the same way until this is fixed.",
  ],
  "too-large": [
    FIX_HERE,
    ["failed", "missed"],
    "The set of values built from your input file for a linkage key was " +
      "too large, so that set was not sent. Split your input into smaller " +
      "files, then open this app and set up one exchange for each. " +
      "Later runs stop the same way until this is fixed.",
  ],
  // The evidence stores no change to review, so running again is the step.
  "terms-change": [
    RUN_AGAIN,
    ["failed", "missed"],
    "Your partner's linkage terms and yours differ, and this run " +
      "did not take theirs on. Open this app and run it again to accept " +
      "their terms, or send them a terms update with yours. Runs stop until one of you accepts the other's.",
  ],
  "turn-provider-credential": [
    FIX_HERE,
    ["failed", "missed"],
    "This browser had no API token saved for this exchange's TURN key, " +
      "or the relay provider refused the key id or API token. Open this " +
      "app and check both under Connection settings on this exchange's " +
      "page. " +
      "Later runs stop the same way until this is fixed.",
  ],
  "custody-unreadable": [FIX_HERE, []],
  "partner-set-too-large": [
    ASK_PARTNER,
    ["failed", "missed"],
    "Your partner's set of values for a linkage key is larger than this " +
      "browser can match. Ask your partner to split their input into " +
      "smaller files and set up one exchange for each. Or run your side " +
      "with the command-line application. " +
      "Later runs stop the same way until this is settled.",
  ],
  "partner-refused-set": [
    ASK_PARTNER,
    ["failed", "missed"],
    "Your partner's run refused to send its set of values. Their run " +
      "reported why it refused; ask your partner to fix the cause on " +
      "their side. " +
      "Later runs stop the same way until this is settled.",
  ],
  "partner-refused-terms": [
    ASK_PARTNER,
    ["failed", "missed"],
    "Your partner's linkage terms and yours differ, so your partner's " +
      "run stopped. Agree on the terms with your partner, then open this app " +
      "to send yours or apply theirs. " +
      "Later runs stop the same way until this is settled.",
  ],
  "partner-refused-certificate": [
    ASK_PARTNER,
    ["failed", "missed"],
    "Your partner stopped the exchange because they sign receipts and " +
      "this exchange does not. Ask your partner to stop signing receipts " +
      "for this exchange, or open this app and turn on 'Sign a receipt' " +
      "for it. " +
      "Later runs stop the same way until this is settled.",
  ],
  "partner-channel-not-reliable": [
    ASK_PARTNER,
    ["failed", "missed"],
    "Your partner opened a data channel that can lose or reorder " +
      "messages, so this run refused it. Ask your partner to connect with " +
      "the Alcove web app or command-line application. " +
      "Later runs stop the same way until this is settled.",
  ],
  "refused-partner-certificate": [
    ASK_PARTNER,
    ["failed", "missed"],
    "The signing certificate your partner presented is damaged, for " +
      "another name, or not the one this exchange holds for them. Ask " +
      "your partner to check how they sign. " +
      "Later runs stop the same way until this is settled.",
  ],
  "partner-stopped-signing": [
    ASK_PARTNER,
    ["failed", "missed"],
    "Your partner's run did not sign, and this exchange signs receipts. " +
      "Ask your partner to sign receipts for this exchange again, or open " +
      "this app and turn off 'Sign a receipt' for it. " +
      "Later runs stop the same way until this is settled.",
  ],
  "partner-protocol-refusal": [
    ASK_PARTNER,
    ["failed", "missed"],
    "Your partner's data did not follow the exchange protocol. Check " +
      "with your partner which version of Alcove each of you runs: " +
      "whoever runs the older one updates it. " +
      "Later runs stop the same way until this is settled.",
  ],
  "partner-data-unusable": [
    ["Your partner's data could not be used", "none"],
    ["failed", "missed"],
    `Your records were sent on ${dateTimeLabel(new Date("2026-07-14T09:00:00.000Z"))}, but ` +
      "there is no result. Contact your partner: the usual cause is their " +
      "software or settings. The next run sends your records again.",
  ],
  "partner-stop-at-matching-start": [
    ASK_PARTNER,
    ["failed", "missed"],
    "Your partner's run stopped as matching started. Make sure you both " +
      "run the current version of Alcove, then open this app and run the " +
      "exchange again.",
  ],
  // The evidence's exchange signs nothing, so running again is the step.
  "signing-identity-missing": [
    RUN_AGAIN,
    ["failed", "missed"],
    "This browser did not hold the signing key this exchange used " +
      "for that run. This exchange signs nothing now, so open this app " +
      "and run it again.",
  ],
  "shared-name": [
    RUN_AGAIN,
    ["failed", "missed"],
    "The exchange folder holds a file with this side's name, so the run " +
      "stopped without meeting your partner. Open this app and run the " +
      "exchange from its page: if the file is still there, the run names it " +
      "and says what to do.",
  ],
  "message-write-unconfirmed": [
    FIX_HERE,
    ["failed", "missed"],
    "A message may or may not have reached your partner. Remove this " +
      "exchange's files from the exchange folder on the server. Then you and " +
      "your partner both start the exchange again.",
  ],
  "partner-stopped-responding": [RUN_AGAIN, []],
  "shard-stalled": [RUN_AGAIN, []],
  "sftp-connections-refused": [
    RUN_AGAIN,
    ["failed", "missed"],
    "The SFTP server was refusing connections from the SFTP relay's address for a short " +
      "time, usually after failed sign-ins: it answered " +
      '"Not allowed at this time" where it should have identified itself. ' +
      "Wait a few minutes, then try again.",
  ],
  "sftp-sessions-cut-off": [
    RUN_AGAIN,
    ["failed", "missed"],
    "The SFTP server keeps ending the connection: it did so twice in a row at " +
      "one step of this run, such as sending a large file, so the run could " +
      "not finish. Ask whoever runs the server whether it limits how long one " +
      "connection may last, and whether that limit can be raised. Then run the " +
      "exchange again.",
  ],
  "sftp-server-sent-too-much": [
    RUN_AGAIN,
    ["failed", "missed"],
    "The SFTP server made this browser hold more data at once than the " +
      "browser allows, so the run was stopped. Run the exchange again. If " +
      "this keeps happening, tell the SFTP server's administrator.",
  ],
  "sftp-sign-in": [
    ["Could not sign in to the SFTP server", "none"],
    ["failed", "missed"],
    "The SFTP server refused the sign-in, or the connection ended before the " +
      "sign-in finished. Check the key or password. If it is wrong or this " +
      "keeps happening, open this app and replace it under SFTP sign-in on " +
      "the exchange's page, or ask the SFTP server's administrator.",
  ],
  "sftp-sign-in-key-unusable": [
    FIX_HERE,
    ["failed", "missed"],
    "This browser could not sign with this exchange's SFTP sign-in key, so " +
      "it did not try to sign in to the server. Open this app and, under " +
      "SFTP sign-in on the exchange's page, choose Replace and give your " +
      "private key file or password. Later runs stop the same way until this " +
      "is fixed.",
  ],
  "sftp-sign-in-missing": [
    ["Could not sign in to the SFTP server", "none"],
    ["failed", "missed"],
    "The run had no private key or password it could use for the exchange's " +
      "SFTP server, so it did not connect. Open this app and save your " +
      "private key or password under SFTP sign-in on the exchange's page.",
  ],
  "sftp-server-key-changed": [
    ["The SFTP server's fingerprint has changed", "none"],
    ["failed", "missed"],
    "The SFTP server's fingerprint is not the saved one. Ask its " +
      "administrator for the current one, then open this exchange's page in " +
      "this app.",
  ],
  // The evidence stores no setting; entries that do: the test below.
  "file-handling-mismatch": [
    ["Your partner handles the exchange files differently", "none"],
    ["failed", "missed"],
    "Your partner's run does not handle the exchange files the way this side " +
      "does, so the exchange stopped before any of your data was sent. Check " +
      "with your partner: only one of you may be keeping the files, or you " +
      "may use one folder while your partner uses two, or the reverse. Then " +
      "run the exchange again.",
  ],
  "other-run-files": [
    RUN_AGAIN,
    ["failed", "missed"],
    "Files from another run were in the exchange folder on the server, so " +
      "this run stopped. Open this app and run the exchange from its page: " +
      "if the files are still there, the run stops again, names them, and " +
      "says what to do.",
  ],
  "no-direct-connection": [
    ["Your networks did not allow a direct connection", "retry"],
    ["failed", "missed"],
    "You and your partner were both online, but your networks blocked a " +
      "direct connection. Open this app and, on the exchange's page, choose " +
      '"Set a relay" under Connection settings, then choose Save connection ' +
      "settings. Later scheduled runs use it. If they do not connect either, " +
      "ask your partner to turn on a relay too.",
  ],
  transport: [RUN_AGAIN, []],
  missed: [RUN_AGAIN, []],
  expired: [NEEDS_INVITATION, []],
  storage: [NEW_INVITATION, []],
  "partner-storage": [
    NEEDS_INVITATION,
    ["failed", "missed"],
    "Your partner could not save this exchange's new secret. Open this " +
      "app and re-invite your partner. No run can reach them until then.",
  ],
  "partial-rotation": [
    NEW_INVITATION,
    ["missed"],
    "A run did not save its new secret on this device, and a later run " +
      "did not reach your partner. Open this app and re-invite your " +
      "partner.",
  ],
  imported: [
    NEW_INVITATION,
    ["missed"],
    "No run has succeeded since this exchange was restored from a backup " +
      "or key file, so it may be out of date. If you have a newer backup " +
      "or key file of this exchange, open this app and import it. " +
      "Otherwise re-invite your partner.",
  ],
  unexplained: [
    CONFIRM,
    ["failed", "missed"],
    "This run could not verify your partner. Open this app and send your " +
      "partner the message on this exchange's page over your usual trusted " +
      "channel. Confirm with them before you re-invite.",
  ],
};

describe("a failure's notice", () => {
  test.each(Object.entries(TIERS))(
    "%s shows its group's title and controls, and its notification the title and the step before what later runs do",
    (name, [[title, recovery], notified, notification]) => {
      const tier = name as ManagedFailedTier;
      const [record, local] = MANAGED_FAILURE_TIER_EVIDENCE[tier];
      const alert = managedRunTierFailure(tier, record, local, NOW);
      expect([alert.title, alert.recovery]).toEqual([title, recovery]);
      for (const disposition of ["failed", "missed"] as const) {
        const notice = betweenVisitNotice({
          record,
          local,
          caughtUpMisses: 0,
          disposition,
          now: NOW,
        });
        expect(notice?.kind === tier, disposition).toBe(
          notified.includes(disposition),
        );
        if (notice?.kind !== tier) continue;
        expect(notice.title).toBe(title);
        expect(notice.tag).toBe(
          `${record.id}|${tier}` +
            (tier === "partner-data-unusable"
              ? `:${record.lastRun?.at}`
              : tier === "sftp-server-key-changed"
                ? `:${PRESENTED_FINGERPRINT}`
                : ""),
        );
        expect(notice.body).toBe(`${record.label}: ${notification}`);
      }
    },
  );

  test.each([
    [
      "this side uses one folder",
      false,
      "Your partner may use two folders while you use one. Ask them, and open " +
        "this exchange's page in this app for what to change.",
    ],
    [
      "this side's folders have changed since",
      true,
      "You have since changed this exchange's folders, so open this app and " +
        "run it again.",
    ],
  ])(
    "of a partner that handles the files differently names no folder on a screen that may be locked, where %s",
    (_name, thisSideOn, step) => {
      const record = {
        ...MANAGED_FAILURE_TIER_EVIDENCE["sftp-server-key-changed"][0],
        lastRun: {
          at: "2026-07-14T09:00:00.000Z",
          outcome: "failed" as const,
          failureKind: "file-handling-mismatch" as const,
          fileHandling: { setting: "retain-files" as const, thisSideOn },
        },
      };
      const notice = betweenVisitNotice({
        record,
        local: undefined,
        caughtUpMisses: 0,
        disposition: "failed",
        now: NOW,
      });
      expect(notice?.body).toContain(step);
      expect(notice?.body).toContain("before any of your data was sent");
      expect(notice?.body).not.toContain("/exchange");
    },
  );

  test.each([
    [
      "the saved fingerprint is the one refused",
      { saved: [SFTP_RECORD_FINGERPRINT], presented: PRESENTED_FINGERPRINT },
      "The SFTP server's fingerprint is not the saved one. Ask its " +
        "administrator for the current one, then open this exchange's page in " +
        "this app.",
    ],
    [
      "the saved fingerprint has since changed",
      { saved: [PRESENTED_FINGERPRINT], presented: SFTP_RECORD_FINGERPRINT },
      "The SFTP server presented a fingerprint other than the one saved with " +
        "this exchange. You have since changed this exchange's saved server " +
        "or fingerprint, so open this app and run this exchange again.",
    ],
    [
      "the entry holds no fingerprints",
      undefined,
      "The SFTP server presented a fingerprint other than the one saved with " +
        "this exchange. Open this app and run this exchange again.",
    ],
  ])(
    "of a changed SFTP server key says nothing of what was sent outside the page, where %s",
    (_name, changedServerKey, body) => {
      const [evidence] =
        MANAGED_FAILURE_TIER_EVIDENCE["sftp-server-key-changed"];
      for (const acceptedBefore of [undefined, true as const]) {
        const record = {
          ...evidence,
          lastRun: {
            at: evidence.lastRun?.at ?? "",
            outcome: "failed" as const,
            failureKind: "sftp-server-key-changed" as const,
            ...(changedServerKey !== undefined && {
              changedServerKey: {
                ...changedServerKey,
                ...(acceptedBefore && { acceptedBefore }),
              },
            }),
          },
        };
        const notice = betweenVisitNotice({
          record,
          local: undefined,
          caughtUpMisses: 0,
          disposition: "failed",
          now: NOW,
        });
        expect(notice?.body).toBe(`${record.label}: ${body}`);
        expect(savedExchangeRow(record, undefined, NOW).status).not.toMatch(
          /\bsent\b/,
        );
      }
    },
  );
});
