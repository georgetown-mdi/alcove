/**
 * The changes an import makes to a saved exchange record: completing a
 * configuration-only record, and replacing a saved copy.
 */

import { defaultRelayBuild } from "@utils/clientConfig";

import { MAX_RELAY_URLS, namesARelay } from "../transport/ownRelaySetting";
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
import { defaultRelayUrlsLeftOut } from "./managedDefaultRelayExport";

import type {
  DefaultRelayBuild,
  DefaultRelaySetting,
} from "@utils/clientConfig";
import type {
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "./managedExchangeRecord";
import type { ConnectionConfig } from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { OwnRelay } from "../transport/ownRelaySetting";

/** `imported`, a webrtc connection, with the stored allowed relays, an empty
 * list included, where it states none. */
function connectionKeepingAllowedRelays(
  stored: ConnectionConfig,
  imported: ConnectionConfig,
): ConnectionConfig {
  if (
    stored.channel !== "webrtc" ||
    imported.channel !== "webrtc" ||
    stored.allowedRelays === undefined ||
    imported.allowedRelays !== undefined
  )
    return imported;
  return { ...imported, allowedRelays: stored.allowedRelays };
}

/** The `signing` block of `imported`, with the partner certificate fingerprint
 * `stored` pins where it states none. A block that is absent, and so signs
 * nothing, becomes the `none` one that signing off leaves beside a pin. */
function signingKeepingPartnerPin(
  stored: ExchangeSpec["signing"],
  imported: ExchangeSpec["signing"],
): ExchangeSpec["signing"] {
  const partnerFingerprint = stored?.partnerFingerprint;
  if (
    partnerFingerprint === undefined ||
    imported?.partnerFingerprint !== undefined
  )
    return imported;
  return { ...(imported ?? { mode: "none" }), partnerFingerprint };
}

/**
 * The document an import lays over a stored one: the imported document, keeping
 * the stored `payload.receive`, `connection.allowed_relays`, an empty list
 * included, and `signing.partner_fingerprint`, where the import leaves each
 * unset. An unset one limits nothing: the next run would take whatever columns
 * the partner sends, use every relay it lists, or trust whatever certificate
 * the partner presents.
 */
function importedDocumentKeepingLimits(
  stored: ExchangeSpec,
  imported: ExchangeSpec,
): ExchangeSpec {
  const connection = connectionKeepingAllowedRelays(
    stored.connection,
    imported.connection,
  );
  const signing = signingKeepingPartnerPin(stored.signing, imported.signing);
  const kept = {
    ...imported,
    connection,
    ...(signing !== undefined && { signing }),
  };
  const receive = stored.linkageTerms.payload?.receive;
  const terms = imported.linkageTerms;
  if (receive === undefined || terms.payload?.receive !== undefined)
    return kept;
  return {
    ...kept,
    linkageTerms: { ...terms, payload: { ...terms.payload, receive } },
  };
}

/**
 * Complete a configuration-only record with a record read from a command-line
 * `alcove.yaml` and its `.alcove.key`, producing a validated new record: the
 * document, `side`, max-age policy, key pair, signing identity, relay
 * registrar, own relays, pending registration, rotation history, and SFTP
 * relay come from the pair, an absent policy clearing the stored one.
 * The `id`, label, and standing condition stay as stored, as do a
 * `payload.receive`, allowed relays, and a partner certificate fingerprint the
 * pair's document leaves unset. A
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
    exchangeFile: importedDocumentKeepingLimits(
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

/** `imported`, the pair's TURN urls, with `defaultTurnUrl` at its place in
 * `stored` where `stored` holds it and the pair does not, unless `imported`
 * already holds {@link MAX_RELAY_URLS}. */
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

/** `relay` less every url of this build's default relay that the export
 * writes, those not in `leftOut`: a pair naming none of them had it deleted
 * from the file. */
function withoutExportedDefaultUrls(
  relay: OwnRelay,
  leftOut: { turn?: string; websocket?: string },
  offered: DefaultRelaySetting | undefined,
): OwnRelay {
  if (offered === undefined) return relay;
  const { websocket, ...rest } = relay;
  const websocketExported =
    websocket === offered.websocketUrl && websocket !== leftOut.websocket;
  return {
    ...rest,
    turn: relay.turn.filter(
      (url) => url !== offered.turnUrl || url === leftOut.turn,
    ),
    stun: relay.stun.filter((url) => url !== offered.stunUrl),
    ...(websocket !== undefined && !websocketExported && { websocket }),
  };
}

const NO_RELAY_NAMED: OwnRelay = { turn: [], stun: [] };

/** The own relays a pair import leaves `stored`: the pair's TURN servers (its
 * TURN urls and a provider's TURN key), its STUN urls, and its WebSocket relay
 * each take the place of the stored ones, which stay where the pair names
 * none of that kind. A url of this build's default relay stays only where the
 * export of `stored` leaves it out of the file
 * ({@link defaultRelayUrlsLeftOut}), its TURN url also beside the pair's
 * ({@link keepingDefaultTurnUrl}). */
function ownRelayAfterPairImport(
  stored: ManagedExchangeRecord,
  imported: OwnRelay | undefined,
  build: () => DefaultRelayBuild,
): OwnRelay | undefined {
  const { connection } = stored.exchangeFile;
  if (stored.ownRelay === undefined || connection.channel !== "webrtc")
    return imported;
  const leftOut = defaultRelayUrlsLeftOut(stored, connection, build);
  const kept = withoutExportedDefaultUrls(
    stored.ownRelay,
    leftOut,
    defaultRelayOffered(build),
  );
  const named = imported ?? NO_RELAY_NAMED;
  const { provider, turn } =
    named.turn.length > 0 || named.provider !== undefined ? named : kept;
  const stun = named.stun.length > 0 ? named.stun : kept.stun;
  const websocket = named.websocket ?? kept.websocket;
  const relay: OwnRelay = {
    turn: keepingDefaultTurnUrl(kept.turn, turn, leftOut.turn),
    stun,
    ...(websocket !== undefined && { websocket }),
    ...(provider !== undefined && { provider }),
  };
  return namesARelay(relay) ? relay : undefined;
}

/**
 * The record an import replaces `stored` with, keeping `stored`'s entry
 * (docs/spec/MANAGED_EXCHANGE_CUSTODY.md, "Replacing a saved copy"):
 *
 * - From the import: the document, `side`, secret, `expires`, max-age policy,
 *   relay registration, rotation history, signing identity, and SFTP relay,
 *   each absent where the import states none, and from a backup also its
 *   schedule, its own relays, and its use of this site's relay server.
 * - From `stored`: a `payload.receive`, allowed relays, and a partner
 *   certificate fingerprint the imported document leaves unset,
 *   and the `id`, label, working-folder grant, held app update,
 *   and default relay refusal, and from a pair
 *   import also the schedule and the use of this site's relay server, which a
 *   pair has no field for.
 * - Merged: `lastRun` is the newer of the two, and the run list holds both
 *   copies' entries, newest first. A pair import's own relays are the
 *   pair's, with `stored`'s of each kind the pair names none of, less the
 *   urls of `build`'s default relay that `stored`'s export writes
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
      : sameChannel
        ? ownRelayAfterPairImport(stored, imported.ownRelay, build)
        : imported.ownRelay;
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
    exchangeFile: importedDocumentKeepingLimits(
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

/** A kind of relay address an exchange's own relays name; a provider's TURN
 * key counts as TURN. */
export type OwnRelayKind = "turn" | "stun" | "websocket";

/** What a landed import kept from the stored record because its files state
 * none this app can use. */
export interface ManagedKeptFromStored {
  /** The kinds of own relay kept. */
  relayKinds: Array<OwnRelayKind>;
  /** The partner certificate fingerprint kept. */
  partnerFingerprint?: string;
}

function ownRelayKinds(relay: OwnRelay | undefined): Array<OwnRelayKind> {
  if (relay === undefined) return [];
  return [
    ...(relay.turn.length > 0 || relay.provider !== undefined
      ? (["turn"] as const)
      : []),
    ...(relay.stun.length > 0 ? (["stun"] as const) : []),
    ...(relay.websocket !== undefined ? (["websocket"] as const) : []),
  ];
}

/** What `landed`, the record an import of `imported` left, holds that
 * `imported` does not state; undefined where that is nothing, as on a fresh
 * install. */
export function managedKeptFromStored(
  imported: ManagedExchangeRecord,
  landed: ManagedExchangeRecord,
): ManagedKeptFromStored | undefined {
  const named = ownRelayKinds(imported.ownRelay);
  const relayKinds = ownRelayKinds(landed.ownRelay).filter(
    (kind) => !named.includes(kind),
  );
  const partnerFingerprint =
    imported.exchangeFile.signing?.partnerFingerprint === undefined
      ? landed.exchangeFile.signing?.partnerFingerprint
      : undefined;
  if (relayKinds.length === 0 && partnerFingerprint === undefined)
    return undefined;
  return {
    relayKinds,
    ...(partnerFingerprint !== undefined && { partnerFingerprint }),
  };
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
