import fs from "node:fs";
import path from "node:path";

import type {
  ConnectionConfig,
  RelayLocator,
} from "@alcove/connection-settings/connection";
import type {
  LinkageTerms,
  Payload,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { SigningConfig } from "@alcove/core/config/signing";
import { removeUnsetPayloadReceiveNote } from "@alcove/core/config/exchangeDocument";
import { payloadReceiveFillsOnFirstRun } from "@alcove/linkage-terms/recurringTerms";
import {
  FINGERPRINT_REGEX,
  partnerPinIsPresent,
} from "@alcove/core/config/signing";
import { OperatorConfigError, UsageError } from "@alcove/errors/errors";
import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
  type MessageWithOperatorText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { redactAndRenderOperatorSuppliedText } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  ANCHOR_REMEDY,
  configFileRefusal,
  ConfigReadError,
  ConfigWriteError,
  editConfigInPlace,
  failedAt,
  normalizeKeyPathSpelling,
  refuseAnchoredWrite,
  requireScalarAt,
  resolvedValueAt,
  writeConfigInPlace,
  type ConfigWrite,
} from "@alcove/party-files/configInPlaceEdit";
import { detectFileConflicts } from "@alcove/party-files/fileUtils";
import { systemRealPath } from "@alcove/party-files/realPath";

import { isMap } from "yaml";
import type { Document } from "yaml";

/**
 * Refuse a run, before it opens a connection or makes an invitation, whose
 * configuration file at `configPath` puts a YAML anchor, alias, or merge key
 * on a key path the run may write once it has made contact
 * ({@link exchangeRunConfigWrites}) or made the invitation: the check
 * {@link editConfigInPlace} makes at that write, made where stopping costs
 * the partner nothing. Nothing is written. `stoppedBefore` names the
 * step the refusal comes ahead of, `connecting` unless given.
 *
 * @throws {UsageError} naming the first such path and its line.
 */
export function assertRunConfigWritesUnanchored(
  configPath: string,
  writes: readonly ConfigWrite[],
  stoppedBefore = "connecting",
): void {
  if (writes.length === 0) return;
  editConfigInPlace(configPath, () => undefined, {
    writes,
    write: false,
    anchorRefusal: `this run, which may write it, stopped before ${stoppedBefore}. ${ANCHOR_REMEDY}`,
  });
}

/**
 * The key paths of the configuration file a run writes once it has made
 * contact, from what the run loaded: a first-use SFTP host-key pin, a
 * certificate pin adopted at first authenticated contact, a receive list
 * filled from the partner's terms where the terms fill one
 * ({@link payloadReceiveFillsOnFirstRun}, whatever the partner sends), and an
 * acceptance's `expected_partner_deduplicate` record. `hostKeyPinWritten`
 * false leaves the host-key pin out, for a run that trusts a first-use key
 * without writing it. A partner's changed terms taken on at a terminal are
 * left out: they are checked when the change arrives, inside the terms
 * exchange and before any linkage key or payload moves, while checking here would
 * stop every run the partner changes nothing in.
 */
export function exchangeRunConfigWrites(run: {
  connection: ConnectionConfig;
  signing?: SigningConfig | undefined;
  linkageTerms: LinkageTerms | undefined;
  acceptanceRecordWritten: boolean;
  hostKeyPinWritten?: boolean;
}): string[][] {
  const writes: string[][] = [];
  if (
    run.hostKeyPinWritten !== false &&
    run.connection.channel === "sftp" &&
    run.connection.server.hostKeyFingerprint === undefined
  )
    writes.push(["connection", "server", "host_key_fingerprint"]);
  if (
    run.signing?.mode === "certificate" &&
    !partnerPinIsPresent(run.signing.partnerFingerprint)
  )
    writes.push(["signing", "partner_fingerprint"]);
  if (
    run.linkageTerms !== undefined &&
    payloadReceiveFillsOnFirstRun(run.linkageTerms)
  )
    writes.push(["linkage_terms", "payload", "receive"]);
  if (run.acceptanceRecordWritten)
    writes.push(["expected_partner_deduplicate"]);
  return writes;
}

/**
 * Write (or overwrite) `connection.server.host_key_fingerprint` in an
 * existing `alcove.yaml`, used to persist a host-key pin established
 * interactively on first use, through {@link editConfigInPlace}.
 *
 * Fails closed on a non-sftp config: a host-key fingerprint is an sftp-only
 * pin, so any other `connection.channel` is rejected with a
 * {@link UsageError} before anything is written (config.test.ts).
 */
