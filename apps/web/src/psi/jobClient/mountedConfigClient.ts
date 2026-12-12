import { CONFIGURATION_CHANGED_SAVE_REFUSAL } from "@jobContract/intentSchemas";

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
} from "@jobContract/disclosedConfiguration";
import type {
  JobConfigurationHandBack,
  JobConfigurationSettingsSave,
} from "@jobContract/intentSchemas";

/**
 * The browser's read of `GET /api/jobs/config`: the command-line configuration
 * the operator mounted, as the settings the console's authoring forms edit
 * (docs/spec/SERVER_JOB_API.md, "Loading a configuration from the mount").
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
  /** The configuration, with the settings the console holds without an editor,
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
      signingPathSettings?: Array<string>;
      folderPathSettings?: Array<string>;
      relayRegistrarNamed?: true;
      /** The `.alcove.key` beside the configuration would refuse its run: none
       * is there, the file is not a key file, or a newer Alcove wrote it. */
      keyFileFault?: "absent" | "invalid" | "newer";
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
  if (consoleLocation === undefined) return { identityFile };
  if (!isRecord(consoleLocation)) return null;
  if (consoleLocation.mount === "folder")
    return { identityFile, consoleLocation: { mount: "folder" } };
  const subPath = namesOf(consoleLocation.subPath);
  if (
    consoleLocation.mount !== "secrets" ||
    subPath === null ||
    subPath.length === 0
  )
    return null;
  return { identityFile, consoleLocation: { mount: "secrets", subPath } };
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
    const signingPathSettings = namesOf(body.signingPathSettings);
    const folderPathSettings = namesOf(body.folderPathSettings);
    const { relayRegistrarNamed, keyFileFault } = body;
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
      signingPathSettings === null ||
      folderPathSettings === null ||
      (relayRegistrarNamed !== undefined && relayRegistrarNamed !== true) ||
      (keyFileFault !== undefined &&
        keyFileFault !== "absent" &&
        keyFileFault !== "invalid" &&
        keyFileFault !== "newer")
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
      signingPathSettings,
      folderPathSettings,
      ...(relayRegistrarNamed === true
        ? { relayRegistrarNamed: true as const }
        : {}),
      ...(keyFileFault !== undefined ? { keyFileFault } : {}),
      ...(inPlaceSigningIdentity !== undefined
        ? { inPlaceSigningIdentity }
        : {}),
    };
  } catch {
    return { kind: "unavailable" };
  }
}

/** What one hand-back of the opened configuration answers. */
export type ConfigurationHandBackAnswer =
  /** The console wrote the settings into the `alcove.yaml` in the folder, or,
   * with `unchanged`, found the file already states them and left it.
   * `reopenRefusal` where it wrote the file but could not open it again: the
   * console's reason, in its own words. */
  | { kind: "written"; unchanged?: true; reopenRefusal?: string }
  /** The console refused, in its own words: what stopped it and what to do.
   * `changedSinceOpened` where the file is not the one the console opened or
   * last saved, which opening it again resolves. `cliMessage` where
   * `alcove config set` refused: its labelled stderr tail, raw apart from
   * control characters, or null where it wrote none. */
  | {
      kind: "refused";
      error: string;
      changedSinceOpened?: true;
      cliMessage?: string | null;
    }
  /** Another save is running. */
  | { kind: "busy" }
  /** The request did not answer -- a network fault, or a non-2xx that is not
   * a refusal. */
  | { kind: "unavailable" };

/** The refusal text when a 400 carried none. */
const UNNAMED_HAND_BACK_REFUSAL =
  "The console did not save your changes to alcove.yaml. Check the " +
  "settings, then save again.";

/**
 * Hand the settings the authoring steps edit back into the configuration the
 * operator opened (`PUT /api/jobs/config`): a webrtc configuration, which the
 * console writes by running `alcove config set` on the file. The file's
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
 * /api/jobs/config`), which the console does by running `alcove config set`
 * on the file.
 */
export async function saveOpenedConfigurationSettings(
  save: JobConfigurationSettingsSave,
  fetchImpl: typeof fetch = fetch,
): Promise<ConfigurationHandBackAnswer> {
  return sendConfigurationSave("POST", save, fetchImpl);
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
    if (response.status === 400) {
      const body: unknown = await readJsonOrNull(
        response,
        MAX_JOB_STATUS_RESPONSE_BYTES,
      );
      const error = isRecord(body) ? body.error : undefined;
      const cliMessage = isRecord(body) ? body.cliMessage : undefined;
      return {
        kind: "refused",
        error:
          typeof error === "string" && error.length > 0
            ? error
            : UNNAMED_HAND_BACK_REFUSAL,
        ...(isRecord(body) && body.reason === CONFIGURATION_CHANGED_SAVE_REFUSAL
          ? { changedSinceOpened: true as const }
          : {}),
        ...(typeof cliMessage === "string" || cliMessage === null
          ? { cliMessage }
          : {}),
      };
    }
    if (!response.ok) return { kind: "unavailable" };
    const body: unknown = await readJsonOrNull(
      response,
      MAX_JOB_STATUS_RESPONSE_BYTES,
    );
    if (!isRecord(body) || body.written !== true)
      return { kind: "unavailable" };
    const { reopenRefusal } = body;
    return {
      kind: "written",
      ...(body.unchanged === true ? { unchanged: true as const } : {}),
      ...(typeof reopenRefusal === "string" && reopenRefusal.length > 0
        ? { reopenRefusal }
        : {}),
    };
  } catch {
    return { kind: "unavailable" };
  }
}
