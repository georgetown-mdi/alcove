/**
 * The platform wiring for taking a fresh invitation from the partner into an
 * acceptor-side SFTP record: it decodes the pasted invitation with core's
 * decoder and, under the record's run+rotate lock, refuses a secret the
 * record already used, reads the invitation against the record
 * ({@link readPartnerReinvite}), and persists the invitation's secret onto
 * the record ({@link persistManagedExchangeAcceptedReinvite}). Split from the
 * pure reading so the .tsx stays thin and the reading is testable in Node.
 */

import {
  decodeInvitation,
  deriveHistoryVerifier,
  describeDecodeError,
  readInvitationText,
  sanitizeForDisplay,
} from "@alcove/core";

import { defaultRelayBuild } from "@utils/clientConfig";

import { INVITATION_TEXT_REFUSAL_TEXT } from "../invitationToken";
import { isDemoSiteLinkOrigin } from "../demoSiteLink";

import {
  getManagedExchange,
  persistManagedExchangeAcceptedReinvite,
} from "./managedExchangeStore";
import {
  runnableManagedExchangeOrRefuse,
  takesPartnerReinvite,
} from "./managedExchangeRecord";
import { readPartnerReinvite } from "./managedReinviteAccept";
import { withManagedExchangeLock } from "./managedExchangeLock";

import type {
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "./managedExchangeRecord";
import type {
  PartnerPinOutcome,
  PartnerReinviteKeptSetting,
  PartnerReinviteNewExchangeReason,
  PartnerSigningChange,
  PartnerSigningChangeToConfirm,
} from "./managedReinviteAccept";
import type { Displayable } from "@alcove/core";
import type { ManagedExchangeLockOptions } from "./managedExchangeLock";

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
  now: () => Date.now(),
  refuseDemoSiteLinks: () => defaultRelayBuild().kind === "opt-in",
};

/** What taking a pasted invitation came to. `taken` holds the stored record
 * after the write, whose `expires` is the bound its new secret is held to.
 * `new-exchange` holds the invitation as extracted, for the accept page to
 * open, and `signing-change` holds it for the take once the operator
 * confirms the change; neither wrote anything. `unreadable` holds the
 * reader's refusal, a full sentence with its own instruction, where
 * `readerRefusal` is set, and the decoder's description otherwise. */
export type PartnerReinviteResult =
  | {
      kind: "taken";
      record: RunnableManagedExchangeRecord;
      keptSettings: ReadonlyArray<PartnerReinviteKeptSetting>;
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
    } & PartnerSigningChangeToConfirm)
  | { kind: "expired" }
  | { kind: "retained-files" }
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
 * Take the invitation pasted as `input`, a link or a bare code, into the
 * stored acceptor-side SFTP record `id`. A link made on the demo site is
 * refused where the build refuses those. The invitation is decoded before
 * the lock is asked for; the record is read under the lock, so the reading
 * and the write are over the secret the store holds while no run can replace
 * it. An invitation whose secret that record holds or retired
 * ({@link PartnerReinviteUsedSecret}) is checked first and writes nothing.
 * An invitation stating another partner signing fingerprint than the record
 * holds writes nothing until it is taken again with that change as
 * `confirmedSigningChange`; the secret and the new pin are then one write.
 *
 * @throws {ManagedExchangeLockUnavailableError} if a run of the record holds
 *   the lock.
 * @throws {Error} if the record is gone, holds a configuration only, or does
 *   not take a partner's re-invite.
 * @throws {ManagedReinviteWithheldError} if a compromise response stands.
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
  }: {
    lock?: ManagedExchangeLockOptions;
    confirmedSigningChange?: PartnerSigningChange;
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
  } catch (error) {
    return {
      kind: "unreadable",
      detail: describeDecodeError(error),
      readerRefusal: false,
    };
  }
  return deps.withLock(
    id,
    async (): Promise<PartnerReinviteResult> => {
      const stored = await deps.readRecord(id);
      if (stored === undefined)
        throw new Error(`no managed exchange with id ${id}`);
      const record = runnableManagedExchangeOrRefuse(stored);
      if (!takesPartnerReinvite(record))
        throw new Error(
          "only an acceptor-side exchange that runs over SFTP here takes its " +
            "partner's fresh invitation in place",
        );
      const used = await usedSecret(record, token.sharedSecret);
      if (used !== undefined) return { kind: used };
      const reading = readPartnerReinvite(
        record,
        token,
        deps.now(),
        confirmedSigningChange,
      );
      if (reading.kind === "expired" || reading.kind === "retained-files")
        return reading;
      if (reading.kind === "new-exchange")
        return { kind: "new-exchange", reason: reading.reason, encoded };
      if (reading.kind === "signing-change")
        return {
          kind: "signing-change",
          held: reading.held,
          stated: reading.stated,
          storesPin: reading.storesPin,
          encoded,
        };
      const written = await deps.persist(
        record.id,
        record.sharedSecret,
        reading.checkedTerms,
        reading.rotation,
      );
      return {
        kind: "taken",
        record: written,
        keptSettings: reading.keptSettings,
        ...(reading.partnerPin !== undefined
          ? { partnerPin: reading.partnerPin }
          : {}),
      };
    },
    lock,
  );
}
