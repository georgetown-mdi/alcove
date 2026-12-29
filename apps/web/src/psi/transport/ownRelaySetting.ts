/**
 * An exchange's own relay: the TURN and STUN urls and the WebSocket relay url
 * a party sets for their side of a WebRTC exchange, in that exchange's
 * Connection settings. The urls follow the `connection.turn` /
 * `connection.stun` / `connection.websocket_relay` grammar. No credential is
 * kept: each run mints its own from the exchange's shared secret
 * (`buildIceServers` in `./rendezvous.ts`). A relay provider's TURN key is
 * named by its id alone; its API token is kept apart from the relay
 * (`../managed/managedTurnProviderToken.ts`).
 */

import { z } from "zod";

import {
  TurnProviderKeyIdSchema,
  readRelayUrlValue,
  relayUrlListSchema,
  relayUrlPortRefusal,
  splitRelayUrlValue,
  turnUrlIsAllowed,
  webSocketRelayUrlIsAllowed,
  webSocketRelayUrlSchema,
} from "@alcove/connection-settings/connection";
import { TURN_PROVIDERS } from "@alcove/connection-settings/turnProviders";
import { maxCodeUnits } from "@alcove/document-schema/maxCodeUnits";

import type { RelayLocator } from "./rendezvous";
import type { TurnProviderEntry } from "@alcove/connection-settings/connection";

/** The Connection settings field each relay url list is entered in. */
export const RELAY_URL_FIELD_LABELS: Readonly<Record<"turn" | "stun", string>> =
  { turn: "TURN server urls", stun: "STUN server urls" };

/** The control that opens the relay fields where no relay is set. */
export const SET_RELAY_LABEL = "Set a relay";

/** The Connection settings field holding an exchange's own WebSocket relay
 * url. */
export const WEBSOCKET_RELAY_URL_LABEL = "WebSocket relay url";

/** That field, as a remedy names it. */
export const WEBSOCKET_RELAY_URL_SETTING = `the ${WEBSOCKET_RELAY_URL_LABEL} under Connection settings`;

/** How many urls each list holds at most. */
export const MAX_RELAY_URLS = 8;

/** How long one url may be, in UTF-16 code units. */
export const MAX_RELAY_URL_LENGTH = 1024;

// An entry joining several urls with commas names each (@alcove/connection-settings's
// `relayUrlListSchema`), and the list holds at most MAX_RELAY_URLS of them.
const relayListSchema = (kind: "turn" | "stun") =>
  z
    .array(z.string().check(maxCodeUnits(MAX_RELAY_URL_LENGTH)))
    .max(MAX_RELAY_URLS)
    .pipe(relayUrlListSchema(kind, MAX_RELAY_URLS));

const WebSocketUrlSchema = webSocketRelayUrlSchema("the WebSocket relay url");

/** A relay provider's TURN key a run mints its servers and credential from:
 * the provider and the key's id, and no API token. */
export type OwnRelayProvider = Pick<TurnProviderEntry, "provider" | "keyId">;

const OwnRelayProviderSchema: z.ZodType<OwnRelayProvider> = z.strictObject({
  provider: z.enum(TURN_PROVIDERS),
  keyId: TurnProviderKeyIdSchema,
});

const ownRelayFields = {
  turn: relayListSchema("turn"),
  stun: relayListSchema("stun"),
  websocket: WebSocketUrlSchema.optional(),
  provider: OwnRelayProviderSchema.optional(),
};

// A stored list the url grammar refuses is kept as stored, every entry
// unsplit, so the refusal is read again from it ({@link ownRelayUrlProblem})
// until a save replaces it.
const storedRelayListSchema = (kind: "turn" | "stun") =>
  z
    .array(z.string().check(maxCodeUnits(MAX_RELAY_URL_LENGTH)))
    .max(MAX_RELAY_URLS)
    .transform((values) => {
      const read = relayUrlListSchema(kind, MAX_RELAY_URLS).safeParse(values);
      return read.success ? read.data : values;
    });

