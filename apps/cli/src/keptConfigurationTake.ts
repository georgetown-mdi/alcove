/**
 * Taking a fresh invitation into a configuration `alcove accept` keeps, where
 * the key that configuration's runs read is already stored: the key file at
 * --key-file, or the secret its `key_store` block names (docs/CLI.md, "Taking
 * a new invitation into a kept configuration"). The rules are the web app's
 * take of a partner's re-invite (docs/spec/MANAGED_EXCHANGE_RECORD.md, "The
 * partner's take"): a secret the key holds or retired is refused, as are
 * another channel and terms the configuration's runs would not take; a
 * server, folder or relay the invitation names differently is reported and
 * the configuration keeps its own; an inviter that keeps the exchange files
 * turns the configuration's retain mode on, as a fresh acceptance writes it;
 * the secret is bounded by the invitation's expiry and the configuration's
 * `token_max_age_days`.
 */

import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { rotatedKeyExpires } from "@alcove/core/config/keyFile";
import { UsageError } from "@alcove/errors/errors";
import { classifyFailure } from "@alcove/core/failureClass";
import {
  adoptedTermsRefusals,
  compareTerms,
} from "@alcove/core/linkageTermsNegotiation";
import {
  deriveHistoryVerifier,
  pruneRotationHistory,
} from "@alcove/core/rotationHistory";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import type {
  ConnectionConfig,
  RelayLocator,
} from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type {
  ConnectionEndpoint,
  InvitationToken,
} from "@alcove/core/config/invitation";
import { compatibilityMessage } from "@alcove/linkage-terms/compatibilityMessage";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import { writeFileInPlace } from "@alcove/party-files/fileUtils";

import type { ReconcileDiff } from "./config/reconcileDiffs";
import { fileKeyStore, type KeyStore } from "./keyStore";
import { loadKeyFile, type KeyFile } from "./keyFile";
import { connectionFromEndpoint } from "./invitationEndpoint";
import { configFileVaultKeyStore } from "./vaultKeyStore";

/** The key a kept configuration's runs read, opened, and what it holds. */
export interface KeptKey {
  store: KeyStore;
  current: KeyFile;
}

/**
 * The store the configuration `kept`, read from `configPath`, runs read their
 * key from, opened: the secret its `key_store` names, or else the key file at
 * `keyPath`; and the key it holds, `undefined` where it holds none.
 *
 * @throws {UsageError} where the key file is there but cannot be read.
 */
export async function openKeptKey(
  kept: ExchangeSpec,
  configPath: string,
  keyPath: string,
): Promise<{ store: KeyStore; current: KeyFile | undefined }> {
  if (kept.keyStore !== undefined) {
    const store = configFileVaultKeyStore(kept.keyStore, configPath);
    await store.open();
    return { store, current: store.startingContents() };
  }
  let current: KeyFile | undefined;
  try {
    current = loadKeyFile(keyPath);
  } catch (err) {
    if (classifyFailure(err) !== "unavailable") throw err;
    const message = messageWithOperatorText`the key file at ${operatorSuppliedText(
      keyPath,
    )} could not be read, so this invitation cannot be taken into it. Fix or move it, then accept the invitation again.`;
    throw keepOperatorSuppliedText(
      new UsageError(message.text, { cause: err }),
      message,
    );
  }
  return { store: fileKeyStore(keyPath), current };
}

/** The step every refusal to take an invitation in place ends with. */
export const NEW_EXCHANGE_STEPS =
  "Check with your partner that they sent it. To set it up as a new " +
  "exchange, accept it again with --config-file and --key-file naming new " +
  "paths.";

/** The sentence naming the kept configuration and its key, for a refusal. */
function keptPair(configPath: string, store: KeyStore) {
  return messageWithOperatorText`the configuration at ${operatorSuppliedText(
    configPath,
  )} and ${operatorSuppliedText(store.location)}`;
}

/**
 * Refuse an invitation whose shared secret `kept` already used: the secret
 * it holds, or one whose history verifier its rotation history holds.
 * Taking either would replace the working secret with one the partner no
 * longer holds. The history is read as stored, so a secret whose entry was
 * pruned at its `expires` is not recognized.
 *
 * @throws {UsageError} for either.
 */
