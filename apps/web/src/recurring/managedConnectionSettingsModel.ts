/**
 * The pure half of an exchange's Connection settings: the coordination
 * server its runs and re-invites use, shown as a `ws://` or `wss://` address,
 * and its own relays, shown one url per line, read back into the edits
 * {@link ManagedExchangeLocalEdits} takes. A new invitation's and an accepted
 * one's settings read the same way.
 */

import {
  OWN_SIGNALING_PATH,
  ownSignalingAddress,
  refusedSignalingEndpointField,
  resolveInviterSignalingAddress,
} from "@psi/transport/signalingAddress";
import {
  RELAY_URL_FIELD_LABELS,
  parseRelayUrlLines,
  parseWebSocketRelayUrl,
} from "@psi/transport/ownRelaySetting";
import {
  coordinationServerFormMessage,
  parseCoordinationServerUrl,
} from "@psi/transport/coordinationServerSetting";
import {
  runNeedsTurnToken,
  turnProviderTokenProblem,
} from "@psi/transport/providerTurn";
import { TurnProviderKeyIdSchema } from "@alcove/connection-settings/connection";

import type {
  ManagedExchangeRecord,
  ManagedRelayUrlHold,
  StoredRelayUrlPosition,
} from "@psi/managed/managedExchangeRecord";
import type {
  OwnRelay,
  OwnRelayProvider,
  RelayUrlLines,
} from "@psi/transport/ownRelaySetting";
import type { ManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";
import type { SignalingAddress } from "@psi/transport/signalingAddress";

/** What the operator typed in the Connection settings fields. */
export interface ConnectionSettingsText {
  server: string;
  turn: string;
  stun: string;
  websocket: string;
  defaultRelayOn: boolean;
}

/** The field errors of {@link ConnectionSettingsText}, each absent where its
 * field can be saved. */
export interface ConnectionSettingsErrors {
  server?: string;
  turn?: string;
  stun?: string;
  websocket?: string;
}

/**
 * The address of the coordination server `record` names, as a page served
 * with `pageProtocol` dials it, or blank where it names none. A port the
 * scheme uses by default is left out.
 */
export function signalingServerText(
  record: Pick<ManagedExchangeRecord, "exchangeFile">,
  pageProtocol: string,
): string {
  const connection = record.exchangeFile.connection;
  if (connection.channel !== "webrtc") return "";
  return addressText(connection.server, pageProtocol);
}

/** The address of this site's own coordination server, as
 * {@link signalingServerText} shows it: what a new invitation's
 * Coordination server field starts from. Browser only. */
export function siteSignalingServerText(pageProtocol: string): string {
  return addressText(ownSignalingAddress(), pageProtocol);
}

function addressText(
  { host, port, path }: { host: string; port?: number; path?: string },
  pageProtocol: string,
): string {
  const secure = pageProtocol === "https:";
  const statedPort =
    port === undefined || port === (secure ? 443 : 80) ? "" : `:${port}`;
  return `${secure ? "wss" : "ws"}://${host}${statedPort}${path ?? OWN_SIGNALING_PATH}`;
}

/** The fields' starting text: what `record` holds. */
export function connectionSettingsTextFrom(
  record: Pick<
    ManagedExchangeRecord,
    "exchangeFile" | "ownRelay" | "defaultRelayOn"
  >,
  pageProtocol: string,
): ConnectionSettingsText {
  return {
    server: signalingServerText(record, pageProtocol),
    turn: record.ownRelay?.turn.join("\n") ?? "",
    stun: record.ownRelay?.stun.join("\n") ?? "",
    websocket: record.ownRelay?.websocket ?? "",
    defaultRelayOn: record.defaultRelayOn === true,
  };
}

/** What every message on held runs says is held, before its fix. */
export const HELD_RUNS =
  "This exchange does not run, on its schedule or from this page,";

function storedListProblem(position: StoredRelayUrlPosition): string {
  if ("pastLimit" in position)
    return `holds more than ${position.pastLimit} urls`;
  const where =
    position.url === undefined
      ? `entry ${position.entry}`
      : `url ${position.url} of entry ${position.entry}`;
  return `holds a url that is not valid: ${where}`;
}

/**
 * Why a saved exchange's runs are held, from `hold`
 * (`managedRelayUrlHold`): the setting and the place in it of the url, and
 * the fix for that setting. A url of the exchange's own relay names its
 * Connection settings field and line and the refusal a save of that field
 * shows; one of a list the exchange was set up with, or of its partner's
 * invitation, names the list, since only a new setup or a new invitation
 * replaces it.
 */
export function relayUrlHoldMessage(hold: ManagedRelayUrlHold): string {
  const list = `${hold.kind.toUpperCase()} server list`;
  switch (hold.setting) {
    case "own-relay": {
      const field = RELAY_URL_FIELD_LABELS[hold.kind];
      const where =
        hold.problem.line === undefined
          ? field
          : `Line ${hold.problem.line} of ${field}`;
      return (
        `${where} under Connection settings: ${hold.problem.message}. ` +
        `${HELD_RUNS} until you correct it there and save.`
      );
    }
    case "exchange-file":
      return (
        `The ${list} this exchange was set up with ` +
        `${storedListProblem(hold.position)}. ${HELD_RUNS} until you set up ` +
        "this exchange again."
      );
    case "invitation-relay":
      return (
        `The ${list} in your partner's invitation ` +
        `${storedListProblem(hold.position)}. ${HELD_RUNS} until your ` +
        "partner invites you again and you accept the new invitation."
      );
  }
}

/**
 * The relay field errors a save of `record`'s stored settings would show,
 * so a field holding a url the settings refuse shows why as the page opens;
 * none where both lists read.
 */
export function storedRelayFieldErrors(
  record: Pick<ManagedExchangeRecord, "ownRelay">,
): ConnectionSettingsErrors {
  const errors: ConnectionSettingsErrors = {};
  for (const kind of ["turn", "stun"] as const) {
    const error = linesError(
      parseRelayUrlLines(record.ownRelay?.[kind].join("\n") ?? "", kind),
    );
    if (error !== undefined) errors[kind] = error;
  }
  return errors;
}

function linesError(lines: RelayUrlLines): string | undefined {
  if (lines.ok) return undefined;
  return lines.problems
    .map((problem) =>
      problem.line === undefined
        ? problem.message
        : `Line ${problem.line}: ${problem.message}`,
    )
    .join("; ");
}

/** What {@link connectionSettingsEdits} made of the typed text. */
export type ConnectionSettingsRead =
  | { ok: true; edits: ManagedExchangeLocalEdits }
  | { ok: false; errors: ConnectionSettingsErrors };

/**
 * The edits `text` asks for, or the error of each field it cannot save. The
 * server is written only where its text changed from `saved`, so an
 * untouched server keeps the port and path the record states. Relay fields
 * naming no url drop the exchange's own relays.
 */
export function connectionSettingsEdits(
  text: ConnectionSettingsText,
  saved: string,
  pageProtocol: string,
): ConnectionSettingsRead {
  const errors: ConnectionSettingsErrors = {};
  let signalingServer: ManagedExchangeLocalEdits["signalingServer"];
  if (text.server.trim() !== saved) {
    const entry = parseCoordinationServerUrl(text.server, pageProtocol);
    if (!entry.ok) errors.server = entry.message;
    else if (entry.url === undefined)
      errors.server = coordinationServerFormMessage(pageProtocol);
    else {
      const address = resolveInviterSignalingAddress(
        entry.url,
        ownSignalingAddress,
      );
      if (refusedSignalingEndpointField(address) !== undefined)
        errors.server = coordinationServerFormMessage(pageProtocol);
      else
        signalingServer = {
          host: address.host,
          ...(address.port !== undefined ? { port: address.port } : {}),
          path: address.path,
        };
    }
  }
  const turn = parseRelayUrlLines(text.turn, "turn");
  const stun = parseRelayUrlLines(text.stun, "stun");
  const websocket = parseWebSocketRelayUrl(text.websocket);
  const turnError = linesError(turn);
  const stunError = linesError(stun);
  if (turnError !== undefined) errors.turn = turnError;
  if (stunError !== undefined) errors.stun = stunError;
  if (!websocket.ok) errors.websocket = websocket.message;
  if (!turn.ok || !stun.ok || !websocket.ok || Object.keys(errors).length > 0)
    return { ok: false, errors };
  const named =
    turn.urls.length + stun.urls.length > 0 || websocket.url !== undefined;
  return {
    ok: true,
    edits: {
      ...(signalingServer !== undefined ? { signalingServer } : {}),
      ownRelay: named
        ? {
            turn: turn.urls,
            stun: stun.urls,
            ...(websocket.url !== undefined
              ? { websocket: websocket.url }
              : {}),
          }
        : null,
      defaultRelayOn: text.defaultRelayOn,
    },
  };
}

/**
 * What a save of the connection settings writes over `stored`, the record as
 * the save writes: of `entered`, what the fields read as, only what differs
 * from `seed`, the record they were typed over. Each part of the exchange's
 * own relay still as `seed` holds it takes `stored`'s value. An entered TURN
 * key token belongs to the entered key id, so that id is written with it.
 */
export function connectionSettingsEditsOver(
  entered: ManagedExchangeLocalEdits,
  tokenEntered: boolean,
  seed: Pick<ManagedExchangeRecord, "ownRelay" | "defaultRelayOn">,
  stored: Pick<ManagedExchangeRecord, "ownRelay">,
): ManagedExchangeLocalEdits {
  const typed = entered.ownRelay ?? undefined;
  function urls(kind: "turn" | "stun"): ReadonlyArray<string> {
    const read = typed?.[kind] ?? [];
    const unchanged =
      JSON.stringify(read) === JSON.stringify(seed.ownRelay?.[kind] ?? []);
    return unchanged ? (stored.ownRelay?.[kind] ?? []) : read;
  }
  const turn = urls("turn");
  const stun = urls("stun");
  const { websocket } =
    typed?.websocket === seed.ownRelay?.websocket
      ? (stored.ownRelay ?? {})
      : (typed ?? {});
  const { provider } =
    !tokenEntered && typed?.provider?.keyId === seed.ownRelay?.provider?.keyId
      ? (stored.ownRelay ?? {})
      : (typed ?? {});
  const named =
    turn.length + stun.length > 0 ||
    websocket !== undefined ||
    provider !== undefined;
  return {
    ...(entered.signalingServer !== undefined && {
      signalingServer: entered.signalingServer,
    }),
    ownRelay: named
      ? {
          turn,
          stun,
          ...(websocket !== undefined && { websocket }),
          ...(provider !== undefined && { provider }),
        }
      : null,
    ...(entered.defaultRelayOn !== (seed.defaultRelayOn === true) && {
      defaultRelayOn: entered.defaultRelayOn,
    }),
  };
}

/** The field errors of an exchange's Connection settings, its Cloudflare TURN
 * key's under `turnKey`, absent where both of that key's fields can be used. */
export interface ExchangeConnectionErrors extends ConnectionSettingsErrors {
  turnKey?: TurnProviderErrors;
}

/** What {@link exchangeConnectionRead} made of the typed text. */
export type ExchangeConnectionRead =
  | {
      ok: true;
      /** Absent where the server is this site's own. */
      signaling?: SignalingAddress;
      /** Names a TURN key by its id alone, never its token. */
      ownRelay?: OwnRelay;
      defaultRelayOn: boolean;
    }
  | { ok: false; errors: ExchangeConnectionErrors };

/** The Cloudflare TURN key fields before anything is typed. */
export const NO_TURN_KEY_TEXT: TurnProviderText = { keyId: "", token: "" };

/**
 * The settings `text` and `turnKey` name for an invitation this page creates
 * or accepts, or the error of each field it cannot use: the coordination
 * server where its text changed from `site`, this site's own address, the
 * exchange's own relay where its fields name a url or a TURN key, and its
 * switch. An accepted invitation's settings have no server field, so their
 * blank server and `site` agree. A key id needs its token, which the read
 * checks and leaves out of what it returns, unless `allowedRelays` keep the
 * run from minting with it.
 */
export function exchangeConnectionRead(
  text: ConnectionSettingsText,
  site: string,
  pageProtocol: string,
  turnKey: TurnProviderText = NO_TURN_KEY_TEXT,
  allowedRelays?: ReadonlyArray<string>,
): ExchangeConnectionRead {
  const read = connectionSettingsEdits(text, site, pageProtocol);
  const key = turnProviderRead(turnKey, undefined, allowedRelays);
  if (!read.ok || !key.ok)
    return {
      ok: false,
      errors: {
        ...(read.ok ? {} : read.errors),
        ...(key.ok ? {} : { turnKey: key.errors }),
      },
    };
  const { signalingServer, ownRelay } = withTurnProvider(
    read.edits,
    key.provider,
  );
  return {
    ok: true,
    ...(signalingServer !== undefined && {
      signaling: {
        ...signalingServer,
        path: signalingServer.path ?? OWN_SIGNALING_PATH,
        secure: pageProtocol === "https:",
      },
    }),
    ...(ownRelay !== undefined && ownRelay !== null && { ownRelay }),
    defaultRelayOn: text.defaultRelayOn,
  };
}

/** What the operator typed for an exchange's Cloudflare TURN key. The token
 * field starts blank: a saved token is never shown. */
export interface TurnProviderText {
  keyId: string;
  token: string;
}

/** The field errors of {@link TurnProviderText}. */
export interface TurnProviderErrors {
  keyId?: string;
  token?: string;
}

/** The fields' starting text: the key id `record` names, and no token. */
export function turnProviderTextFrom(
  record: Pick<ManagedExchangeRecord, "ownRelay">,
): TurnProviderText {
  return { keyId: record.ownRelay?.provider?.keyId ?? "", token: "" };
}

/** What {@link turnProviderRead} made of the typed text: the key to name,
 * absent to name none, and the token to save, absent to keep the saved one. */
export type TurnProviderRead =
  | { ok: true; provider?: OwnRelayProvider; token?: string }
  | { ok: false; errors: TurnProviderErrors };

/**
 * The Cloudflare TURN key `text` names, or the error of each field it cannot
 * save. A blank key id names none. A token is needed where the key id
 * differs from `saved`'s, since a token belongs to one key; with the same key
 * id, a blank token keeps the one saved. None is needed where `allowedRelays`
 * keep a run from minting with the key.
 */
export function turnProviderRead(
  text: TurnProviderText,
  saved: OwnRelayProvider | undefined,
  allowedRelays?: ReadonlyArray<string>,
): TurnProviderRead {
  const keyId = text.keyId.trim();
  const token = text.token.trim();
  const provider: OwnRelayProvider = { provider: "cloudflare", keyId };
  const errors: TurnProviderErrors = {};
  if (keyId === "") {
    if (token !== "") errors.keyId = "Enter the id of the TURN key.";
  } else if (!TurnProviderKeyIdSchema.safeParse(keyId).success)
    errors.keyId =
      "A TURN key id is 1 to 128 letters, digits, hyphens or underscores.";
  if (
    token !== "" ||
    (keyId !== "" &&
      keyId !== saved?.keyId &&
      runNeedsTurnToken({
        ownRelay: { provider },
        ...(allowedRelays !== undefined && { allowedRelays }),
      }))
  ) {
    const problem = turnProviderTokenProblem(token);
    if (problem !== undefined) errors.token = problem;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  if (keyId === "") return { ok: true };
  return {
    ok: true,
    provider,
    ...(token !== "" && { token }),
  };
}

/** `edits`, whose own relay names no provider, with that relay naming
 * `provider` where it is given. */
export function withTurnProvider(
  edits: ManagedExchangeLocalEdits,
  provider: OwnRelayProvider | undefined,
): ManagedExchangeLocalEdits {
  if (provider === undefined) return edits;
  return {
    ...edits,
    ownRelay: { ...(edits.ownRelay ?? { turn: [], stun: [] }), provider },
  };
}