const storedOwnRelayFields = {
  ...ownRelayFields,
  turn: storedRelayListSchema("turn"),
  stun: storedRelayListSchema("stun"),
};

/** Whether a relay names a url or a provider's key, as one that is kept
 * must. */
export function namesARelay(value: {
  turn: ReadonlyArray<string>;
  stun: ReadonlyArray<string>;
  websocket?: string;
  provider?: OwnRelayProvider;
}): boolean {
  return (
    value.turn.length + value.stun.length > 0 ||
    value.websocket !== undefined ||
    value.provider !== undefined
  );
}

/** A relay of one's own: its TURN and STUN urls, its WebSocket relay, and a
 * relay provider's TURN key. */
export interface OwnRelay extends RelayLocator {
  /** The `wss://` url of a WebSocket relay; absent when none is set. */
  websocket?: string;
  /** The relay provider's TURN key each run mints from; absent when none is
   * set. */
  provider?: OwnRelayProvider;
}

/**
 * The validator of an {@link OwnRelay} an exchange keeps: the url grammar
 * and list bounds of its Connection settings, and at least one url or a
 * provider's key. Every new value is read under it: the Connection settings,
 * an import, and a kept invitation.
 */
export const OwnRelaySchema: z.ZodType<OwnRelay> = z
  .strictObject(ownRelayFields)
  .refine(namesARelay, { message: "a relay names no url" });

/**
 * {@link OwnRelaySchema} for the relay a saved exchange's record, or its
 * backup, holds: a
 * TURN or STUN list the url grammar refuses is kept as stored rather than
 * refusing the record, and {@link ownRelayUrlProblem} reads the refusal from
 * it. The length and count bounds still apply.
 */
export const StoredOwnRelaySchema: z.ZodType<OwnRelay> = z
  .strictObject(storedOwnRelayFields)
  .refine(namesARelay, { message: "a relay names no url" });

/** A url of a stored relay that the Connection settings refuse: the list it
 * is in, and the refusal a save of that list would show. */
export interface OwnRelayUrlProblem {
  kind: "turn" | "stun";
  problem: RelayUrlProblem;
}

/**
 * The first url of `relay`'s TURN, then STUN, list that the Connection
 * settings refuse, as a save of the list shown one entry per line reports
 * it ({@link parseRelayUrlLines}); undefined where both lists read under the
 * grammar the stored list is kept by and name no port that grammar takes and
 * the settings refuse. A list that grammar refuses and that
 * shows no refused line (a blank entry, or one holding a line break) names
 * the entry, since a save of the field writes the list as the field shows it.
 */
export function ownRelayUrlProblem(
  relay: OwnRelay,
): OwnRelayUrlProblem | undefined {
  for (const kind of ["turn", "stun"] as const) {
    const stored = relay[kind];
    const read = relayUrlListSchema(kind, MAX_RELAY_URLS).safeParse(stored);
    const lines = parseRelayUrlLines(stored.join("\n"), kind);
    const shown = lines.ok ? undefined : lines.problems[0];
    if (shown !== undefined) return { kind, problem: shown };
    if (!read.success)
      return { kind, problem: storedEntryProblem(stored, read.error.issues) };
  }
  return undefined;
}

// The refusal of a stored list that no line of the field shows as refused:
// the first entry the grammar refuses, named by its place in the stored list.
function storedEntryProblem(
  stored: ReadonlyArray<string>,
  issues: ReadonlyArray<z.core.$ZodIssue>,
): RelayUrlProblem {
  const issue = issues.find(
    (candidate) => typeof candidate.path[0] === "number",
  );
  const at = typeof issue?.path[0] === "number" ? issue.path[0] : 0;
  const entry = stored[at] ?? "";
  const which = `stored entry ${at + 1}`;
  if (entry.trim() === "")
    return { message: `${which} is blank; a save writes the list without it` };
  if (/[\r\n]/.test(entry))
    return {
      message: `${which} holds a line break; a save writes each line as its own entry`,
    };
  return { message: `${which}: ${issue?.message ?? "not a valid url"}` };
}

