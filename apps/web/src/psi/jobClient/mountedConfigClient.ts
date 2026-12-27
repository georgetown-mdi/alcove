import { CONFIGURATION_CHANGED_SAVE_REFUSAL } from "@alcove/console-job-api/intentSchemas";

import {
  MAX_JOB_LISTING_RESPONSE_BYTES,
  MAX_JOB_STATUS_RESPONSE_BYTES,
  isRecord,
  readBoundedJson,
  readJsonOrNull,
} from "./jobApiBody";

import type {
  DisclosedExchangeDocument,
  InPlaceSigningIdentity,
  SavedSftpConnection,
} from "@alcove/console-job-api/disclosedConfiguration";
import type {
  JobConfigurationHandBack,
  JobConfigurationSettingsSave,
} from "@alcove/console-job-api/intentSchemas";
import type { FieldCredential } from "@alcove/console-job-api/sftpConnection";
import type { RefusedSftpServer } from "@alcove/console-job-api/jobCreateRefusal";

/**
 * The browser's read of `GET /api/jobs/config`: the command-line configuration
 * the operator mounted, as the settings the console's authoring forms edit
 * (docs/spec/SERVER_JOB_CONFIGURATION.md, "Loading a configuration from the
 * mount").
 *
 * The console's own route decides every field of the answer; this narrows the
 * body before the authoring state is read off it, so a proxy's page or a console
 * at another version reaches the load control as "could not be read" rather than
 * as a document with fields missing.
 */

/** What one read of the mounted configuration answers. */
export type MountedConfigurationAnswer =
  /** The mount holds no configuration -- the ordinary first run. */
  | { kind: "absent" }
  /** The configuration, with the settings the page has no control for,
   * the credential fields it cannot pre-fill, and the signing and shared-folder
   * paths it states, each named as the file spells them. */
  | {
      kind: "opened";
      document: DisclosedExchangeDocument;
      carriedThrough: Array<string>;
      warnings: Array<string>;
      /** The credential fields the file states inline. */
      inlineCredentials?: Array<string>;
      /** The credential fields naming one of the console's own files, which
       * the run sends as written. */
      consoleOwnedCredentials?: Array<string>;
      /** The credential fields naming a file the run cannot read. */
      unreadableCredentials?: Array<string>;
      /** The fields among those the console holds a credential for. */
      suppliedCredentials?: Array<string>;
      relayRegistrarNamed?: true;
      /** A shared folder the filedrop configuration names is or holds the
       * working folder. */
      sharedFolderHoldsWorkingFolder?: true;
      /** One of those folders is or holds the folder of the console's default
       * signing key. */
      sharedFolderHoldsKeyFolder?: true;
      /** The identity file a webrtc configuration run in place signs with. */
      inPlaceSigningIdentity?: InPlaceSigningIdentity;
    }
  /** The console refused the file, in its own words: the route's text names the
   * settings to fix as the file spells them. */
  | { kind: "refused"; error: string }
  /** The read itself did not answer -- a network fault, a non-2xx that is not a
   * refusal, or a body this could not narrow. */
  | { kind: "unavailable" };

/** The refusal text a 400 carries, or the console's own wording when the body
 * held none: the operator is told the load stopped either way. */
const UNNAMED_REFUSAL =
  "The alcove.yaml in your working folder could not be opened. Check the " +
  "file, then open it again.";

/** A list of setting names off a body field, or null for anything else: both
 * lists reach the operator as copy, so a non-string entry is a body this cannot
 * read rather than one rendered as `[object Object]`. */
function namesOf(value: unknown): Array<string> | null {
  if (!Array.isArray(value)) return null;
  return value.every((entry) => typeof entry === "string") ? value : null;
}

/** Whether `value` is a document's own relays, as the console states them. */
function isOwnRelay(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const { turn, websocket, relayRegistrar } = value;
  return (
    (turn === undefined ||
      (Array.isArray(turn) &&
        turn.every(
          (entry) =>
            isRecord(entry) &&
            (typeof entry.url === "string" ||
              (typeof entry.provider === "string" && entry.account === true)),
        ))) &&
    (websocket === undefined || typeof websocket === "string") &&
    (relayRegistrar === undefined ||
      (isRecord(relayRegistrar) &&
        typeof relayRegistrar.url === "string" &&
        typeof relayRegistrar.exchangeId === "string"))
  );
}

/** The disclosed document off a body, or null when it is not one this console
 * can read into authoring state. Checks the fields the mapping requires and
 * takes the rest as the route composed them: the answer is this console's own
 * route, narrowed here against a body that is not it. */