export async function refuseUsedSecret(
  kept: KeptKey,
  sharedSecret: string,
  configPath: string,
): Promise<void> {
  const pair = keptPair(configPath, kept.store);
  if (sharedSecret === kept.current.sharedSecret) {
    const message = messageWithOperatorText`${pair} already hold this invitation's secret, so nothing was changed. Run 'alcove exchange' to use it.`;
    throw keepOperatorSuppliedText(new UsageError(message.text), message);
  }
  const verifier = await deriveHistoryVerifier(sharedSecret);
  if (
    (kept.current.rotationHistory ?? []).some(
      (entry) => entry.verifier === verifier,
    )
  ) {
    const message = messageWithOperatorText`this invitation was used with ${pair} before, and its secret has since been replaced, so nothing was changed. Ask your partner to send a new invitation.`;
    throw keepOperatorSuppliedText(new UsageError(message.text), message);
  }
}

/**
 * Refuse an invitation naming a connection on a channel other than the kept
 * configuration's, which a take does not change.
 *
 * @throws {UsageError} for one.
 */
export function refuseInvitationNotTakenInPlace(
  token: InvitationToken,
  kept: ExchangeSpec,
  configPath: string,
  store: KeyStore,
): void {
  const pair = keptPair(configPath, store);
  const endpoint = token.connectionEndpoint;
  if (endpoint !== undefined && endpoint.channel !== kept.connection.channel) {
    const message = messageWithOperatorText`this invitation names a ${endpoint.channel} connection and the configuration runs over ${kept.connection.channel}, so it is not taken into ${pair}. ${NEW_EXCHANGE_STEPS}`;
    throw keepOperatorSuppliedText(new UsageError(message.text), message);
  }
}

/**
 * Each difference a run under `ownTerms` refuses at the terms exchange with a
 * partner stating `partnerTerms`: core's comparison of the two, the partner's
 * `deduplicate` held to `partnerDeduplicate` where one is given. Empty where
 * the run would take them. Shared by {@link refuseTermsTheRunWouldNotTake} and
 * the check `exchange --invitation` makes before it writes a key, so the two
 * refuse the same terms.
 */
export function termsDifferencesTheRunRefuses(
  ownTerms: LinkageTerms,
  partnerTerms: LinkageTerms,
  partnerDeduplicate: boolean | undefined,
): string[] {
  const comparison = compareTerms(
    ownTerms,
    partnerTerms,
    partnerDeduplicate !== undefined ? { partnerDeduplicate } : {},
  );
  return [
    ...comparison.otherTermDifferences.map(({ message }) => message),
    ...[
      comparison.partnerDeduplicateMessage,
      comparison.sentMessage,
      comparison.receivedMessage,
    ].filter((message): message is string => message !== undefined),
  ];
}

const shownBoolean = (value: boolean) =>
  value ? compatibilityMessage`true` : compatibilityMessage`false`;

/**
 * Each `linkage_terms.output` setting of `ownTerms` to change where a run
 * under them refuses `partnerTerms` over the output, as core's comparison
 * finds it: its value and the one `requiredOutput`, the output this party's
 * terms derived from the partner's state, has, with `deduplicate` where the
 * required output cannot hold it. Empty where the run would take the two.
 */
export function outputDifferencesTheRunRefuses(
  ownTerms: LinkageTerms,
  partnerTerms: LinkageTerms,
  requiredOutput: LinkageTerms["output"],
): ReconcileDiff[] {
  const refused = compareTerms(
    ownTerms,
    partnerTerms,
  ).otherTermDifferences.some(({ kind }) => kind === "output");
  if (!refused) return [];
  const output = (
    [
      ["linkage_terms.output.expects_output", "expectsOutput"],
      ["linkage_terms.output.share_with_partner", "shareWithPartner"],
    ] as const
  )
    .filter(([, key]) => ownTerms.output[key] !== requiredOutput[key])
    .map(([field, key]) => ({
      field,
      existing: shownBoolean(ownTerms.output[key]),
      incoming: shownBoolean(requiredOutput[key]),
    }));
  // The schema refuses deduplicate without expects_output.
  return ownTerms.deduplicate && !requiredOutput.expectsOutput
    ? [
        ...output,
        {
          field: "linkage_terms.deduplicate",
          existing: shownBoolean(true),
          incoming: shownBoolean(false),
        },
      ]
    : output;
}

