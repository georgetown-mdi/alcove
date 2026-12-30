/**
 * The platform wiring for taking a fresh invitation from the partner into an
 * acceptor-side record: it decodes the invitation, pasted or read from a
 * file on an SFTP exchange's page, or opened on the accept page, with the
 * library's decoder and, under the record's run+rotate lock, refuses a secret
 * the record already used, reads the invitation against the record
 * ({@link readPartnerReinvite}), persists the invitation's secret onto the
 * record ({@link persistManagedExchangeAcceptedReinvite}), and registers the
 * fresh secret's relay key where the record is enrolled at a registrar. It
 * also finds the saved exchanges an invitation opened on the accept page is
 * offered to ({@link savedExchangesForInvitation}). Split from the pure
 * reading so the .tsx stays thin and the reading is testable in Node.
 */

import {
  UnusableInvitationError,
  refuseUnusableInvitation,
} from "@alcove/exchange-file/unusableInvitation";
import {
  decodeInvitation,
  readInvitationText,
} from "@alcove/exchange-file/invitation";
import { deriveHistoryVerifier } from "@alcove/session/rotationHistory";
import { describeDecodeError } from "@alcove/untrusted-text/describeDecodeError";
import { getLogger } from "@alcove/untrusted-text/logger";
import { isDemoSiteLinkOrigin } from "@alcove/exchange-file/demoSiteLink";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { defaultRelayBuild } from "@utils/clientConfig";

import { IGNORED_SETTING_IN_INVITATION_REMEDY } from "../acceptInvitation";
import { INVITATION_TEXT_REFUSAL_TEXT } from "../invitationToken";

import {
  getManagedExchange,
  listReadableManagedExchanges,
  persistManagedExchangeAcceptedReinvite,
} from "./managedExchangeStore";
import {
  holdsPartnerSigningPin,
  partnerReinviteMatchesRecord,
  readPartnerReinvite,
} from "./managedReinviteAccept";
import {
  managedSigningFingerprint,
  runnableManagedExchangeOrRefuse,
} from "./managedExchangeRecord";
import { noLastRunText } from "./managedRecordLastRun";
import { registerReinvitedManagedRelayKey } from "./managedRelayRegistration";
import { takesPartnerInvitationInPlace } from "./managedRecordReinvite";
import { withManagedExchangeLock } from "./managedExchangeLock";

