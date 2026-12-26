/**
 * The accept page's offer of signed receipts, where the invitation is from a
 * partner who signs them and this side does not yet
 * ({@link partnerSignsWhereYouDoNot}). The offer is part of the review step, so
 * a person who says no leaves the invitation unused. What it says of the key is
 * each application's own: a key in this browser, or a file the console's CLI
 * makes.
 */

import {
  PARTNER_SIGNS,
  existingSigningKeyAdvice,
  partnerSignsWhereYouDoNot,
} from "@alcove/core/consent/partnerSigns";
import {
  RECEIPTS_DEFAULT,
  WORKING_FOLDER_KEY_PLACE,
  defaultKeyFolderMayBeShared,
  receiptsAdvisories,
  sharedFolderHoldsDefaultKey,
  sharedFolderReportAwaited,
  signingFolderKeyPlace,
  signingFolderRemedy,
} from "@psi/receiptsModel";

import {
  keptConfigurationTransport,
  keptConfigurationView,
} from "./keptConfigurationSettingsModel";
import { keptConfigurationOf } from "./keptConfigurationReviewModel";

import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";
import type { ReviewedKeptConfiguration } from "@alcove/cli-contract";
import type { WorkingFolderSettingsAnswer } from "@psi/jobClient/workingFolderSettingsClient";

/** The label of the offer's yes. */
export const TURN_ON_SIGNED_RECEIPTS_LABEL = "Turn on signed receipts";

/** Beside the held Continue, while the offer is not taken. */
export const OFFER_NOT_TAKEN_TEXT =
  "To continue, turn on signed receipts above. If you do not want to sign, " +
  "stop here: this invitation is not used, so you can accept it later.";

/** Beside the held Continue, while a kept `alcove.yaml` is reviewed again. */
export const KEPT_FILE_ASKING_TEXT =
  "To continue, wait until the console has checked your alcove.yaml again.";

/** Beside the held Continue, where that review did not complete. */
export const KEPT_FILE_UNANSWERED_TEXT =
  "To continue, choose Check again above.";

/** What the offer says where this browser holds the key. */
export const BROWSER_OFFER_LINES: ReadonlyArray<string> = [
  PARTNER_SIGNS,
  "You sign with the signing key in this browser. If it has none, one is " +
    "made when you accept.",
  existingSigningKeyAdvice("tick the box below, then load it from its file"),
];

/** What the offer says for a saved exchange that takes the invitation, whose
 * key is chosen or made on the spot. */
export const SAVED_EXCHANGE_OFFER_LINES: ReadonlyArray<string> = [
  PARTNER_SIGNS,
  "This saved exchange does not sign them. It signs with the signing key in " +
    "this browser. If there is none, one is made when you tick the box below.",
  existingSigningKeyAdvice("tick the box below, then load it from its file"),
];

/** Beside the held Continue, while a saved exchange is offered for an
 * invitation whose partner signs. */
export const SAVED_EXCHANGE_CHOICE_TEXT =
  "To continue, choose above: use this invitation for the saved exchange, or " +
  "accept it as a new exchange.";

/** What the accept page says in place of the offer where this side has a
 * signing key: what it signs with, and each key to name. */
export interface HeldSigningKeyNotice {
  lines: ReadonlyArray<string>;
  keys: ReadonlyArray<NamedSigningKey>;
}

/** A signing key as the page names it. */
export interface NamedSigningKey {
  /** The name it signs as. */
  name: string;
  fingerprint: string;
}

const LAST_STEP_CHANGES_KEY =
  "You can choose another key, or load one from its file, on the last step.";

/** The notice for the signing keys in this browser. */
export function browserHeldKeyNotice(
  keys: ReadonlyArray<NamedSigningKey>,
): HeldSigningKeyNotice {
  return {
    lines: [
      PARTNER_SIGNS,
      keys.length === 1
        ? `You sign with the signing key in this browser. ${LAST_STEP_CHANGES_KEY}`
        : "This browser has more than one signing key. You choose the one " +
          "you sign with on the last step.",
    ],
    keys,
  };
}

/** Where a saved exchange's receipt setting is, seen from the page that offers
 * it an invitation: on that page, on the exchange's own page, or nowhere, as
 * on the console. */
export type ReceiptSettingPlace = "this-page" | "exchange-page" | "none";

const CHOOSE_ANOTHER_KEY_FIRST: Readonly<
  Record<ReceiptSettingPlace, ReadonlyArray<string>>