/**
 * The `expected_partner_deduplicate` of `kept` to change where a run from it
 * refuses the `deduplicate` `partnerTerms` state, as core's comparison finds
 * it. Empty where the run would take it.
 */
export function partnerDeduplicateDifferenceTheRunRefuses(
  kept: ExchangeSpec,
  partnerTerms: LinkageTerms,
): ReconcileDiff[] {
  const refused = compareTerms(kept.linkageTerms, partnerTerms, {
    partnerDeduplicate: kept.expectedPartnerDeduplicate,
  }).delta.partnerDeduplicate;
  if (refused === undefined) return [];
  return [
    {
      field: "expected_partner_deduplicate",
      existing: shownBoolean(refused.expected),
      incoming: shownBoolean(refused.presented),
    },
  ];
}

/**
 * Refuse an invitation every run under its terms refuses: core's comparison
 * refuses it even against `requiredTerms`, this party's terms derived from the
 * partner's. `configPath` is the kept configuration, which no edit makes
 * runnable, where there is one.
 *
 * @throws {UsageError} with core's reasons.
 */
export function refuseTermsNoEditFixes(
  requiredTerms: LinkageTerms,
  partnerTerms: LinkageTerms,
  configPath: string | undefined,
): void {
  const reasons = adoptedTermsRefusals(requiredTerms, partnerTerms);
  if (reasons.length === 0) return;
  const refused = messageWithOperatorText`every exchange under this invitation would be refused: ${reasons.join("; ")}.`;
  const unchanged =
    configPath === undefined
      ? messageWithOperatorText`Nothing was written.`
      : messageWithOperatorText`No edit to the configuration at ${operatorSuppliedText(
          configPath,
        )} changes that, so nothing was changed.`;
  const message = messageWithOperatorText`${refused} ${unchanged} Ask your partner to correct this and send a new invitation.`;
  throw keepOperatorSuppliedText(new UsageError(message.text), message);
}

/**
 * Refuse an invitation whose terms the kept configuration's runs would meet
 * as a terms change: {@link termsDifferencesTheRunRefuses} of the
 * configuration's own terms against the inviter's, the partner's
 * `deduplicate` held to the one the configuration records.
 *
 * @throws {UsageError} naming each difference.
 */
export function refuseTermsTheRunWouldNotTake(
  token: InvitationToken,
  kept: ExchangeSpec,
  configPath: string,
): void {
  const differences = termsDifferencesTheRunRefuses(
    kept.linkageTerms,
    token.linkageTerms,
    kept.expectedPartnerDeduplicate,
  );
  if (differences.length === 0) return;
  const message = messageWithOperatorText`this invitation's terms differ from the configuration at ${operatorSuppliedText(
    configPath,
  )}, so it is not taken into that configuration: ${differences.join("; ")}. ${NEW_EXCHANGE_STEPS}`;
  throw keepOperatorSuppliedText(new UsageError(message.text), message);
}

/** A connection setting the invitation names differently from the kept
 * configuration, which keeps its own. */
export interface KeptSettingDifference {
  setting: "sftpServer" | "folder" | "sftpRelay" | "coordinationServer";
  /** What the invitation names, its own text. */
  invitation: string;
  /** What the configuration holds, its own text. */
  kept: string;
}

const DEFAULT_SFTP_PORT = 22;

function hostAndPort(host: string, port: number | undefined): string {
  return port === undefined ? host : `${host}:${port}`;
}

function foldersOf(server: {
  path?: string;
  inboundPath?: string;
  outboundPath?: string;
}): string {
  if (server.inboundPath !== undefined || server.outboundPath !== undefined)
    return (
      `read from ${server.inboundPath ?? "(none)"}, ` +
      `write to ${server.outboundPath ?? "(none)"}`
    );
  return server.path ?? "(none)";
}

/**
 * The settings `endpoint` names differently from `kept`, in the order the
 * confirmation lists them. An SFTP connection compares its server, its
 * folder or folder pair (the invitation's pair as this party reads it), and
 * its `sftp_relay`; a WebRTC one its coordination server. A shared-folder
 * connection names this party's own paths, so its folders are not compared.
 */