function documentOf(value: unknown): DisclosedExchangeDocument | null {
  if (!isRecord(value)) return null;
  if (
    value.channel !== "sftp" &&
    value.channel !== "filedrop" &&
    value.channel !== "webrtc"
  )
    return null;
  if (!isRecord(value.linkageTerms)) return null;
  if (
    value.signalingServer !== undefined &&
    typeof value.signalingServer !== "string"
  )
    return null;
  if (
    value.relayTurnUrls !== undefined &&
    namesOf(value.relayTurnUrls) === null
  )
    return null;
  if (value.ownRelay !== undefined && !isOwnRelay(value.ownRelay)) return null;
  if (
    value.allowedRelays !== undefined &&
    namesOf(value.allowedRelays) === null
  )
    return null;
  if (
    value.relayCredentialMinted !== undefined &&
    value.relayCredentialMinted !== true
  )
    return null;
  return value as unknown as DisclosedExchangeDocument;
}

/** The in-place signing identity off a body, or null when it is not one. */
function inPlaceSigningIdentityOf(
  value: unknown,
): InPlaceSigningIdentity | null {
  if (
    !isRecord(value) ||
    typeof value.identityFile !== "string" ||
    value.identityFile.length === 0
  )
    return null;
  const { identityFile, consoleLocation } = value;
  if (!isRecord(consoleLocation)) return null;
  const { mount } = consoleLocation;
  if (mount === "folder") return { identityFile, consoleLocation: { mount } };
  if (mount === "configuration")
    return consoleLocation.identityFile === identityFile
      ? { identityFile, consoleLocation: { mount, identityFile } }
      : null;
  const subPath = namesOf(consoleLocation.subPath);
  if (mount !== "secrets" || subPath === null || subPath.length === 0)
    return null;
  return { identityFile, consoleLocation: { mount, subPath } };
}

/** The answer a read's body gives, `unavailable` for one this cannot
 * narrow. */
function mountedConfigurationOf(body: unknown): MountedConfigurationAnswer {
  if (!isRecord(body) || typeof body.present !== "boolean")
    return { kind: "unavailable" };
  if (!body.present) return { kind: "absent" };
  const document = documentOf(body.document);
  const carriedThrough = namesOf(body.carriedThrough);
  const warnings = namesOf(body.warnings);
  const inlineCredentials =
    body.inlineCredentials === undefined
      ? undefined
      : namesOf(body.inlineCredentials);
  const consoleOwnedCredentials =
    body.consoleOwnedCredentials === undefined
      ? undefined
      : namesOf(body.consoleOwnedCredentials);
  const unreadableCredentials =
    body.unreadableCredentials === undefined
      ? undefined
      : namesOf(body.unreadableCredentials);
  const suppliedCredentials =
    body.suppliedCredentials === undefined
      ? undefined
      : namesOf(body.suppliedCredentials);
  const {
    relayRegistrarNamed,
    sharedFolderHoldsWorkingFolder,
    sharedFolderHoldsKeyFolder,
  } = body;
  const inPlaceSigningIdentity =
    body.inPlaceSigningIdentity === undefined
      ? undefined
      : inPlaceSigningIdentityOf(body.inPlaceSigningIdentity);
  if (
    inPlaceSigningIdentity === null ||
    document === null ||
    carriedThrough === null ||
    warnings === null ||
    inlineCredentials === null ||
    consoleOwnedCredentials === null ||
    unreadableCredentials === null ||
    suppliedCredentials === null ||
    (relayRegistrarNamed !== undefined && relayRegistrarNamed !== true) ||
    (sharedFolderHoldsWorkingFolder !== undefined &&
      sharedFolderHoldsWorkingFolder !== true) ||
    (sharedFolderHoldsKeyFolder !== undefined &&
      sharedFolderHoldsKeyFolder !== true)
  )
    return { kind: "unavailable" };
  return {
    kind: "opened",
    document,
    carriedThrough,
    warnings,
    ...(inlineCredentials !== undefined ? { inlineCredentials } : {}),
    ...(consoleOwnedCredentials !== undefined
      ? { consoleOwnedCredentials }
      : {}),
    ...(unreadableCredentials !== undefined ? { unreadableCredentials } : {}),
    ...(suppliedCredentials !== undefined ? { suppliedCredentials } : {}),
    ...(relayRegistrarNamed === true
      ? { relayRegistrarNamed: true as const }
      : {}),
    ...(sharedFolderHoldsWorkingFolder === true
      ? { sharedFolderHoldsWorkingFolder: true as const }
      : {}),
    ...(sharedFolderHoldsKeyFolder === true
      ? { sharedFolderHoldsKeyFolder: true as const }
      : {}),
    ...(inPlaceSigningIdentity !== undefined ? { inPlaceSigningIdentity } : {}),
  };
}