> = {
  "this-page": [
    "To sign with another key, choose it under Signed receipt on this page " +
      "and save it before you use the invitation.",
  ],
  "exchange-page": [
    "To sign with another key, choose it under Signed receipt in this " +
      "exchange's own settings first, then open the invitation again.",
  ],
  none: [],
};

/** The notice for a saved exchange that takes the invitation. */
export function savedExchangeHeldKeyNotice(
  keys: ReadonlyArray<NamedSigningKey>,
  receiptSetting: ReceiptSettingPlace,
): HeldSigningKeyNotice {
  return {
    lines: [
      PARTNER_SIGNS,
      "This saved exchange does not sign them. If you use this invitation for " +
        `it, it signs with ${keys.length === 1 ? "the signing key" : "the key you choose"} below from then on.`,
      ...(keys.length === 1 ? CHOOSE_ANOTHER_KEY_FIRST[receiptSetting] : []),
    ],
    keys,
  };
}

const CHECK_KEY_FOLDER =
  "Check first that this is not a folder you share with your partner: your " +
  "partner could read the key and sign as you.";

/** The kept file's offer over a key folder the console established is shared.
 * The console refuses to make the key there for a shared-folder exchange
 * only. */
function keptKeyFolderShared(
  rendezvous: JobRendezvousConfig | undefined,
  runSyncsSharedFolder: boolean,
): string {
  const shared =
    "The folder your signing key goes in is shared with your partner, who " +
    "could read the key and sign as you.";
  return runSyncsSharedFolder
    ? `${shared} The console makes no key there. ` +
        `${signingFolderRemedy(rendezvous?.onWindows === true)}, then open ` +
        "this invitation again."
    : shared;
}

/** Whether `invitation` is offered signed receipts: its partner signs, and
 * neither an `alcove.yaml` kept in the console's working folder nor what
 * accepting changes in it signs. */
export function offersSignedReceipts(
  invitation: AcceptableInvitation,
): boolean {
  const kept = keptConfigurationOf(invitation);
  return partnerSignsWhereYouDoNot(
    invitation.terms.inviterSigningFingerprint,
    kept?.setsCertificateSigning !== undefined
      ? "certificate"
      : kept?.signing.mode,
  );
}

/** Where the console keeps the default signing key, and whether that place may
 * be shared with the partner. */
interface ConsoleKeyPlace {
  place: string;
  /** The console established that a folder shared with the partner holds it. */
  shared: boolean;
  /** The console makes no key there by itself. */
  withheld: boolean;
  /** The console warns about the place. */
  warned: boolean;
}

function consoleKeyPlace(
  rendezvous: JobRendezvousConfig | undefined,
  runSyncsSharedFolder: boolean,
): ConsoleKeyPlace {
  const account = rendezvous?.signingFolderIdentity;
  return {
    place:
      account === undefined
        ? WORKING_FOLDER_KEY_PLACE
        : signingFolderKeyPlace(account),
    shared: sharedFolderHoldsDefaultKey(
      rendezvous,
      undefined,
      runSyncsSharedFolder,
    ),
    withheld:
      sharedFolderReportAwaited(rendezvous) ||
      defaultKeyFolderMayBeShared(rendezvous, undefined, runSyncsSharedFolder),
    warned: receiptsAdvisories(
      { ...RECEIPTS_DEFAULT, mode: "certificate" },
      rendezvous,
      undefined,
      runSyncsSharedFolder,
    ).some(({ severity }) => severity === "warning"),
  };
}

/** The notice for the signing key at the console's default place. */
export function consoleHeldKeyNotice(
  key: NamedSigningKey,
  rendezvous: JobRendezvousConfig | undefined,
  runSyncsSharedFolder: boolean,
): HeldSigningKeyNotice {
  const { place, shared, withheld, warned } = consoleKeyPlace(
    rendezvous,
    runSyncsSharedFolder,
  );
  return {
    lines: [
      PARTNER_SIGNS,
      `You sign with the signing key file ${place}.`,
      ...(shared
        ? [
            "That folder is shared with your partner, who could read the key " +
              "and sign as you. The receipts settings on the last step say " +
              "how to keep it somewhere else.",
          ]
        : withheld || warned
          ? [CHECK_KEY_FOLDER]
          : []),
    ],
    keys: [key],
  };
}

/** The notice for a key file picked in the console's receipts settings, which
 * signs in place of the default one. `fingerprint` and `name` are absent until
 * those settings read it. */