/** An exchange's own relay as a run reads it. */
export type OwnRelayRead = { kind: "none" } | { kind: "set"; relay: OwnRelay };

/** No relay of the exchange's own. */
export const NO_OWN_RELAY: OwnRelayRead = { kind: "none" };

/** `relay` as a run reads it: none where it is absent. */
export function ownRelayRead(relay: OwnRelay | undefined): OwnRelayRead {
  return relay !== undefined ? { kind: "set", relay } : NO_OWN_RELAY;
}

/** What {@link parseWebSocketRelayUrl} made of the entered text. */
export type WebSocketRelayUrlEntry =
  /** `url` absent where the text is blank: no WebSocket relay. */
  { ok: true; url?: string } | { ok: false; message: string };

/**
 * Read the WebSocket relay url from `text` under the
 * `connection.websocket_relay` grammar, with the rule's own message for a
 * refusal. Blank text names none.
 */
export function parseWebSocketRelayUrl(text: string): WebSocketRelayUrlEntry {
  if (text.trim() === "") return { ok: true };
  const result = WebSocketUrlSchema.safeParse(text);
  return result.success
    ? { ok: true, url: result.data }
    : {
        ok: false,
        message: result.error.issues[0]?.message ?? "not a valid url",
      };
}

/** A refusal of the entered text: why, and the 1-based line it is about when
 * it is about one line. */
export interface RelayUrlProblem {
  line?: number;
  message: string;
}

/** What {@link parseRelayUrlLines} made of one list's text. */
export type RelayUrlLines =
  | { ok: true; urls: Array<string> }
  | { ok: false; problems: Array<RelayUrlProblem> };

/**
 * Read the urls in `text` under the `turn` or `stun` grammar: one per line,
 * or several on a line separated by commas, skipping blank lines. Every
 * refused url is reported, with the rule's own message for it, one naming a
 * port no relay is dialed on ({@link relayUrlPortRefusal}) included, and so is
 * a list of more than `limit` urls.
 */
export function parseRelayUrlLines(
  text: string,
  kind: "turn" | "stun",
  limit: number = MAX_RELAY_URLS,
): RelayUrlLines {
  const lengthCheck = z
    .string()
    .check(
      maxCodeUnits(
        MAX_RELAY_URL_LENGTH,
        `this url is longer than ${MAX_RELAY_URL_LENGTH} characters; shorten it`,
      ),
    );
  const urls: Array<string> = [];
  const problems: Array<RelayUrlProblem> = [];
  text.split(/\r?\n/).forEach((entry, index) => {
    if (entry.trim() === "") return;
    const length = lengthCheck.safeParse(entry.trim());
    const read = length.success
      ? readRelayUrlValue(entry, kind, "this line")
      : {
          urls: [],
          refusals: [
            length.error.issues[0]?.message ?? `the ${kind} url is too long`,
          ],
        };
    urls.push(...read.urls);
    // A port refusal counts every part of the line, as the refusals beside it
    // do, and `read.urls` holds only the parts that parsed.
    const accepted = new Set<string>(read.urls);
    const parts = splitRelayUrlValue(entry);
    const ports = parts.flatMap((part, position) => {
      const url = part.trim();
      if (!accepted.has(url)) return [];
      const refusal = relayUrlPortRefusal(
        url,
        kind,
        parts.length > 1 ? position : undefined,
      );
      return refusal === undefined ? [] : [refusal.replace(/\.$/, "")];
    });
    for (const message of [...read.refusals, ...ports])
      problems.push({ line: index + 1, message });
  });
  if (problems.length > 0) return { ok: false, problems };
  if (urls.length > limit)
    return {
      ok: false,
      problems: [{ message: `enter at most ${limit} urls` }],
    };
  return { ok: true, urls };
}

/**
 * A relay's TURN and STUN urls with each list optional, its WebSocket relay
 * url with the exchange id that relay holds the key under, and the registrar
 * a command-line party enrolls at: the shape of @alcove/connection-settings's `RelayLocator`, which
 * an invitation endpoint and a stored connection's `invitationRelay` hold, and
 * of the relay an inviter names.
 */