export function keptSettingDifferences(
  kept: ConnectionConfig,
  endpoint: ConnectionEndpoint | undefined,
): KeptSettingDifference[] {
  if (endpoint === undefined) return [];
  const differences: KeptSettingDifference[] = [];
  if (kept.channel === "sftp" && endpoint.channel === "sftp") {
    const seeded = connectionFromEndpoint(endpoint).connection;
    if (seeded.channel !== "sftp") return [];
    const { server } = kept;
    if (
      server.host.toLowerCase() !== endpoint.host.toLowerCase() ||
      (server.port ?? DEFAULT_SFTP_PORT) !==
        (endpoint.port ?? DEFAULT_SFTP_PORT)
    )
      differences.push({
        setting: "sftpServer",
        invitation: hostAndPort(endpoint.host, endpoint.port),
        kept: hostAndPort(server.host, server.port),
      });
    if (
      server.path !== seeded.server.path ||
      server.inboundPath !== seeded.server.inboundPath ||
      server.outboundPath !== seeded.server.outboundPath
    )
      differences.push({
        setting: "folder",
        invitation: foldersOf(seeded.server),
        kept: foldersOf(server),
      });
    if (endpoint.relayUrl !== undefined && endpoint.relayUrl !== kept.sftpRelay)
      differences.push({
        setting: "sftpRelay",
        invitation: endpoint.relayUrl,
        kept: kept.sftpRelay ?? "(none)",
      });
  }
  if (kept.channel === "webrtc" && endpoint.channel === "webrtc") {
    const { server } = kept;
    if (
      server.host.toLowerCase() !== endpoint.host.toLowerCase() ||
      server.port !== endpoint.port ||
      server.path !== endpoint.path
    )
      differences.push({
        setting: "coordinationServer",
        invitation:
          hostAndPort(endpoint.host, endpoint.port) + (endpoint.path ?? ""),
        kept: hostAndPort(server.host, server.port) + (server.path ?? ""),
      });
  }
  return differences;
}

/**
 * The `expires` a taken secret is held to: the earlier of the invitation's
 * and the bound `tokenMaxAgeDays` stamps from `now`, either where only one
 * is set, and none where neither is.
 *
 * @throws {UsageError} where `tokenMaxAgeDays` stamps an expiry outside the
 *   representable range.
 */
export function takenSecretExpires(
  invitationExpires: string | undefined,
  tokenMaxAgeDays: number | undefined,
  now: number,
): string | undefined {
  let policyExpires: string | undefined;
  if (tokenMaxAgeDays !== undefined)
    try {
      policyExpires = rotatedKeyExpires(tokenMaxAgeDays, now);
    } catch (err) {
      if (err instanceof RangeError)
        throw new UsageError(`token_max_age_days: ${err.message}`);
      throw err;
    }
  if (invitationExpires === undefined) return policyExpires;
  if (policyExpires === undefined) return invitationExpires;
  return Date.parse(policyExpires) < Date.parse(invitationExpires)
    ? policyExpires
    : invitationExpires;
}

/**
 * The key a take stores over `current`: the invitation's secret and
 * `expires`, the verifier recording that invitation, and the rotation
 * history with the verifier of the secret it retires added at its newest
 * end, then pruned. Nothing else of `current` is kept: a previous secret, a
 * rotation-in-flight marker, a pending relay registration and the earlier
 * invitation's verifier all concern the secret it replaces.
 */
export async function takenKeyContents(params: {
  current: KeyFile;
  sharedSecret: string;
  expires: string | undefined;
  now: number;
}): Promise<KeyFile> {
  const { current, sharedSecret, expires, now } = params;
  const rotationHistory = pruneRotationHistory(
    [
      {
        verifier: await deriveHistoryVerifier(current.sharedSecret),
        ...(current.expires !== undefined && { expires: current.expires }),
      },
      ...(current.rotationHistory ?? []),
    ],
    now,
    (value) => new Date(value).getTime(),
  );
  return {
    sharedSecret,
    ...(expires !== undefined && { expires }),
    ...(rotationHistory.length > 0 && { rotationHistory }),
    invitationVerifier: await deriveHistoryVerifier(sharedSecret),
  };
}