export function persistHostKeyFingerprint(
  configPath: string,
  fingerprint: string,
): void {
  const field = ["connection", "server", "host_key_fingerprint"];
  editConfigInPlace(
    configPath,
    (doc) => {
      normalizeKeyPathSpelling(configPath, doc, ["connection", "channel"]);
      // Read off the parsed document, not a schema-loaded spec.
      requireScalarAt(
        configPath,
        doc,
        ["connection", "channel"],
        "sftp",
        (found) =>
          `has a non-sftp connection.channel (${found}); a host-key ` +
          "fingerprint is an sftp-only pin and must not be written to a " +
          "non-sftp config.",
      );
      // setIn creates the connection/server path nodes if absent; for an
      // sftp config loaded by the exchange command they already exist. A
      // `connection`/`server` that is a scalar or sequence, not a mapping,
      // makes setIn throw a YAML error, reported here as a UsageError rather
      // than an opaque library stack trace.
      try {
        doc.setIn(field, fingerprint);
      } catch (err) {
        throw configFileRefusal(
          configPath,
          "could not be updated to persist the host-key fingerprint " +
            `(${err instanceof Error ? err.message : String(err)}); ` +
            "connection.server must be a mapping.",
        );
      }
    },
    { writes: [field] },
  );
}

/**
 * The two remedies an operator has when the partner fingerprint a first
 * authenticated contact adopts cannot be written into their configuration
 * file. Shared by {@link assertPartnerFingerprintRecordable}, which refuses
 * before the run connects, and by the write itself, so one instruction reaches
 * the operator wherever the failure is caught.
 */
const PARTNER_FINGERPRINT_REMEDIES =
  "mount the configuration writable for the run that records the pin, or " +
  "set signing.partner_fingerprint in that file by hand";

/**
 * Refuse a `certificate`-mode exchange that pins no partner fingerprint and
 * cannot record the one its first authenticated contact will adopt, before the
 * run opens a connection. The deployment shape this exists for is the
 * read-only configuration mount (see docs/DEPLOYMENT.md): without the refusal
 * the run connects, spends the SFTP credential, presents its terms and
 * certificate, and then dies at the adoption write with nothing recorded.
 *
 * The pin is recorded by writing a new file beside the configuration file,
 * the file a link names where it is one, and renaming it over that file
 * ({@link writeConfigInPlace}), which declines a file this user may not write,
 * so the run needs `W_OK` on both the file and its directory. A run already
 * holding a pin writes nothing and is not held to this.
 *
 * `invitationFingerprint` is the partner's fingerprint the invitation an
 * `exchange --invitation` run provisions from states, which that run records
 * in place of one adopted at first contact; the refusal then states it and
 * the `alcove config set` command that sets it.
 *
 * An {@link OperatorConfigError} (exit 64): the configuration and its
 * permissions are the operator's own. With `invitationFingerprint`, a
 * {@link UsageError} (exit 64), since the message quotes invitation content.
 */
export function assertPartnerFingerprintRecordable(
  signing: SigningConfig | undefined,
  configPath: string,
  invitationFingerprint?: string,
): void {
  if (signing?.mode !== "certificate") return;
  if (partnerPinIsPresent(signing.partnerFingerprint)) return;
  if (configFileWritable(configPath)) return;
  if (invitationFingerprint !== undefined) {
    const message = messageWithOperatorText`${UNRECORDABLE_INVITATION_PIN_PREAMBLE}${operatorSuppliedText(
      configPath,
    )}${UNRECORDABLE_PIN_REMEDY} Your partner's invitation states their fingerprint, ${invitationFingerprint}. 'alcove config set signing.partner_fingerprint=${invitationFingerprint}' sets it in a writable copy of that file, named with --config-file.`;
    throw keepOperatorSuppliedText(new UsageError(message.text), message);
  }
  const message = messageWithOperatorText`${UNRECORDABLE_PIN_PREAMBLE}${operatorSuppliedText(
    configPath,
  )}${UNRECORDABLE_PIN_REMEDY}`;
  throw keepOperatorSuppliedText(
    new OperatorConfigError(message.text),
    message,
  );
}

/**
 * Whether a pin can be recorded in the configuration at `configPath`: the
 * file, the one a link names where it is one, and the directory holding it
 * are writable by this run, as {@link writeConfigInPlace} needs
 * ({@link assertPartnerFingerprintRecordable}). A file not there yet needs
 * only the directory.
 */