export interface RelayUrls {
  turn?: ReadonlyArray<string>;
  stun?: ReadonlyArray<string>;
  websocket?: string;
  /** Present only beside {@link websocket}. */
  websocketExchangeId?: string;
  registrar?: string;
}

/**
 * The relay a run's peer connection gathers against: every relay it may use,
 * the exchange's own and the invitation's. Its TURN urls are the exchange's
 * own followed by the invitation's, each listed once, less every one
 * `allowedRelays` leaves out, and its STUN urls likewise, none left out;
 * any STUN url listed replaces the default STUN server
 * (`buildIceServers`). With neither it is none. The command line lists the
 * urls the same way (`selectRunRelay` in @alcove/relay).
 */
export function relayForRun(
  invitationRelay: RelayUrls | undefined,
  allowedRelays: ReadonlyArray<string> | undefined,
  readOwn: () => OwnRelayRead = () => NO_OWN_RELAY,
): RelayLocator | undefined {
  const own = readOwn();
  const turn = orderedRelayUrls(own, invitationRelay).turn.filter((url) =>
    turnUrlIsAllowed(url, allowedRelays),
  );
  const stun = [
    ...new Set([
      ...(own.kind === "set" ? own.relay.stun : []),
      ...(invitationRelay?.stun ?? []),
    ]),
  ];
  if (turn.length + stun.length === 0) return undefined;
  return { turn, stun };
}

/**
 * The exchange's own WebSocket relay url followed by the invitation's, each
 * listed once, less every one `allowedRelays` leaves out.
 */
export function webSocketRelaysForRun(
  invitationRelay: RelayUrls | undefined,
  allowedRelays: ReadonlyArray<string> | undefined,
  readOwn: () => OwnRelayRead = () => NO_OWN_RELAY,
): Array<string> {
  return orderedRelayUrls(readOwn(), invitationRelay).websocket.filter((url) =>
    webSocketRelayUrlIsAllowed(url, allowedRelays),
  );
}

/** A default relay's urls, as {@link orderedRelayUrls} lists them last. */
export interface DefaultRelayUrls {
  turnUrl: string;
  websocketUrl?: string;
}

/**
 * The TURN and the WebSocket relay urls a run lists before its allowed
 * relays apply: the exchange's own, then the invitation's, then
 * `defaultRelay`'s, each listed once. Every caller filters each list by the
 * allowed relays itself.
 */
export function orderedRelayUrls(
  own: OwnRelayRead,
  invitationRelay: RelayUrls | undefined,
  defaultRelay?: DefaultRelayUrls,
): { turn: Array<string>; websocket: Array<string> } {
  const ownRelay = own.kind === "set" ? own.relay : undefined;
  return {
    turn: [
      ...new Set([
        ...(ownRelay?.turn ?? []),
        ...(invitationRelay?.turn ?? []),
        ...(defaultRelay !== undefined ? [defaultRelay.turnUrl] : []),
      ]),
    ],
    websocket: [
      ...new Set(
        [
          ownRelay?.websocket,
          invitationRelay?.websocket,
          defaultRelay?.websocketUrl,
        ].filter((url) => url !== undefined),
      ),
    ],
  };
}

/**
 * The relay an invitation names of the exchange's own: the TURN and STUN
 * urls {@link relayForRun} lists with no invitation, and the exchange's
 * WebSocket relay where `allowedRelays` keeps it.
 */
export function ownRelayForInvitation(
  allowedRelays: ReadonlyArray<string> | undefined,
  readOwn: () => OwnRelayRead = () => NO_OWN_RELAY,
): RelayUrls | undefined {
  const own = readOwn();
  const run = relayForRun(undefined, allowedRelays, () => own);
  const urls =
    run !== undefined ? { turn: run.turn, stun: run.stun } : undefined;
  const websocket = webSocketRelaysForRun(
    undefined,
    allowedRelays,
    () => own,
  ).at(0);
  if (websocket === undefined) return urls;
  return { ...(urls ?? {}), websocket };
}