/** A `connection.options` setting of retain mode, as the file spells it. */
export type RetainModeSetting =
  "retain_files" | "lockless_rendezvous" | "timestamp_in_filename";

const RETAIN_MODE_SETTINGS = [
  ["retain_files", "retainFiles"],
  ["lockless_rendezvous", "locklessRendezvous"],
  ["timestamp_in_filename", "timestampInFilename"],
] as const;

/**
 * The retain-mode settings a take writes `true` into `kept`, a shared-folder
 * or SFTP connection, where `inviterKeepsFiles`: each one the connection does
 * not already set `true`, which is what a fresh acceptance of the same
 * invitation writes (`withInvitationRetainMode`). None otherwise: a take
 * never turns retain mode off.
 */
export function retainModeSettingsTaken(
  kept: ConnectionConfig,
  inviterKeepsFiles: boolean,
): RetainModeSetting[] {
  if (!inviterKeepsFiles || kept.channel === "webrtc") return [];
  return RETAIN_MODE_SETTINGS.filter(
    ([, key]) => kept.options?.[key] !== true,
  ).map(([setting]) => setting);
}

/** What becomes of `connection.invitation_relay` on a take, where it
 * changes. */
export type InvitationRelayChange = "set" | "removed";

/**
 * Whether taking an invitation naming `relay` changes the
 * `connection.invitation_relay` of `kept`: only a WebRTC connection holds
 * one.
 */
export function invitationRelayChange(
  kept: ConnectionConfig,
  relay: RelayLocator | undefined,
): InvitationRelayChange | undefined {
  if (kept.channel !== "webrtc") return undefined;
  if (relay === undefined)
    return kept.invitationRelay === undefined ? undefined : "removed";
  return isDeepStrictEqual(kept.invitationRelay, relay) ? undefined : "set";
}

/** Everything a take writes, settled before the confirmation names it. */
export interface KeptConfigurationTake {
  kept: KeptKey;
  /** The key stored over the kept one. */
  next: KeyFile;
  keptSettings: ReadonlyArray<KeptSettingDifference>;
  /** The `expected_partner_deduplicate` written where the configuration
   * records none. */
  recordsPartnerDeduplicate?: boolean;
  /** The partner signing fingerprint written where the configuration pins
   * none. */
  setsPin?: string;
  relayChange?: InvitationRelayChange;
  /** The `connection.options` retain-mode settings written `true`, where the
   * inviter keeps the exchange files and the configuration does not set
   * them. */
  retainModeSettings?: ReadonlyArray<RetainModeSetting>;
}

/**
 * Write a take: `writeRecords`, the configuration's own record writes, then
 * the key, through `saveKey`, once the store is found to hold the secret the
 * take was read against. Where any step fails, the configuration is written
 * back as it was read before the first write, so a take that fails leaves
 * neither the configuration nor the key changed; where that write back also
 * fails, `onRestoreFailure` is told before the first error propagates.
 *
 * @throws {UsageError} where the stored secret changed since it was read,
 *   writing nothing.
 */
export async function writeKeptConfigurationTake(params: {
  configPath: string;
  take: KeptConfigurationTake;
  writeRecords: () => void;
  saveKey: (store: KeyStore, next: KeyFile) => Promise<void>;
  onRestoreFailure: (err: unknown) => void;
}): Promise<void> {
  const { configPath, take, writeRecords, saveKey, onRestoreFailure } = params;
  const { store, current } = take.kept;
  const stored = await store.load({ warnOnPermissive: false });
  if (stored?.sharedSecret !== current.sharedSecret) {
    const message = messageWithOperatorText`${operatorSuppliedText(
      store.location,
    )} changed after this acceptance read it, so nothing was changed. Make sure no exchange is running from this configuration, then accept the invitation again.`;
    throw keepOperatorSuppliedText(new UsageError(message.text), message);
  }
  const original = fs.readFileSync(configPath, "utf8");
  try {
    writeRecords();
    await saveKey(store, take.next);
  } catch (err) {
    try {
      if (fs.readFileSync(configPath, "utf8") !== original)
        writeFileInPlace(configPath, original);
    } catch (restoreErr) {
      onRestoreFailure(restoreErr);
    }
    throw err;
  }
}