export function configFileWritable(configPath: string): boolean {
  try {
    const target = systemRealPath(configPath);
    fs.accessSync(path.dirname(target), fs.constants.W_OK);
    fs.accessSync(target, fs.constants.W_OK);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") return false;
  }
  // Nothing resolves: a link naming nothing is refused, as the write refuses
  // it, and a file not there yet needs only its directory.
  if (detectFileConflicts([configPath]).length > 0) return false;
  try {
    fs.accessSync(path.dirname(configPath), fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** What {@link assertPartnerFingerprintRecordable} states ahead of the path. */
const UNRECORDABLE_PIN_PREAMBLE =
  "this exchange signs receipts (signing.mode: certificate) and pins no " +
  "partner fingerprint, so its first authenticated contact records the " +
  "certificate the partner presents into ";

/** What {@link assertPartnerFingerprintRecordable} states ahead of the path
 * for a run that records the fingerprint its invitation states. */
const UNRECORDABLE_INVITATION_PIN_PREAMBLE =
  "this exchange signs receipts (signing.mode: certificate) and pins no " +
  "partner fingerprint, so this run records the one your partner's " +
  "invitation states into ";

/** What {@link assertPartnerFingerprintRecordable} states behind the path. */
const UNRECORDABLE_PIN_REMEDY =
  ". That file cannot be written: it, or the folder holding it, is not " +
  "writable by the user this run is (where the file is a link, the file it " +
  "names and that file's folder). The run " +
  `stopped before connecting. Either ${PARTNER_FINGERPRINT_REMEDIES}.`;

/**
 * Write `signing.partner_fingerprint` into an existing `alcove.yaml`, used to
 * record the pin an exchange adopted on its first authenticated contact with a
 * partner, through {@link editConfigInPlace}.
 *
 * Two refusals stand ahead of the write, both raised as a {@link UsageError}
 * before anything reaches disk. A document whose `signing.mode` is not
 * `certificate` is not one this pin belongs in. And a document that already
 * pins a partner fingerprint is never rewritten here: changing a pin is a
 * deliberate act, as changing a host-key pin is, so a value already on file is
 * left unchanged. A succession verified against the pin on file is the one
 * exception, written by {@link persistPartnerCertificateMove}.
 *
 * A read or replace this party's own filesystem refuses -- a mount that turned
 * read-only after {@link assertPartnerFingerprintRecordable} passed -- becomes
 * an {@link OperatorConfigError} naming the adopted fingerprint and the same
 * two remedies, since the run stops here and the value has to be on file
 * before the next one.
 */
export function persistPartnerFingerprint(
  configPath: string,
  fingerprint: string,
): void {
  try {
    editConfigInPlace(
      configPath,
      (doc) => recordPartnerFingerprint(configPath, doc, fingerprint),
      { writes: [["signing", "partner_fingerprint"]] },
    );
  } catch (err) {
    // A UsageError (OperatorConfigError included) is already an operator-facing
    // refusal the document edit composed; anything else is the read or the
    // atomic replace, which reaches the operator only here.
    if (
      err instanceof UsageError &&
      !(err instanceof ConfigReadError) &&
      !(err instanceof ConfigWriteError)
    )
      throw err;
    const message = messageWithOperatorText`${PARTNER_PIN_UNRECORDED_PREAMBLE}${failedAt(
      configPath,
      err,
    )}, so the run stops here. The partner's fingerprint is ${fingerprint}; before the next run, either ${PARTNER_FINGERPRINT_REMEDIES}.`;
    throw keepOperatorSuppliedText(
      new OperatorConfigError(message.text),
      message,
    );
  }
}

/** What {@link persistPartnerFingerprint} states ahead of the path. */
const PARTNER_PIN_UNRECORDED_PREAMBLE =
  "the partner's signing certificate was pinned on this first contact, but " +
  "the fingerprint could not be recorded in ";

/** The edit {@link persistPartnerFingerprint} makes: `signing.partner_fingerprint`
 * set to `fingerprint`, behind its two refusals. */
function recordPartnerFingerprint(
  configPath: string,
  doc: Document,
  fingerprint: string,
): void {
  normalizeKeyPathSpelling(configPath, doc, ["signing", "mode"]);
  // Read off the parsed document, not a schema-loaded spec.
  requireScalarAt(
    configPath,
    doc,
    ["signing", "mode"],
    "certificate",
    (found) =>
      `does not sign receipts with a signing key (signing.mode is ` +
      `${found}); a partner certificate fingerprint must not be ` +
      "written to it.",
  );
  const existing = doc.getIn(["signing", "partner_fingerprint"]);
  if (existing !== undefined && existing !== null)
    throw configFileRefusal(
      configPath,
      "already pins a partner fingerprint; it was left unchanged. " +
        "To change it, accept a new invitation that states your partner's " +
        "fingerprint, or edit signing.partner_fingerprint by hand.",
    );
  // setIn creates the signing path node if absent; for a certificate-mode
  // config loaded by the exchange command it already exists. A `signing`
  // that is a scalar or sequence, not a mapping, makes setIn throw a YAML
  // error, reported here as a UsageError rather than an opaque library
  // stack trace.
  try {
    doc.setIn(["signing", "partner_fingerprint"], fingerprint);
  } catch (err) {
    throw configFileRefusal(
      configPath,
      "could not be updated to record the partner certificate " +
        `fingerprint (${err instanceof Error ? err.message : String(err)}); ` +
        "signing must be a mapping.",
    );
  }
}

const PARTNER_PIN_WRITE: readonly string[] = ["signing", "partner_fingerprint"];
const PARTNER_PREDECESSOR_WRITE: readonly string[] = [
  "signing",
  "partner_predecessor",
];

/**
 * What {@link persistPartnerCertificateMove} did: recorded the move, with the
 * replaced fingerprint its write dropped where the file kept a different one,
 * or recorded nothing, because the file no longer pinned the predecessor or
 * could not be read or written.
 */
export type PartnerCertificateMoveWrite =
  | { recorded: true; dropped?: string }
  | { recorded: false; reason: "pinChanged" | "writeFailed" };

/** Thrown inside the edit where the file no longer pins the predecessor. */
class PinNoLongerPredecessor extends Error {}

/**
 * Record a pin a verified succession moved (docs/spec/SIGNED_RECEIPT.md,
 * "Where the moved pin is recorded"): `signing.partner_fingerprint` set to
 * `move.successor` and `signing.partner_predecessor` to `move.predecessor`
 * with `replacedOn`, in one write through {@link editConfigInPlace}.
 *
 * A compare-and-set: the write is made only where the file, read at the
 * write, pins `move.predecessor` under `signing.mode: certificate`, so a pin
 * changed during the run is not overwritten. Nothing throws: every failure
 * writes nothing and is answered, since the statement has authenticated the
 * successor and the run goes on with it.
 */
export function persistPartnerCertificateMove(
  configPath: string,
  move: { predecessor: string; successor: string },
  replacedOn: string,
): PartnerCertificateMoveWrite {
  let dropped: string | undefined;
  try {
    editConfigInPlace(
      configPath,
      (doc) => {
        normalizeKeyPathSpelling(configPath, doc, ["signing", "mode"]);
        if (
          resolvedValueAt(doc, ["signing", "mode"]) !== "certificate" ||
          resolvedValueAt(doc, PARTNER_PIN_WRITE) !== move.predecessor
        )
          throw new PinNoLongerPredecessor();
        const kept = resolvedValueAt(doc, [
          ...PARTNER_PREDECESSOR_WRITE,
          "fingerprint",
        ]);
        if (
          typeof kept === "string" &&
          FINGERPRINT_REGEX.test(kept) &&
          kept !== move.predecessor
        )
          dropped = kept;
        doc.setIn(PARTNER_PIN_WRITE, move.successor);
        doc.setIn(
          PARTNER_PREDECESSOR_WRITE,
          doc.createNode({
            fingerprint: move.predecessor,
            replaced_on: replacedOn,
          }),
        );
      },
      { writes: [PARTNER_PIN_WRITE, PARTNER_PREDECESSOR_WRITE] },
    );
  } catch (err) {
    return {
      recorded: false,
      reason:
        err instanceof PinNoLongerPredecessor ? "pinChanged" : "writeFailed",
    };
  }
  return dropped === undefined
    ? { recorded: true }
    : { recorded: true, dropped };
}

/**
 * Write `linkage_terms.payload.receive` into an existing `alcove.yaml`: the
 * payload columns a run whose terms left the list unset took from the
 * partner's declared send set, which the next run holds the partner to, through
 * {@link editConfigInPlace}, removing the note that stated the list unset.
 *
 * A document that already states the list, or holds no `linkage_terms`
 * mapping, is refused and left unchanged. Any failure stops the run before a
 * linkage key or payload row moves, as the catalog's
 * `payload-columns-not-recorded` cause, over the file and the reason.
 *
 * @throws {OperatorConfigError} when the list cannot be written.
 */
export function persistFilledPayloadReceive(
  configPath: string,
  columns: readonly string[],
): void {
  const field = ["linkage_terms", "payload", "receive"];
  try {
    editConfigInPlace(
      configPath,
      (doc) => {
        if (!isMap(doc.get("linkage_terms", true)))
          throw configFileRefusal(
            configPath,
            "holds no linkage_terms mapping.",
          );
        const existing = doc.getIn(field);
        if (existing !== undefined && existing !== null)
          throw configFileRefusal(
            configPath,
            "already states linkage_terms.payload.receive; it was left " +
              "unchanged.",
          );
        doc.setIn(field, doc.createNode(columns.map((name) => ({ name }))));
        removeUnsetPayloadReceiveNote(doc);
      },
      { writes: [field] },
    );
  } catch (err) {
    throw payloadColumnsNotRecorded(
      messageWithOperatorText`${failedAt(configPath, err)}`,
    );
  }
}

/**
 * The catalog's `payload-columns-not-recorded` failure over `reason`, which
 * names the configuration file and why the columns are not in it.
 */
export function payloadColumnsNotRecorded(
  reason: MessageWithOperatorText,
): OperatorConfigError {
  const cause = { kind: "payload-columns-not-recorded" } as const;
  return markFailureCause(
    new OperatorConfigError(failureCauseSentence(cause), {
      cause: keepOperatorSuppliedText(new Error(reason.text), reason),
    }),
    cause,
  );
}

/**
 * What `alcove terms update` states when {@link persistStatedPayloadSend}
 * refuses its write for a YAML anchor, alias, or merge key: the write is part
 * of making the update.
 */
export const TERMS_UPDATE_PAYLOAD_SEND_ANCHOR_REFUSAL =
  "the terms update, which writes the columns your metadata discloses " +
  `there, was not made. ${ANCHOR_REMEDY}`;

/**
 * Write `linkage_terms.payload.send` into an existing `alcove.yaml`: the
 * columns an invitation or terms update minted from the configuration states
 * this party sends, from its `metadata`, where the terms left the list unset
 * or named other columns, through {@link editConfigInPlace}. A write refused
 * for a YAML anchor, alias, or merge key ends with `anchorRefusal`.
 *
 * @throws when the file cannot be read, parsed, or written, or holds no
 *   `linkage_terms` mapping.
 */
export function persistStatedPayloadSend(
  configPath: string,
  send: NonNullable<Payload["send"]>,
  anchorRefusal?: string,
): void {
  const field = ["linkage_terms", "payload", "send"];
  editConfigInPlace(
    configPath,
    (doc) => {
      if (!isMap(doc.get("linkage_terms", true)))
        throw configFileRefusal(configPath, "holds no linkage_terms mapping.");
      doc.setIn(
        field,
        doc.createNode(send.map((column) => snakeizeKeys(column))),
      );
    },
    { writes: [field], ...(anchorRefusal !== undefined && { anchorRefusal }) },
  );
}

/**
 * The warning an invitation or terms update minted from the configuration at
 * `configPath` logs before {@link persistStatedPayloadSend} replaces a present
 * `linkage_terms.payload.send` that named other columns than the metadata
 * sends.
 */
export function replacedPayloadSendWarning(
  configPath: string,
  document: "invitation" | "terms update",
): string {
  const shownConfig = redactAndRenderOperatorSuppliedText(
    operatorSuppliedText(configPath),
  );
  return (
    `linkage_terms.payload.send in ${shownConfig} named other columns than ` +
    `its metadata sends. The ${document} states the columns the metadata ` +
    `sends, and payload.send in ${shownConfig} is rewritten to match. To ` +
    `send other columns, change is_payload or role in the metadata block of ` +
    `${shownConfig} and generate the ${document} again.`
  );
}

/**
 * Write or overwrite the top-level `expected_partner_deduplicate` in an
 * existing `alcove.yaml`: the consent commitment to the `deduplicate` the
 * accepted invitation declared for the inviting party's own side, which a
 * later `alcove exchange` holds the partner's presented value to
 * ({@link assertPresentedDeduplicateMatchesInvitation} in core), refusing a
 * contradiction before any key or payload moves.
 *
 * Written by both accept-reuse paths (offline, and the online hook's reuse
 * branch), through {@link editConfigInPlace}.
 *
 * Takes a plain `boolean`: `deduplicate` is mandatory on the linkage-terms
 * schema, so an acceptance always has a declaration to record and there is
 * no removal to express.
 */
export function persistExpectedPartnerDeduplicate(
  configPath: string,
  declared: boolean,
): void {
  const field = ["expected_partner_deduplicate"];
  editConfigInPlace(configPath, (doc) => doc.setIn(field, declared), {
    writes: [field],
  });
}

/**
 * What {@link persistInvitationRelay} did to a kept configuration's
 * `connection.invitation_relay`.
 */
export type InvitationRelayRefresh = "set" | "removed" | "absent" | "notWebrtc";

/** The key path {@link persistInvitationRelay} writes. */
const INVITATION_RELAY_WRITE: readonly string[] = [
  "connection",
  "invitation_relay",
];

/**
 * Write, overwrite, or remove `connection.invitation_relay` in an existing
 * `alcove.yaml` from the invitation an acceptance has just consented to,
 * leaving every other key of the connection block untouched. The field is
 * invitation-derived rather than the operator's own, so an acceptance that
 * keeps the configuration refreshes it: a relay a prior invitation named must
 * not stay in force after the operator was shown this invitation's.
 *
 * `relay === undefined` removes the field. A connection block whose channel
 * is not webrtc holds no relay and is left as it is, whatever anchors the file
 * uses, and so is one with no relay in the file when `relay` is undefined,
 * since nothing is written. Where a write happens, on a webrtc channel read
 * resolved, a YAML anchor, alias, or merge key on the field's path is refused
 * ({@link refuseAnchoredWrite}). Edited through {@link editConfigInPlace}, and
 * written only when the field changed.
 */
export function persistInvitationRelay(
  configPath: string,
  relay: RelayLocator | undefined,
): InvitationRelayRefresh {
  // Widened by the assertion: the edit callback assigns it, which control-flow
  // narrowing does not follow.
  let outcome = "notWebrtc" as InvitationRelayRefresh;
  const field = INVITATION_RELAY_WRITE;
  const serialized = editConfigInPlace(
    configPath,
    (doc, source) => {
      normalizeKeyPathSpelling(configPath, doc, ["connection", "channel"]);
      if (resolvedValueAt(doc, ["connection", "channel"]) !== "webrtc") return;
      if (relay === undefined && resolvedValueAt(doc, field) === undefined) {
        outcome = "absent";
        return;
      }
      refuseAnchoredWrite(configPath, doc, source, field);
      if (relay === undefined) {
        outcome = doc.hasIn(field) ? "removed" : "absent";
        doc.deleteIn(field);
        return;
      }
      outcome = "set";
      doc.setIn(
        field,
        doc.createNode({
          ...(relay.turn !== undefined ? { turn: relay.turn } : {}),
          ...(relay.stun !== undefined ? { stun: relay.stun } : {}),
          ...(relay.websocket !== undefined
            ? { websocket: relay.websocket }
            : {}),
          ...(relay.websocketExchangeId !== undefined
            ? { websocket_exchange_id: relay.websocketExchangeId }
            : {}),
          ...(relay.registrar !== undefined
            ? { registrar: relay.registrar }
            : {}),
        }),
      );
    },
    { writes: [], write: false },
  );
  if (outcome === "set" || outcome === "removed")
    writeConfigInPlace(configPath, serialized);
  return outcome;
}

/**
 * The key paths {@link persistInvitationRelay} will write in the file at
 * `configPath` for `relay`: the relay's where the connection's channel, read
 * resolved, is webrtc and either `relay` is defined or the file holds a relay
 * to remove, and none otherwise, for an acceptance that checks every write it
 * makes before the first.
 */
export function invitationRelayWrites(
  configPath: string,
  relay: RelayLocator | undefined,
): string[][] {
  let writesRelay = false as boolean;
  editConfigInPlace(
    configPath,
    (doc) => {
      normalizeKeyPathSpelling(configPath, doc, ["connection", "channel"]);
      writesRelay =
        resolvedValueAt(doc, ["connection", "channel"]) === "webrtc" &&
        (relay !== undefined ||
          resolvedValueAt(doc, INVITATION_RELAY_WRITE) !== undefined);
    },
    { writes: [], write: false },
  );
  return writesRelay ? [[...INVITATION_RELAY_WRITE]] : [];
}