/**
 * Read the configuration mounted beside the console's working directory.
 *
 * Fails toward `unavailable`, which the load control renders as an offer the
 * operator can try again: nothing here pre-fills a form from a body it could not
 * narrow, so a half-read answer cannot reach the authoring steps.
 */
export async function fetchMountedConfiguration(
  fetchImpl: typeof fetch = fetch,
): Promise<MountedConfigurationAnswer> {
  try {
    const response = await fetchImpl("/api/jobs/config", { method: "GET" });
    if (response.status === 400) {
      const body: unknown = await readJsonOrNull(
        response,
        MAX_JOB_STATUS_RESPONSE_BYTES,
      );
      const error = isRecord(body) ? body.error : undefined;
      return {
        kind: "refused",
        error:
          typeof error === "string" && error.length > 0
            ? error
            : UNNAMED_REFUSAL,
      };
    }
    if (!response.ok) return { kind: "unavailable" };
    const body: unknown = await readBoundedJson(
      response,
      MAX_JOB_LISTING_RESPONSE_BYTES,
    );
    return mountedConfigurationOf(body);
  } catch {
    return { kind: "unavailable" };
  }
}

/** What supplying a credential answers. */
export type SuppliedCredentialAnswer =
  /** The fields the console holds a credential for, and the warnings about
   * where the new one is kept. */
  | { kind: "supplied"; supplied: Array<string>; warnings: Array<string> }
  /** The console refused it, in its own words. */
  | { kind: "refused"; error: string }
  /** The request did not answer. */
  | { kind: "unavailable" };

/**
 * Hold a credential for the next run of the opened sftp configuration, for
 * the field `setting` names, in place of the file's own, which the run cannot
 * read (`PUT /api/jobs/config/sftp-credential`). `server` is the SFTP server
 * the file named when it was last read or saved: the console refuses the
 * credential where the file names another. Nothing is written to `alcove.yaml`.
 */
export async function supplyOpenedCredential(
  setting: string,
  server: RefusedSftpServer | undefined,
  credential: FieldCredential,
  fetchImpl: typeof fetch = fetch,
): Promise<SuppliedCredentialAnswer> {
  try {
    const response = await fetchImpl("/api/jobs/config/sftp-credential", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        setting,
        server: server && {
          host: server.host,
          port: server.port,
          username: server.username,
        },
        credential,
      }),
    });
    const body: unknown = await readJsonOrNull(
      response,
      MAX_JOB_STATUS_RESPONSE_BYTES,
    );
    if (response.status === 400) {
      const error = isRecord(body) ? body.error : undefined;
      return typeof error === "string" && error.length > 0
        ? { kind: "refused", error }
        : { kind: "unavailable" };
    }
    if (!response.ok || !isRecord(body)) return { kind: "unavailable" };
    const supplied = namesOf(body.supplied);
    const warnings = namesOf(body.warnings);
    if (supplied === null || warnings === null) return { kind: "unavailable" };
    return { kind: "supplied", supplied, warnings };
  } catch {
    return { kind: "unavailable" };
  }
}

/** Drop every credential held for the opened configuration's runs (`DELETE
 * /api/jobs/config/sftp-credential`). Best-effort: the next open reads what
 * the console holds. */
export async function dropSuppliedCredentials(
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  try {
    await fetchImpl("/api/jobs/config/sftp-credential", { method: "DELETE" });
  } catch {
    // The next read of the configuration reports what the console holds.
  }
}

/** What one hand-back of the opened configuration answers. */
export type ConfigurationHandBackAnswer =
  /** The console wrote the settings into the `alcove.yaml` in the folder, or,
   * with `unchanged`, found the file already states them and left it.
   * `warnings` where the edit warns of something, each raw apart from redacted
   * key material. `reopenRefusal` where it wrote the file but could not open
   * it again: the console's reason, in its own words. `connection` where the
   * save changed the SFTP connection: the one the file then names. `reopened`
   * where it changed a setting no card edits: the file as opened again. */
  | {
      kind: "written";
      unchanged?: true;
      warnings?: Array<string>;
      reopenRefusal?: string;
      connection?: SavedSftpConnection;
      reopened?: Extract<MountedConfigurationAnswer, { kind: "opened" }>;
    }
  /** The console refused, in its own words: what stopped it and what to do.
   * `changedSinceOpened` where the file is not the one the console opened or
   * last saved, which opening it again resolves. `detail` where the edit
   * itself was refused: why, raw apart from redacted key material. */
  | {
      kind: "refused";
      error: string;
      changedSinceOpened?: true;
      detail?: string;
    }
  /** Another save is running. */
  | { kind: "busy" }
  /** Whether the file was written is not known: a network fault, a 5xx, or a
   * body that does not say it was. */
  | { kind: "unavailable" };