export function consolePickedKeyNotice(
  fingerprint: string | undefined,
  name: string | undefined,
): HeldSigningKeyNotice {
  return {
    lines: [
      PARTNER_SIGNS,
      "You sign with the signing key file you picked in the settings on the " +
        "last step.",
    ],
    keys:
      fingerprint === undefined || name === undefined
        ? []
        : [{ name, fingerprint }],
  };
}

/** What the offer says on the console, whose receipts settings, on the last
 * step, make the key by the rules they follow for any signed receipt. */
export function consoleOfferLines(
  rendezvous: JobRendezvousConfig | undefined,
  runSyncsSharedFolder: boolean,
): ReadonlyArray<string> {
  const { place, shared, withheld, warned } = consoleKeyPlace(
    rendezvous,
    runSyncsSharedFolder,
  );
  if (withheld)
    return [
      PARTNER_SIGNS,
      shared
        ? "The folder your signing key goes in is shared with your partner, " +
          "who could read the key and sign as you, so the console does not " +
          "make the key there by itself. The receipts settings on the last " +
          "step say how to keep it somewhere else."
        : "The console does not make your signing key by itself here, because " +
          "it cannot rule out that your partner can read the folder the key " +
          "goes in. The receipts settings on the last step say where to keep " +
          "it.",
      existingSigningKeyAdvice("pick it in those settings"),
    ];
  return [
    PARTNER_SIGNS,
    `You sign with the signing key file ${place}. If there is none, one is made ` +
      "there when you accept.",
    existingSigningKeyAdvice("copy it there before you accept"),
    ...(warned ? [CHECK_KEY_FOLDER] : []),
  ];
}

/** The offer over an `alcove.yaml` kept in the console's working folder. */
export interface KeptConfigurationOffer {
  lines: ReadonlyArray<string>;
  /** The name the page's own yes makes the key for. Absent where the page
   * leaves the step to `alcove config set`. */
  makesKeyFor?: string;
}

const KEPT_IDENTITY_KEY = "linkage_terms.identity";

function keptIdentity(
  settings: WorkingFolderSettingsAnswer | undefined,
): string | undefined {
  if (settings?.kind !== "shown") return undefined;
  const setting = settings.settings.find(
    ({ key }) => key === KEPT_IDENTITY_KEY,
  );
  return typeof setting?.value === "string" &&
    setting.value.trim() !== "" &&
    (setting.problems ?? []).length === 0
    ? setting.value
    : undefined;
}

/**
 * The offer over the kept configuration `kept`. The page makes the key only on
 * the person's yes, at the place `alcove accept` then finds it, for the name
 * the file states as `settings` lists it. Where the console established that
 * the place is shared, the offer says so. Otherwise, where it may be, the offer
 * says to check it first: the console's report may say so, and it does not
 * describe the folder a file that exchanges over a shared folder names.
 * `alcove config set` makes the key where the file names a key file or states
 * no name the page has read, and while the report that says where the key goes
 * has not arrived.
 * `keyMade` is whether a yes here already made the key. With one, or where
 * accepting signs with a key `alcove accept` found, there is nothing to offer.
 */
export function keptConfigurationOffer(
  kept: ReviewedKeptConfiguration,
  settings: WorkingFolderSettingsAnswer | undefined,
  rendezvous: JobRendezvousConfig | undefined,
  runSyncsSharedFolder: boolean,
  keyMade = false,
): KeptConfigurationOffer {
  if (keyMade || kept.setsCertificateSigning !== undefined)
    return { lines: [PARTNER_SIGNS] };
  if (kept.signing.identityFile !== undefined)
    return {
      lines: [
        PARTNER_SIGNS,
        "There is no signing key at the file your alcove.yaml names for it.",
        existingSigningKeyAdvice(
          "copy it there and open this invitation again",
        ),
      ],
    };
  const { place, shared, withheld, warned } = consoleKeyPlace(
    rendezvous,
    runSyncsSharedFolder,
  );
  const mayBeShared =
    withheld ||
    warned ||
    keptConfigurationTransport(keptConfigurationView(settings)) === "filedrop";
  const identity = keptIdentity(settings);
  return {
    lines: [
      PARTNER_SIGNS,
      `You have no signing key file ${place}.`,
      existingSigningKeyAdvice("copy it there and open this invitation again"),
      ...(shared
        ? [keptKeyFolderShared(rendezvous, runSyncsSharedFolder)]
        : mayBeShared
          ? [CHECK_KEY_FOLDER]
          : []),
    ],
    ...(identity !== undefined && !sharedFolderReportAwaited(rendezvous)
      ? { makesKeyFor: identity }
      : {}),
  };
}