import type {
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "./managedExchangeRecord";
import type {
  PartnerPinOutcome,
  PartnerReinviteKeptSetting,
  PartnerReinviteNewExchangeReason,
  PartnerReinviteTakenSetting,
  PartnerSigningChange,
} from "./managedReinviteAccept";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { InvitationToken } from "@alcove/exchange-file/invitation";
import type { ManagedExchangeLockOptions } from "./managedExchangeLock";

const log = getLogger("managedReinviteAcceptDriver");

/** The dependencies the driver injects, defaulted to the real platform
 * wiring but overridable in a test. */
interface PartnerReinviteDriverDeps {
  withLock: <T>(
    id: string,
    step: () => Promise<T>,
    options: ManagedExchangeLockOptions,
  ) => Promise<T>;
  readRecord: (id: string) => Promise<ManagedExchangeRecord | undefined>;
  decode: typeof decodeInvitation;
  persist: typeof persistManagedExchangeAcceptedReinvite;
  /** Register the fresh secret's relay key at the registrar the record is
   * enrolled at, signed with the replaced secret's, returning the record as
   * stored after. */
  registerRelayKey: (
    replaced: RunnableManagedExchangeRecord,
    written: RunnableManagedExchangeRecord,
  ) => Promise<RunnableManagedExchangeRecord>;
  now: () => number;
  /** Whether this build refuses a link made on the demo site: where it
   * offers its default relay switched off, as the start page's paste box
   * decides it. */
  refuseDemoSiteLinks: () => boolean;
}

/** What the alert for a re-invite pasted as a demo-site link states, on a
 * build that refuses one. */
export const PARTNER_REINVITE_DEMO_SITE_LINK =
  "This link opens an invitation on the demo site, so this exchange did " +
  "not take it. To take it here, paste only its code, the part of the " +
  "link after #.";

const defaultDeps: PartnerReinviteDriverDeps = {
  withLock: withManagedExchangeLock,
  readRecord: getManagedExchange,
  decode: decodeInvitation,
  persist: persistManagedExchangeAcceptedReinvite,
  registerRelayKey: (replaced, written) =>
    registerReinvitedManagedRelayKey(replaced, written),
  now: () => Date.now(),
  refuseDemoSiteLinks: () => defaultRelayBuild().kind === "opt-in",
};

/** What taking an invitation came to. `taken` holds the stored record
 * after the write, whose `expires` is the bound its new secret is held to.
 * `new-exchange` holds the invitation as extracted, for the accept page to
 * open, and `signing-change` holds it for the take once the operator
 * confirms the change; neither wrote anything. `unreadable` holds the
 * reader's refusal, or that of a setting no exchange can use, a full sentence
 * with its own instruction, where `readerRefusal` is set, and the decoder's
 * description otherwise. */
export type PartnerReinviteResult =
  | {
      kind: "taken";
      record: RunnableManagedExchangeRecord;
      keptSettings: ReadonlyArray<PartnerReinviteKeptSetting>;
      takenSettings: ReadonlyArray<PartnerReinviteTakenSetting>;
      partnerPin?: PartnerPinOutcome;
    }
  | {
      kind: "new-exchange";
      reason: PartnerReinviteNewExchangeReason;
      encoded: string;
    }
  | ({
      kind: "signing-change";
      encoded: string;
    } & PartnerSigningChange)
  | { kind: "expired" }
  | { kind: PartnerReinviteUsedSecret }
  | { kind: "unreadable"; detail: Displayable; readerRefusal: boolean };

/** An invitation whose secret the record already used: `in-use` where it is
 * the record's current secret, `used-before` where the record retired it. */
export type PartnerReinviteUsedSecret = "in-use" | "used-before";

/**
 * Whether `sharedSecret` is one `record` already used: its current secret,
 * or one whose history verifier its rotation history holds. Taking either
 * would replace the working secret with one the partner no longer holds.
 */
async function usedSecret(
  record: RunnableManagedExchangeRecord,
  sharedSecret: string,
): Promise<PartnerReinviteUsedSecret | undefined> {
  if (sharedSecret === record.sharedSecret) return "in-use";
  const verifier = await deriveHistoryVerifier(sharedSecret);
  return (record.rotationHistory ?? []).some(
    (entry) => entry.verifier === verifier,
  )
    ? "used-before"
    : undefined;
}

/**
 * Take the invitation given as `input`, a link or a bare code, into the
 * stored acceptor-side record `id`. A link made on the demo site is
 * refused where the build refuses those. The invitation is decoded before
 * the lock is asked for; the record is read under the lock, so the reading
 * and the write are over the secret the store holds while no run can replace
 * it. An invitation whose secret that record holds or retired
 * ({@link PartnerReinviteUsedSecret}) is checked first and writes nothing.
 * An invitation stating another partner signing fingerprint than the record
 * holds writes nothing until it is taken again with that change as
 * `confirmedSigningChange`; the secret and the new pin are then one write.
 * `signingIdentity` is the fingerprint of the browser identity an exchange
 * that signs nothing signs with from this write on.
 * On a record enrolled at a relay registrar, the fresh secret's relay key is
 * registered under the same lock; the take stands whatever the registrar
 * answers.
 *
 * @throws {ManagedExchangeLockUnavailableError} if a run of the record holds
 *   the lock.
 * @throws {Error} if the record is gone, holds a configuration only, or does
 *   not take a partner's re-invite.
 * @throws {ManagedExchangeSecretChangedError} if the secret changed under the
 *   write.
 * @throws {ManagedReinviteTermsChangedError} if the terms changed under the
 *   write.
 */
export async function takePartnerReinvite(
  id: string,
  input: string,
  {
    lock = { ifAvailable: true },
    confirmedSigningChange,
    signingIdentity,
  }: {
    lock?: ManagedExchangeLockOptions;
    confirmedSigningChange?: PartnerSigningChange;
    signingIdentity?: string;
  } = {},
  deps: PartnerReinviteDriverDeps = defaultDeps,
): Promise<PartnerReinviteResult> {
  const read = readInvitationText(input);
  if (read.kind === "refused")
    return {
      kind: "unreadable",
      detail: sanitizeForDisplay(
        INVITATION_TEXT_REFUSAL_TEXT[
          read.refusal === "empty" ? "noLink" : read.refusal
        ],
      ),
      readerRefusal: true,
    };
  if (deps.refuseDemoSiteLinks() && isDemoSiteLinkOrigin(read.linkOrigin))
    return {
      kind: "unreadable",
      detail: sanitizeForDisplay(PARTNER_REINVITE_DEMO_SITE_LINK),
      readerRefusal: true,
    };
  const encoded = read.invitation;
  let token;
  try {
    token = await deps.decode(encoded);
    refuseUnusableInvitation(token, IGNORED_SETTING_IN_INVITATION_REMEDY);
  } catch (error) {
    return {
      kind: "unreadable",
      detail: describeDecodeError(error),
      readerRefusal: error instanceof UnusableInvitationError,
    };
  }
  return deps.withLock(
    id,
    async (): Promise<PartnerReinviteResult> => {
      const stored = await deps.readRecord(id);
      if (stored === undefined)
        throw new Error(`no managed exchange with id ${id}`);
      const record = runnableManagedExchangeOrRefuse(stored);
      if (!takesPartnerInvitationInPlace(record))
        throw new Error(
          "only an acceptor-side exchange that runs here takes its partner's " +
            "fresh invitation in place",
        );
      const used = await usedSecret(record, token.sharedSecret);
      if (used !== undefined) return { kind: used };
      const reading = readPartnerReinvite(
        record,
        token,
        deps.now(),
        confirmedSigningChange,
      );
      if (reading.kind === "expired") return reading;
      if (reading.kind === "new-exchange")
        return { kind: "new-exchange", reason: reading.reason, encoded };
      if (reading.kind === "signing-change")
        return {
          kind: "signing-change",
          held: reading.held,
          stated: reading.stated,
          encoded,
        };
      const persisted = await deps.persist(
        record.id,
        record.sharedSecret,
        reading.checkedTerms,
        {
          ...reading.rotation,
          ...(signingIdentity !== undefined ? { signingIdentity } : {}),
        },
      );
      const written =
        record.relayRegistrar !== undefined
          ? await deps.registerRelayKey(record, persisted)
          : persisted;
      return {
        kind: "taken",
        record: written,
        keptSettings: reading.keptSettings,
        takenSettings: reading.takenSettings,
        ...(reading.partnerPin !== undefined
          ? { partnerPin: reading.partnerPin }
          : {}),
      };
    },
    lock,
  );
}

/**
 * The signing fingerprint the invitation in `input`, a link or a bare code,
 * names for its inviter, for the page to say what taking it into `record` does
 * to the pin and to signing before the take: `stated`, undefined where it
 * names none, and `takeable`, whether {@link takePartnerReinvite} would take it
 * or ask for a changed fingerprint. `undefined` where `input` holds no
 * invitation this page can decode, or one with a setting no exchange can use.
 * Nothing is read from or written to the store.
 */
export async function pastedInvitationSigning(
  input: string,
  record: RunnableManagedExchangeRecord,
  deps: Pick<
    PartnerReinviteDriverDeps,
    "decode" | "now" | "refuseDemoSiteLinks"
  > = defaultDeps,
): Promise<{ stated: string | undefined; takeable: boolean } | undefined> {
  const read = readInvitationText(input);
  if (read.kind === "refused") return undefined;
  try {
    const token = await deps.decode(read.invitation);
    refuseUnusableInvitation(token);
    const refusedLink =
      deps.refuseDemoSiteLinks() && isDemoSiteLinkOrigin(read.linkOrigin);
    const { kind } = readPartnerReinvite(record, token, deps.now());
    return {
      stated: token.inviterSigningFingerprint,
      takeable:
        !refusedLink &&
        (kind === "takes" || kind === "signing-change") &&
        (await usedSecret(record, token.sharedSecret)) === undefined,
    };
  } catch {
    return undefined;
  }
}

/** A saved exchange an opened invitation is offered to: its id, and the
 * label and last run the page names it by, whether it holds a partner
 * signing pin, whether it signs its receipts, and the name its terms give this
 * party. */
export interface SavedExchangeForInvitation {
  id: string;
  label: string;
  lastRunAt?: string;
  /** What is shown in place of the last run where there is none. */
  noRunText: string;
  holdsPartnerPin: boolean;
  signs: boolean;
  partyName: string;
}

/** The dependencies {@link savedExchangesForInvitation} injects. */
interface SavedExchangesForInvitationDeps {
  list: () => Promise<ReadonlyArray<ManagedExchangeRecord>>;
}

const defaultScanDeps: SavedExchangesForInvitationDeps = {
  list: async () => (await listReadableManagedExchanges()).records,
};

/**
 * The saved exchanges in this browser that `token` can be taken into: each
 * acceptor-side record that runs here ({@link takesPartnerInvitationInPlace})
 * whose channel, file handling and terms the invitation matches
 * ({@link partnerReinviteMatchesRecord}) and whose current or retired
 * secrets do not include the invitation's, since taking it there writes
 * nothing. An entry this build cannot read is skipped,
 * and a store that cannot be read yields none, so the accept flow goes on as
 * for any other invitation. Nothing is written; the take reads each record
 * again under its lock.
 */
export async function savedExchangesForInvitation(
  token: Pick<
    InvitationToken,
    | "connectionEndpoint"
    | "linkageTerms"
    | "sharedSecret"
    | "inviterRetainsFiles"
  >,
  deps: SavedExchangesForInvitationDeps = defaultScanDeps,
): Promise<Array<SavedExchangeForInvitation>> {
  let records: ReadonlyArray<ManagedExchangeRecord>;
  try {
    records = await deps.list();
  } catch (error) {
    log.warn("the saved exchanges could not be read:", error);
    return [];
  }
  const found: Array<SavedExchangeForInvitation> = [];
  for (const record of records) {
    if (
      !takesPartnerInvitationInPlace(record) ||
      !partnerReinviteMatchesRecord(record, token) ||
      (await usedSecret(record, token.sharedSecret)) !== undefined
    )
      continue;
    found.push({
      id: record.id,
      label: record.label,
      noRunText: noLastRunText(record),
      holdsPartnerPin: holdsPartnerSigningPin(record),
      signs: managedSigningFingerprint(record) !== undefined,
      partyName: record.exchangeFile.linkageTerms.identity ?? "",
      ...(record.lastRun !== undefined ? { lastRunAt: record.lastRun.at } : {}),
    });
  }
  return found;
}
