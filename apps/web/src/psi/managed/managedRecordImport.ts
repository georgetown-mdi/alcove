/**
 * The changes an import makes to a saved exchange record: completing a
 * configuration-only record, and replacing a saved copy.
 */

import { defaultRelayBuild } from "@utils/clientConfig";

import { MAX_RELAY_URLS } from "../transport/ownRelaySetting";
import { defaultRelayOffered } from "../transport/defaultRelay";

import {
  NO_DEFAULT_RELAY_REFUSAL,
  lastRunSchema,
  parseManagedExchangeRecord,
  parseStoredInstant,
  runnableManagedExchangeOrRefuse,
  setOrDelete,
  withoutUndefinedValues,
} from "./managedExchangeRecord";
import {
  boundedRecentRuns,
  raisedStandingCondition,
  recentRunsOf,
} from "./managedRecordLastRun";

import type {
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "./managedExchangeRecord";
import type { DefaultRelayBuild } from "@utils/clientConfig";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type { OwnRelay } from "../transport/ownRelaySetting";

/**
 * The document an import lays over a stored one: the imported document, keeping
 * the stored `payload.receive`, an empty list included, where the import leaves
 * it unset. An unset list would let the next run take whatever columns the
 * partner sends.
 */
function importedDocumentKeepingReceive(
  stored: ExchangeSpec,
  imported: ExchangeSpec,
): ExchangeSpec {
  const receive = stored.linkageTerms.payload?.receive;
  const terms = imported.linkageTerms;
  if (receive === undefined || terms.payload?.receive !== undefined)
    return imported;
  return {
    ...imported,
    linkageTerms: { ...terms, payload: { ...terms.payload, receive } },
  };
}

/**
 * Complete a configuration-only record with a record read from a command-line
 * `alcove.yaml` and its `.alcove.key`, producing a validated new record: the
 * document, `side`, max-age policy, key pair, signing identity, relay
 * registrar, own relays, pending registration, rotation history, and SFTP
 * relay come from the pair, an absent policy clearing the stored one.
 * The `id`, label, and standing condition stay as stored, as does a
 * `payload.receive` the pair's document leaves unset. A
 * configuration-only record holds no schedule, run bookkeeping, rotation
 * marker, registrar, or folder grant, so the result holds only what the pair
 * states of those. The inputs are not mutated.
 *
 * @throws {Error} if `stored` holds a shared secret.
 * @throws {ZodError} if the result is not a valid record.
 */
export function applyManagedExchangeCommandLinePair(
  stored: ManagedExchangeRecord,
  imported: RunnableManagedExchangeRecord,
): RunnableManagedExchangeRecord {
  if (stored.sharedSecret !== undefined)
    throw new Error(
      "a command-line pair completes only a record that holds a configuration only",
    );
  const next: ManagedExchangeRecord = {
    ...stored,
    exchangeFile: importedDocumentKeepingReceive(
      stored.exchangeFile,
      imported.exchangeFile,
    ),
    side: imported.side,
    sharedSecret: imported.sharedSecret,
    signingIdentity: imported.signingIdentity,
  };
  if (imported.expires !== undefined) next.expires = imported.expires;
  setOrDelete(next, "tokenMaxAgeDays", imported.tokenMaxAgeDays ?? null);
  if (imported.relayRegistrar !== undefined)
    next.relayRegistrar = imported.relayRegistrar;
  if (imported.relayRegistrationPendingSince !== undefined)
    next.relayRegistrationPendingSince = imported.relayRegistrationPendingSince;
  if (imported.rotationHistory !== undefined)
    next.rotationHistory = imported.rotationHistory;
  if (imported.ownRelay !== undefined) next.ownRelay = imported.ownRelay;
  if (imported.sftpRelayUrl !== undefined)
    next.sftpRelayUrl = imported.sftpRelayUrl;
  return runnableManagedExchangeOrRefuse(parseManagedExchangeRecord(next));
}

/** Which import a record came from: the app's backup file, or a command-line
 * `alcove.yaml` with its `.alcove.key`. */
export type ManagedImportSource = "backup" | "command-line";

/** `imported`, the pair's TURN urls, with this build's default TURN url at
 * its place in `stored` where `stored` holds it and the pair does not, unless
 * `imported` already holds {@link MAX_RELAY_URLS}. */
function keepingDefaultTurnUrl(
  stored: ReadonlyArray<string>,
  imported: ReadonlyArray<string>,
  defaultTurnUrl: string | undefined,
): ReadonlyArray<string> {
  if (defaultTurnUrl === undefined || imported.length >= MAX_RELAY_URLS)
    return imported;
  const at = stored.indexOf(defaultTurnUrl);
  if (at === -1 || imported.includes(defaultTurnUrl)) return imported;
  return [...imported.slice(0, at), defaultTurnUrl, ...imported.slice(at)];
}

/** The own relays a pair import leaves: the pair's TURN servers (its TURN
 * urls and a provider's TURN key), its STUN urls, and its WebSocket relay
 * each take the place of the stored ones, which stay where the pair names
 * none of that kind. This build's default TURN url, which the export can
 * leave out of the file, stays too ({@link keepingDefaultTurnUrl}). */
function ownRelayAfterPairImport(
  stored: OwnRelay | undefined,
  imported: OwnRelay | undefined,
  build: () => DefaultRelayBuild,
): OwnRelay | undefined {
  if (imported === undefined || stored === undefined) return imported ?? stored;
  const turnServers =
    imported.turn.length > 0 || imported.provider !== undefined
      ? imported
      : stored;
  const websocket = imported.websocket ?? stored.websocket;
  return {
    turn: keepingDefaultTurnUrl(
      stored.turn,
      turnServers.turn,
      defaultRelayOffered(build)?.turnUrl,
    ),
    stun: imported.stun.length > 0 ? imported.stun : stored.stun,
    ...(websocket !== undefined && { websocket }),
    ...(turnServers.provider !== undefined && {
      provider: turnServers.provider,
    }),
  };
}

/**
 * The record an import replaces `stored` with, keeping `stored`'s entry
 * (docs/spec/MANAGED_EXCHANGE_CUSTODY.md, "Replacing a saved copy"):
 *
 * - From the import: the document, `side`, secret, `expires`, max-age policy,
 *   relay registration, rotation history, signing identity, and SFTP relay,
 *   each absent where the import states none, and from a backup also its
 *   schedule, its own relays, and its use of this site's relay server.
 * - From `stored`: a `payload.receive` the imported document leaves unset,
 *   and the `id`, label, working-folder grant, held app update,
 *   and default relay refusal, and from a pair
 *   import also the schedule and the use of this site's relay server, which a
 *   pair has no field for.
 * - Merged: `lastRun` is the newer of the two, and the run list holds both
 *   copies' entries, newest first. A pair import's own relays are the
 *   pair's, with `stored`'s of each kind the pair names none of, and `build`'s
 *   default TURN url where `stored` holds it
 *   ({@link ownRelayAfterPairImport}).
 * - Across a channel change: a pair on another channel than `stored`'s keeps
 *   none of `stored`'s own relays, use of this site's relay server, or
 *   default relay refusal, which belong to webrtc only. Every other field the record holds on
 *   one channel only (`relayRegistrar`, `sftpRelayUrl`) comes from the
 *   import alone.
 * - The standing condition: `stored`'s where one stands, so the replace clears
 *   none, else the import's.
 *
 * The rotation-in-flight marker is dropped: it belongs to the replaced
 * secret's key exchange. The inputs are not mutated.
 *
 * @throws {ZodError} if the result is not a valid record.
 */
export function applyManagedExchangeImportReplace(
  stored: ManagedExchangeRecord,
  imported: RunnableManagedExchangeRecord,
  source: ManagedImportSource,
  build: () => DefaultRelayBuild = defaultRelayBuild,
): RunnableManagedExchangeRecord {
  const schedule = source === "backup" ? imported.schedule : stored.schedule;
  const sameChannel =
    stored.exchangeFile.connection.channel ===
    imported.exchangeFile.connection.channel;
  const ownRelay =
    source === "backup"
      ? imported.ownRelay
      : ownRelayAfterPairImport(
          sameChannel ? stored.ownRelay : undefined,
          imported.ownRelay,
          build,
        );
  const defaultRelayOn =
    source === "backup" || !sameChannel
      ? imported.defaultRelayOn
      : stored.defaultRelayOn;
  const lastRun = newerLastRun(stored.lastRun, imported.lastRun);
  const recentRuns = mergedRecentRuns(stored, imported);
  const next: ManagedExchangeRecord = {
    schemaVersion: stored.schemaVersion,
    id: stored.id,
    label: stored.label,
    exchangeFile: importedDocumentKeepingReceive(
      stored.exchangeFile,
      imported.exchangeFile,
    ),
    side: imported.side,
    sharedSecret: imported.sharedSecret,
    standingCondition:
      raisedStandingCondition(stored) ?? imported.standingCondition,
    heldAppUpdate: stored.heldAppUpdate,
    defaultRelayRefusal: sameChannel
      ? stored.defaultRelayRefusal
      : NO_DEFAULT_RELAY_REFUSAL,
    signingIdentity: imported.signingIdentity,
    ...withoutUndefinedValues({
      workingDirectoryHandle: stored.workingDirectoryHandle,
      expires: imported.expires,
      tokenMaxAgeDays: imported.tokenMaxAgeDays,
      schedule,
      lastRun,
      relayRegistrar: imported.relayRegistrar,
      relayRegistrationPendingSince: imported.relayRegistrationPendingSince,
      relayRegistrationPendingReason: imported.relayRegistrationPendingReason,
      rotationHistory: imported.rotationHistory,
      ownRelay,
      defaultRelayOn,
      sftpRelayUrl: imported.sftpRelayUrl,
    }),
    ...(recentRuns.length > 0 ? { recentRuns } : {}),
  };
  return runnableManagedExchangeOrRefuse(parseManagedExchangeRecord(next));
}

/** The later of two `lastRun` entries by parsed instant, `stored` on a tie. */
function newerLastRun(
  stored: ManagedExchangeLastRun | undefined,
  imported: ManagedExchangeLastRun | undefined,
): ManagedExchangeLastRun | undefined {
  if (stored === undefined) return imported;
  if (imported === undefined) return stored;
  return parseStoredInstant(imported.at) > parseStoredInstant(stored.at)
    ? imported
    : stored;
}

/** Both records' run lists in one, newest first, an entry the two share kept
 * once, cut to the bound by {@link boundedRecentRuns}. An entry the schema
 * refuses is left out, as {@link withRecordedRun} leaves it out. */
function mergedRecentRuns(
  stored: ManagedExchangeRecord,
  imported: ManagedExchangeRecord,
): Array<ManagedExchangeLastRun> {
  const merged: Array<ManagedExchangeLastRun> = [];
  const seen = new Set<string>();
  for (const run of [...recentRunsOf(stored), ...recentRunsOf(imported)]) {
    const parsed = lastRunSchema.safeParse(run);
    if (!parsed.success) continue;
    const key = JSON.stringify(parsed.data);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(parsed.data);
  }
  return boundedRecentRuns(
    merged.sort((a, b) => parseStoredInstant(b.at) - parseStoredInstant(a.at)),
  );
}