/** The refusal text when a refusal carried none. */
const UNNAMED_HAND_BACK_REFUSAL =
  "The console did not save your changes to alcove.yaml. Check the " +
  "settings, then save again.";

/**
 * Hand the settings the authoring steps edit back into the configuration the
 * operator opened (`PUT /api/jobs/config`): a webrtc configuration, which the
 * console edits in place. The file's
 * connection is kept as it is, so nothing of it is sent or read back.
 */
export async function saveOpenedConfiguration(
  handBack: JobConfigurationHandBack,
  fetchImpl: typeof fetch = fetch,
): Promise<ConfigurationHandBackAnswer> {
  return sendConfigurationSave("PUT", handBack, fetchImpl);
}

/**
 * Write the own-side settings the steps changed, and the terms where they
 * changed them, into the opened sftp or filedrop configuration (`POST
 * /api/jobs/config`), which the console edits in place.
 */
export async function saveOpenedConfigurationSettings(
  save: JobConfigurationSettingsSave,
  fetchImpl: typeof fetch = fetch,
): Promise<ConfigurationHandBackAnswer> {
  return sendConfigurationSave("POST", save, fetchImpl);
}

/** The saved connection off a save's answer, or undefined when it is not
 * one. */
function savedConnectionOf(value: unknown): SavedSftpConnection | undefined {
  if (!isRecord(value) || !isRecord(value.server)) return undefined;
  if (typeof value.server.host !== "string") return undefined;
  const warnings = namesOf(value.warnings);
  if (warnings === null) return undefined;
  const names = [
    "inlineCredentials",
    "consoleOwnedCredentials",
    "unreadableCredentials",
    "suppliedCredentials",
  ].flatMap((field) => {
    const listed = namesOf(value[field]);
    return listed === null ? [] : [[field, listed]];
  });
  return {
    server: value.server as unknown as SavedSftpConnection["server"],
    warnings,
    ...Object.fromEntries(names),
  };
}

/** One save request to `/api/jobs/config`, and its answer narrowed. */
async function sendConfigurationSave(
  method: "PUT" | "POST",
  sent: JobConfigurationHandBack | JobConfigurationSettingsSave,
  fetchImpl: typeof fetch,
): Promise<ConfigurationHandBackAnswer> {
  try {
    const response = await fetchImpl("/api/jobs/config", {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sent),
    });
    if (response.status === 409) return { kind: "busy" };
    if (response.status >= 400 && response.status < 500) {
      const body: unknown = await readJsonOrNull(
        response,
        MAX_JOB_STATUS_RESPONSE_BYTES,
      );
      const error = isRecord(body) ? body.error : undefined;
      const detail = isRecord(body) ? body.detail : undefined;
      return {
        kind: "refused",
        error:
          typeof error === "string" && error.length > 0
            ? error
            : UNNAMED_HAND_BACK_REFUSAL,
        ...(isRecord(body) && body.reason === CONFIGURATION_CHANGED_SAVE_REFUSAL
          ? { changedSinceOpened: true as const }
          : {}),
        ...(typeof detail === "string" && detail.length > 0 ? { detail } : {}),
      };
    }
    if (!response.ok) return { kind: "unavailable" };
    const body: unknown = await readJsonOrNull(
      response,
      MAX_JOB_LISTING_RESPONSE_BYTES,
    );
    if (!isRecord(body) || body.written !== true)
      return { kind: "unavailable" };
    const { reopenRefusal } = body;
    const warnings = Array.isArray(body.warnings)
      ? body.warnings.filter((warning) => typeof warning === "string")
      : [];
    const connection = savedConnectionOf(body.connection);
    const reopened = mountedConfigurationOf(body.reopened);
    return {
      kind: "written",
      ...(body.unchanged === true ? { unchanged: true as const } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
      ...(typeof reopenRefusal === "string" && reopenRefusal.length > 0
        ? { reopenRefusal }
        : {}),
      ...(connection !== undefined ? { connection } : {}),
      ...(reopened.kind === "opened" ? { reopened } : {}),
    };
  } catch {
    return { kind: "unavailable" };
  }
}
