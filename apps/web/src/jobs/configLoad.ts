/**
 * Reading the command-line `alcove.yaml` the operator mounted into the
 * console's working directory, so the authoring forms start from the
 * configuration they already run rather than from an empty form.
 *
 * The file is read server-side and never handed to the browser whole. What the
 * response holds is an explicitly mapped projection of the settings the
 * authoring forms edit: the browser needs a host to show in a field, not the
 * `@path` whose value is a credential, and not the container path the console
 * keeps on this side of the API throughout (docs/spec/SERVER_JOB_API.md).
 *
 * The refusals, each naming the setting as the FILE spells it
 * ({@link ../psi/exchangeDocumentRefusal}):
 *
 * - a document the shared exchange-file schema rejects, an unread key included
 *   (docs/spec/EXCHANGE_FILE.md, "What a consumer does with a setting it cannot
 *   honor");
 * - a `connection` on a channel outside {@link OPENED_CHANNELS};
 * - an `authentication` block holding a shared secret or an expiry, which
 *   belong in the key file rather than the document: a run of the opened
 *   configuration uses the `.alcove.key` beside it ({@link ./mountedKeyFile});
 * - one of the records whose absence turns an enforcement off that a run
 *   composed here could not state back ({@link assertRecordsSurvive});
 * - a setting inside a block the composition writes, which the export could not
 *   write back unchanged ({@link assertHeldSettingsSurvive}).
 *
 * No opened configuration is composed into a job folder: the browser edits
 * its settings, `alcove config set` writes the edits into the file
 * ({@link ./settingsChild}), and a run here runs that file in place. Its
 * `connection` is not measured, since no run here composes or replaces it. Of
 * a webrtc one, only its coordination server's address, the TURN urls its run
 * relays through ({@link relayTurnUrls}) and its allowed relays are
 * disclosed; of an sftp one, the server fields {@link disclosedServer} names;
 * of a filedrop one, none of its folders.
 *
 * A credential file inside the working folder, or a credential written inline,
 * is a WARNING and not a refusal: the operator owns this mount and the choice
 * is their own, so the load proceeds and the response names the field
 * ({@link credentialFieldFindings}).
 *
 * Nothing the console cannot edit is dropped. {@link carriedThroughFields}
 * measures which of the document's settings a run composed here does not write,
 * by composing probes and diffing key paths against them rather than restating a
 * list, and the response names them so the operator knows which settings this
 * surface holds without an editor -- the settings the export writes back from
 * the document it opened, the last refusal above holding the list to those.
 */

import fs from "node:fs";
import path from "node:path";

import {
  SensitiveYamlParseError,
  describeYamlSyntaxPosition,
  getDefaultLinkageTerms,
  parseExchangeSpec,
  parseSensitiveYaml,
  safeParseExchangeSpec,
  selectRunRelay,
  snakeizeKey,
} from "@alcove/core";

import {
  namedFieldList,
  refusedDocumentFields,
  refusesUnallocatedServerHost,
  relayUrlRefusalSentences,
} from "@psi/exchangeDocumentRefusal";

import {
  CREDENTIAL_FILE_FIELDS,
  CREDENTIAL_FILE_FIELD_SPELLINGS,
  credentialFileReference,
} from "@jobContract/connectionPathFields";
import {
  JOB_FILE_NAMES,
  composesOpenedConfiguration,
  isJobChannel,
  runsInPlace,
} from "@jobContract/intentSchemas";
import { HANDOFF_SIGNING_IDENTITY_PLACEHOLDER } from "@jobContract/handoffBindPaths";
import { mountedKeyFileFault } from "./mountedKeyFile";
import { readBoundedMountedFile } from "./boundedMountedFile";

import { composeConfigDocument, composeSftpConfigSpec } from "./intentConfig";
import {
  consoleOwnedCredentialField,
  credentialReferencePath,
} from "./consoleOwnedFiles";
import {
  consoleSigningIdentityLocation,
  signingIdentityPath,
} from "./signingIdentity";
import { isPathWithin } from "./pathContainment";
import { jobRendezvousLegs } from "./jobRendezvous";
import { resolveWorkdirFile } from "./workdir";
import { unreadableCredentialFields } from "./credentialReadability";

import type {
  ComposedJobSigningChoice,
  JobExchangeIntentBase,
  JobFiledropExchangeIntent,
  JobSftpExchangeIntent,
} from "@jobContract/intentSchemas";
import type {
  DisclosedExchangeDocument,
  DisclosedFileSyncOptions,
  DisclosedSftpServer,
  InPlaceSigningIdentity,
  OpenedChannel,
} from "@jobContract/disclosedConfiguration";
import type { ExchangeSpec, FileSyncOptions } from "@alcove/core";
import type { CredentialFileField } from "@jobContract/connectionPathFields";
import type { JobSftpServerEntry } from "@jobContract/sftpConnection";
import type { MountedKeyFileFault } from "./mountedKeyFile";
import type { RefusedSftpServer } from "@jobContract/jobCreateRefusal";
import type { RendezvousLeg } from "./jobRendezvous";

/**
 * Upper bound, in bytes, on the configuration file this load will read, applied
 * before the bounded parse. The same cap the browser's own configuration import
 * takes ({@link ../psi/managed/managedCommandLineImport}): both are small
 * operator-held documents.
 */
export const MAX_CONFIGURATION_FILE_BYTES = 1_000_000;

/**
 * Raised when the mounted file is not a configuration the console can open. Its
 * message reaches the operator, so it states what the file holds and what to do
 * about it, naming FIELD NAMES only -- a setting's value can be a credential.
 */
export class ConfigurationLoadRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigurationLoadRefusedError";
  }
}

/** The message reaching the operator when an `alcove.yaml` sits in the mount
 * but the console could not open it as a file -- a permission, a non-regular
 * file, or a read error. Names neither the OS error nor the container path:
 * the operator can see both in their own mount. */
const UNREADABLE_CONFIGURATION_MESSAGE =
  "An alcove.yaml is in your working folder, but the console could not " +
  "read it. Check that it is a regular file with read permission, then " +
  "open it again.";

/** The message reaching the operator when an `alcove.yaml` sits in the mount
 * but exceeds {@link MAX_CONFIGURATION_FILE_BYTES}. */
const OVER_LARGE_CONFIGURATION_MESSAGE =
  "The alcove.yaml in your working folder is too large to be an " +
  "exchange configuration. Check that it is the file Alcove runs " +
  "under, then open it again.";

/** The channels the console opens a configuration on: an allowlist, so a channel
 * a later schema version adds is refused until it is named here. */
const OPENED_CHANNELS: ReadonlySet<string> = new Set<OpenedChannel>([
  "sftp",
  "filedrop",
  "webrtc",
]);

/** The body `GET /api/jobs/config` answers with. `present: false` is a console
 * whose mount holds no configuration, which is the ordinary first run rather
 * than a fault. */
export interface LoadedConfigurationResponse {
  configured: boolean;
  present: boolean;
  document?: DisclosedExchangeDocument;
  carriedThrough: Array<string>;
  /** The credential fields naming a file inside the working folder
   * ({@link CredentialFieldFindings}). */
  warnings: Array<string>;
  /** The credential fields whose value the file states inline. Absent where
   * there are none. */
  inlineCredentials?: Array<string>;
  /** The credential fields naming one of the console's own files, which the
   * run sends as written. Absent where there are none. */
  consoleOwnedCredentials?: Array<string>;
  /** The credential fields naming a file the run cannot read, which the
   * console asks for before the run. Absent where there are none. */
  unreadableCredentials?: Array<string>;
  /** The credential fields the operator supplied for the next run in place of
   * the file's unreadable ones. Absent where there are none. */
  suppliedCredentials?: Array<string>;
  /** The signing paths the file states, as it spells them
   * ({@link signingPathSettings}). Absent where no file was opened. */
  signingPathSettings?: Array<string>;
  /** The shared-folder paths the file states, as it spells them
   * ({@link folderPathSettings}). Absent where no file was opened. */
  folderPathSettings?: Array<string>;
  /** The block's own settings are not sent ({@link namesRelayRegistrar}). */
  relayRegistrarNamed?: true;
  /** The identity file a configuration run in place signs with, as the
   * file spells it ({@link inPlaceSigningIdentityFile}). Absent where the file
   * names none, and for any other configuration. */
  inPlaceSigningIdentity?: InPlaceSigningIdentity;
  /** Why the `.alcove.key` beside the configuration would refuse its run: no
   * file at the name, or one that is not a key file. Absent where the key file
   * is usable. Nothing read from the file is sent. */
  keyFileFault?: MountedKeyFileFault;
}

/**
 * The intent fields every composition probe below states, each optional field
 * among them present, so what the probes measure is the widest document this
 * console composes rather than the narrowest. The column roles and the cleaning
 * pipeline are among them: the columns step edits both and a run here writes
 * what that step holds, so a document stating either is adopted rather than
 * held. Only the composed document's KEYS are read, never these values.
 */
function probeIntentFields(): JobExchangeIntentBase & {
  signing: ComposedJobSigningChoice;
} {
  return {
    linkageTerms: probeLinkageTerms(),
    sharedSecret: "",
    metadata: [
      {
        name: "probe_column",
        type: "other",
        role: "ignored",
        isPayload: false,
      },
    ],
    standardization: [
      { output: "probe_field", input: "probe_column", steps: [] },
    ],
    expectedPartnerDeduplicate: false,
    includeOwnColumns: "all",
    includeMatchingKey: true,
    csvDelimiter: "|",
    retentionDisposition: "composition probe",
    tokenMaxAgeDays: 1,
    side: "acceptor",
    signing: {
      mode: "certificate",
      partnerFingerprint: PROBE_FINGERPRINT,
      partnerPredecessor: {
        fingerprint: PROBE_FINGERPRINT,
        replacedOn: "2000-01-01",
      },
    },
    options: {
      pollIntervalMs: 1000,
      peerTimeoutMs: 1000,
      inactivityTimeoutMs: 1000,
      serverConnectTimeoutMs: 1000,
      maxReconnectAttempts: 1,
      timestampInFilename: true,
      locklessRendezvous: true,
      peerId: "probe",
      retainFiles: true,
      unexpectedFiles: "warn",
      writeWithoutRenaming: true,
      ignoreFilesOlderThanMs: 1000,
    },
  };
}

/** The path a certificate-mode composition names. Server-chosen for every run,
 * so a loaded document's own is not held: a run uses the console's, and
 * the hand-off states the document's own unless the operator converted it
 * ({@link signingPathSettings}). */
const PROBE_IDENTITY_FILE = "/probe/identity.json";

/**
 * An sftp composition over one shape of authored connection, as a validated
 * spec. `server` supplies the shapes that vary: the credential, which core's
 * server schema admits one primary of at a time, and the remote directory,
 * which is either the single `path` or the inbound/outbound pair.
 */
function sftpProbeSpec(server: Partial<JobSftpServerEntry>): ExchangeSpec {
  const intent: JobSftpExchangeIntent = {
    ...probeIntentFields(),
    channel: "sftp",
    options: { ...probeIntentFields().options, connectionPerPoll: true },
  };
  return composeSftpConfigSpec(
    intent,
    {
      host: "probe.invalid",
      port: 22,
      username: "probe",
      hostKeyFingerprint: PROBE_HOST_KEY_FINGERPRINT,
      ...server,
    },
    PROBE_IDENTITY_FILE,
  );
}

/**
 * Every sftp composition this console emits, over the connection shapes the
 * authored entry can hold: a password or a private key with its passphrase,
 * and a single remote directory or the inbound/outbound pair.
 * `keyboard_interactive` rides the password shape, the only one core's schema
 * admits it beside. An invitation's mint composes either shape, so both are
 * settings a composition here writes.
 */
function sftpProbeSpecs(): Array<ExchangeSpec> {
  return [
    sftpProbeSpec({
      path: "/probe",
      password: "@/probe/password",
      keyboardInteractive: true,
    }),
    sftpProbeSpec({
      inboundPath: "/probe/inbound",
      outboundPath: "/probe/outbound",
      privateKey: "@/probe/key",
      privateKeyPassphrase: "@/probe/key-passphrase",
    }),
  ];
}

/**
 * A filedrop composition, in whichever rendezvous form the console was
 * provisioned for. Both are probed: a console with one shared folder composes
 * `path` and a split one composes the `inbound_path`/`outbound_path` pair, and
 * a setting either form emits is one this console writes rather than holds.
 */
function filedropProbeSpec(split: boolean): ExchangeSpec {
  const intent: JobFiledropExchangeIntent = {
    ...probeIntentFields(),
    channel: "filedrop",
  };
  const document = composeConfigDocument(
    intent,
    "/probe/rendezvous",
    split ? "/probe/rendezvous-outbound" : undefined,
    PROBE_IDENTITY_FILE,
  );
  return parseExchangeSpec(
    parseSensitiveYaml(document, "console composition probe"),
  );
}

/** A host-key fingerprint of the canonical shape, for the composition probe
 * alone: core's schema grades the value, and the probe never dials. */
const PROBE_HOST_KEY_FINGERPRINT =
  "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

/** A signing fingerprint of the canonical shape, for the composition probe. */
const PROBE_FINGERPRINT = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

/**
 * The linkage terms the composition probe states: core's own defaults with both
 * halves of `output` on. Only the composed document's KEYS are read, never what
 * they hold.
 */
function probeLinkageTerms(): ExchangeSpec["linkageTerms"] {
  const terms = getDefaultLinkageTerms("composition probe");
  return { ...terms, output: { expectsOutput: true, shareWithPartner: true } };
}

/**
 * The blocks a composition emits KEY BY KEY, so a setting inside one the
 * composition does not emit is held without an editor and belongs in the
 * carried-through notice. Every other block is adopted or held whole -- the
 * linkage terms, the metadata, the standardization pipeline -- and comparing
 * inside one would name a key the composition simply did not need for its
 * probe values.
 */
const BLOCKS_READ_KEY_BY_KEY: ReadonlySet<string> = new Set([
  "connection",
  "connection.server",
  "connection.options",
  "signing",
  "authentication",
]);

/**
 * Every setting a document states, as the FILE spells it: snake_case keys under
 * the path of the block holding them, descending only into the blocks composed
 * key by key ({@link BLOCKS_READ_KEY_BY_KEY}).
 */
function documentKeyPaths(value: unknown, parent = ""): Array<string> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return [];
  return Object.entries(value).flatMap(([key, nested]) => {
    const camelPath = parent === "" ? key : `${parent}.${key}`;
    if (BLOCKS_READ_KEY_BY_KEY.has(camelPath))
      return documentKeyPaths(nested, camelPath);
    return [camelPath.split(".").map(snakeizeKey).join(".")];
  });
}

/**
 * The settings this console's compositions write at all, over every channel and
 * rendezvous form it composes. Measured once off the composers themselves, so a
 * field they stop emitting shows up as held rather than in a restated list that
 * would go on claiming it. A setting here is written at the composition's own
 * value, which in a run for the rendezvous folder and the signing path is
 * the console's own resource rather than anything the document stated.
 */
const COMPOSED_FIELD_PATHS: ReadonlySet<string> = new Set([
  ...sftpProbeSpecs().flatMap((spec) => documentKeyPaths(spec)),
  ...documentKeyPaths(filedropProbeSpec(false)),
  ...documentKeyPaths(filedropProbeSpec(true)),
]);

/**
 * The block a run composes from its own control but a hand-back into a
 * configuration on a channel the console does not conduct has no control for:
 * that save leaves it as the file states it (`handBackSettings` in
 * {@link ./jobManager}). It is therefore left out of
 * {@link COMPOSED_BLOCKS}, and a run's hand-off drops it from its merge base
 * instead (`runHandoffMergeBase` in {@link ./handoff}), so the run's
 * composition decides it there, absent included.
 */
export const RUN_COMPOSED_HAND_BACK_HELD_BLOCK =
  "authentication" as const satisfies keyof ExchangeSpec;

/**
 * The top-level blocks a composition here writes, from the same measure, less
 * {@link RUN_COMPOSED_HAND_BACK_HELD_BLOCK}. Exported for the hand-off's own
 * merge ({@link ./handoff}): the export holds a mounted top-level key only
 * outside this set, since a key inside it is the composition's alone, present
 * or absent as the run composed it -- a setting INSIDE one of these cannot be
 * held, the composition's block replaces it, key for key.
 */
export const COMPOSED_BLOCKS: ReadonlySet<string> = new Set(
  [...COMPOSED_FIELD_PATHS]
    .map((field) => field.split(".")[0])
    .filter((block) => block !== RUN_COMPOSED_HAND_BACK_HELD_BLOCK),
);

/**
 * The document's settings no composition here writes. A `connection` the
 * console does not compose a run over is left out whole: a file run in place
 * keeps its own, as does one on a channel the console does not conduct. On a
 * channel whose own settings the save does not write ({@link isJobChannel}),
 * {@link RUN_COMPOSED_HAND_BACK_HELD_BLOCK} is held rather than composed, since
 * only a run composes it.
 */
function unadoptedFields(document: ExchangeSpec): Array<string> {
  const { channel } = document.connection;
  const composedConnection = composesOpenedConfiguration(channel);
  const ownSettingsSaved = isJobChannel(channel);
  return documentKeyPaths(document)
    .filter((field) => {
      const block = field.split(".")[0];
      if (!composedConnection && block === "connection") return false;
      const composed =
        COMPOSED_FIELD_PATHS.has(field) &&
        (ownSettingsSaved || block !== RUN_COMPOSED_HAND_BACK_HELD_BLOCK);
      return !composed;
    })
    .sort();
}

/** Whether a setting sits inside a block the composition writes whole. */
function insideComposedBlock(field: string): boolean {
  return field.includes(".") && COMPOSED_BLOCKS.has(field.split(".")[0]);
}

/**
 * The document's settings the console's composition never writes and the export
 * keeps unchanged, named as the file spells them and sorted: the settings no
 * form here edits and no run here replaces, which the export writes back from
 * the document it opened.
 *
 * A setting inside a composed block is not among them -- the load refuses such
 * a document ({@link assertHeldSettingsSurvive}), so the name this list states
 * and the setting the export keeps are the same setting.
 */
export function carriedThroughFields(document: ExchangeSpec): Array<string> {
  return unadoptedFields(document).filter(
    (field) => !insideComposedBlock(field),
  );
}

/**
 * Refuse a load whose held setting the export could not write back: it sits
 * inside a block the composition writes, which the export writes over that
 * block whole. Naming it here is the alternative the portable-configuration
 * rule allows to holding it (docs/spec/EXCHANGE_FILE.md, "What a consumer does
 * with a setting it cannot honor"); reporting it as kept and then dropping it
 * is not.
 */
function assertHeldSettingsSurvive(document: ExchangeSpec): void {
  const lost = unadoptedFields(document).filter(insideComposedBlock);
  if (lost.length === 0) return;
  throw new ConfigurationLoadRefusedError(
    "This configuration states " +
      (lost.length === 1 ? "a setting" : "settings") +
      " the console has no control for and cannot write back, because a run " +
      "here writes the block holding " +
      (lost.length === 1 ? "it" : "them") +
      ": " +
      lost.join(", ") +
      ". Run this configuration with Alcove on the command line instead.",
  );
}

/**
 * The records whose ABSENCE is a valid state turning an enforcement off, so a
 * load that could not put one back into the composed document would silently
 * release this party from it (docs/spec/EXCHANGE_FILE.md, "The record that
 * must survive"). Named here as the file spells them; whether the composition
 * still emits each is measured, never assumed.
 */
const RECORDS_THAT_MUST_SURVIVE: ReadonlyArray<string> = [
  "expected_partner_deduplicate",
];

/**
 * Refuse a load that would lose one of {@link RECORDS_THAT_MUST_SURVIVE}: the
 * document states it and this console's composition has no key to put it back
 * in. It cannot be held unchanged instead -- holding a record no run enforces is
 * the same failure one exchange later.
 */
function assertRecordsSurvive(document: ExchangeSpec): void {
  const stated = new Set(documentKeyPaths(document));
  const lost = RECORDS_THAT_MUST_SURVIVE.filter(
    (field) => stated.has(field) && !COMPOSED_FIELD_PATHS.has(field),
  );
  if (lost.length === 0) return;
  throw new ConfigurationLoadRefusedError(
    "This configuration states " +
      (lost.length === 1 ? "a setting" : "settings") +
      " the console cannot run and cannot keep, and each one turns off a " +
      "check this exchange is held to: " +
      lost.join(", ") +
      ". Run this configuration with Alcove on the command line instead.",
  );
}

/**
 * The mounted file's bytes as a document, through the shared sensitive-parse
 * chokepoint (bounded parse; an error names the path, plus the line, column
 * and kind of a syntax error). A file that is not YAML is refused in the
 * console's own words, with the line, column and kind of error the chokepoint
 * reports, and this reaches the operator as the reason the load stopped.
 */
function parsedYaml(source: string): unknown {
  try {
    return parseSensitiveYaml(source, "mounted exchange configuration");
  } catch (error) {
    const position =
      error instanceof SensitiveYamlParseError && error.position !== undefined
        ? `: ${describeYamlSyntaxPosition(error.position)}`
        : "";
    throw new ConfigurationLoadRefusedError(
      `The alcove.yaml in your working folder could not be read as YAML${position}. ` +
        "Check the file for a formatting mistake, then open it again.",
    );
  }
}

/** The document the shared exchange-file schema reads out of the mounted file,
 * refused in the console's own words: the operator edits this file by hand, so
 * a setting it rejects is a line they can fix. The non-throwing parse is what
 * puts a file too deeply nested for the case conversion into the same refusal
 * as a schema violation rather than past this handler: its bound is reported at
 * the document root, which names no line to fix. */
function parsedDocument(raw: unknown): ExchangeSpec {
  const parsed = safeParseExchangeSpec(raw);
  if (parsed.success) return parsed.data;
  const fields = refusedDocumentFields(parsed.error, raw);
  const awaitingServerAddress = refusesUnallocatedServerHost(parsed.error);
  const unallocatedServerHostRemedy =
    "The alcove.yaml in your working folder creates its server when you run " +
    "alcove invite, which writes the server address into the file. Run " +
    "alcove invite with this configuration first, then open it again.";
  if (fields.length === 0 && awaitingServerAddress)
    throw new ConfigurationLoadRefusedError(unallocatedServerHostRemedy);
  if (fields.length === 0)
    throw new ConfigurationLoadRefusedError(
      "The alcove.yaml in your working folder is not an Alcove exchange " +
        "configuration. Check the file, then open it again.",
    );
  throw new ConfigurationLoadRefusedError(
    [
      "The alcove.yaml in your working folder is not a valid Alcove " +
        "configuration. " +
        (fields.length === 1 ? "Fix this setting" : "Fix these settings") +
        " in the file, then open it again: " +
        namedFieldList(fields) +
        ".",
      ...relayUrlRefusalSentences(parsed.error),
      ...(awaitingServerAddress ? [unallocatedServerHostRemedy] : []),
    ].join(" "),
  );
}

/** Refuse a channel outside {@link OPENED_CHANNELS}, naming it as the file
 * spells it and saying where the exchange runs instead. */
function openedChannel(document: ExchangeSpec): OpenedChannel {
  const { channel } = document.connection;
  if (!OPENED_CHANNELS.has(channel))
    throw new ConfigurationLoadRefusedError(
      `This configuration runs over ${channel}, which the console cannot ` +
        "open. Run it with Alcove on the command line instead.",
    );
  return channel;
}

/**
 * Refuse an `authentication` block holding the secret or its expiry. A run of
 * the opened configuration uses the `.alcove.key` beside it, whose secret the
 * CLI rotates at each run, so a secret in the document is a value the run
 * would neither use nor be able to keep. `token_max_age_days` is not
 * refused: the console's max-age control starts from it, and a run composes
 * what that control holds.
 */
function assertNoStatedSecret(document: ExchangeSpec): void {
  const authentication = document.authentication;
  if (authentication === undefined) return;
  const named = [
    ...(authentication.sharedSecret !== undefined ? ["shared_secret"] : []),
    ...(authentication.expires !== undefined ? ["expires"] : []),
  ];
  if (named.length === 0) return;
  throw new ConfigurationLoadRefusedError(
    "This configuration's authentication block states " +
      named.join(" and ") +
      ". The shared secret and its expiry belong in the .alcove.key file " +
      "beside the configuration, not in the configuration itself, so remove " +
      (named.length === 1 ? "that line" : "those lines") +
      " and open it again.",
  );
}

/**
 * What the load says of an sftp document's credential fields, each list named
 * as the file spells the fields and sorted. Names only, never a path or value.
 */
export interface CredentialFieldFindings {
  /** A `@path` naming a file inside the working folder, where the console
   * writes each run's files. */
  inWorkingFolder: Array<string>;
  /** A value written in the file itself, which is in that same folder. */
  inline: Array<string>;
  /** A `@path` naming one of the console's own files
   * ({@link consoleOwnedCredentialField}), whose contents the run sends as
   * the credential. */
  consoleOwned: Array<string>;
  /** A `@path` naming a file the run cannot read
   * ({@link unreadableCredentialFields}). */
  unreadable: Array<string>;
}

/**
 * The credential fields of an sftp document the load warns of
 * ({@link CredentialFieldFindings}). A `@path` is read as a run in place reads
 * it, from the working folder `dataRoot`, so a relative one names a file
 * there; it is compared lexically and through its links where it resolves.
 *
 * Each is a warning rather than a refusal: the credential line is the
 * operator's own, and the run uses it as written. One of the console's own
 * files is named apart so the browser can say what the run sends.
 */
export function credentialFieldFindings(
  document: ExchangeSpec,
  dataRoot: string,
  secretsDir?: string,
): CredentialFieldFindings {
  const findings: CredentialFieldFindings = {
    inWorkingFolder: [],
    inline: [],
    consoleOwned: [],
    unreadable: [],
  };
  const { connection } = document;
  if (connection.channel !== "sftp") return findings;
  const server = connection.server;
  const root = path.resolve(dataRoot);
  findings.unreadable = unreadableCredentialFields(
    documentServerCredentials(document),
    root,
  ).map((field) => CREDENTIAL_FILE_FIELD_SPELLINGS[field].yamlPath);
  const inside = (candidate: string): boolean => {
    if (isPathWithin(root, candidate, "at-or-under")) return true;
    try {
      return isPathWithin(
        fs.realpathSync(root),
        fs.realpathSync(candidate),
        "at-or-under",
      );
    } catch {
      return false;
    }
  };
  for (const field of CREDENTIAL_FILE_FIELDS) {
    const value = server[field];
    if (value === undefined) continue;
    const name = CREDENTIAL_FILE_FIELD_SPELLINGS[field].yamlPath;
    if (credentialFileReference(value) === undefined) {
      findings.inline.push(name);
      continue;
    }
    if (
      consoleOwnedCredentialField(
        { [field]: value },
        root,
        { folder: root, secrets: secretsDir },
        [signingIdentityPath(root)],
      ) !== undefined
    ) {
      findings.consoleOwned.push(name);
      continue;
    }
    const filePath = credentialReferencePath(value, root);
    if (filePath !== undefined && inside(filePath))
      findings.inWorkingFolder.push(name);
  }
  findings.inWorkingFolder.sort();
  findings.inline.sort();
  findings.consoleOwned.sort();
  return findings;
}

/**
 * The signing path a document composed into a job folder states, as the file
 * spells it: the setting a conversion replaces with the console's own
 * identity file. A run of the document unconverted is withheld while it signs,
 * since the console signs only with its own identity; the hand-off states it
 * as read.
 */
export function signingPathSettings(document: ExchangeSpec): Array<string> {
  const { signing } = document;
  if (
    signing === undefined ||
    !composesOpenedConfiguration(document.connection.channel)
  )
    return [];
  return signing.identityFile !== undefined ? ["signing.identity_file"] : [];
}

/**
 * The shared-folder paths a filedrop document composed into a job folder
 * states, as the file spells them: the settings a conversion replaces with
 * the console's mounted folders. None for a document run in place, whose run
 * uses the folders it names.
 */
export function folderPathSettings(document: ExchangeSpec): Array<string> {
  const { connection } = document;
  if (
    connection.channel !== "filedrop" ||
    !composesOpenedConfiguration(connection.channel)
  )
    return [];
  return [
    ...(connection.path !== undefined ? ["connection.path"] : []),
    ...(connection.inboundPath !== undefined
      ? ["connection.inbound_path"]
      : []),
    ...(connection.outboundPath !== undefined
      ? ["connection.outbound_path"]
      : []),
  ];
}

function namesRelayRegistrar(document: ExchangeSpec): boolean {
  const { connection } = document;
  return (
    connection.channel === "webrtc" && connection.relayRegistrar !== undefined
  );
}

/**
 * The TURN urls a run of a webrtc document relays through, listed as the CLI
 * lists them ({@link selectRunRelay}): the document's own `turn` entries'
 * followed by an accepted invitation's. Empty where it names none. A url
 * holds no credential under core's `turn` url rule.
 */
export function relayTurnUrls(document: ExchangeSpec): Array<string> {
  const { connection } = document;
  if (connection.channel !== "webrtc") return [];
  return (selectRunRelay(connection).turn ?? []).map((server) => server.url);
}

/**
 * Whether the run mints a TURN credential for an entry of the document's own
 * `turn` list: the CLI mints one for an entry stating no credential. False
 * where the own entries state every credential themselves, or there are none,
 * whatever the invitation's relay names.
 */
function mintsOwnRelayCredential(document: ExchangeSpec): boolean {
  const { connection } = document;
  if (connection.channel !== "webrtc") return false;
  return (selectRunRelay(connection).turn ?? []).some(
    (server) => server.source === "own" && server.credential === undefined,
  );
}

/** A webrtc connection's coordination server as the `ws://` or `wss://`
 * address the CLI dials: TLS unless `secure: false`, an IPv6 host in
 * brackets, and the root path where the file states none. */
function signalingServerAddress(
  server: MountedWebrtcConnection["server"],
): string {
  const host =
    server.host.includes(":") && !server.host.startsWith("[")
      ? `[${server.host}]`
      : server.host;
  const port = server.port !== undefined ? `:${server.port}` : "";
  return `${server.secure === false ? "ws" : "wss"}://${host}${port}${server.path ?? "/"}`;
}

/** The connection form's own fields, read off an sftp connection. */
function disclosedServer(document: ExchangeSpec): DisclosedSftpServer {
  const { connection } = document;
  if (connection.channel !== "sftp")
    throw new Error("disclosedServer read a connection that is not sftp");
  const server = connection.server;
  return {
    host: server.host,
    ...(server.port !== undefined ? { port: server.port } : {}),
    ...(server.path !== undefined ? { path: server.path } : {}),
    ...(server.inboundPath !== undefined
      ? { inboundPath: server.inboundPath }
      : {}),
    ...(server.outboundPath !== undefined
      ? { outboundPath: server.outboundPath }
      : {}),
    ...(server.username !== undefined ? { username: server.username } : {}),
    ...(server.hostKeyFingerprint !== undefined
      ? { hostKeyFingerprint: server.hostKeyFingerprint }
      : {}),
    ...(server.keyboardInteractive !== undefined
      ? { keyboardInteractive: server.keyboardInteractive }
      : {}),
    ...(server.privateKey !== undefined
      ? { credentialMethod: "private_key" as const }
      : server.password !== undefined
        ? { credentialMethod: "password" as const }
        : {}),
  };
}

/**
 * The `options` block as the browser receives it, named field by field so a
 * field a later {@link FileSyncOptions} version adds reaches no browser until
 * this function states it.
 */
function disclosedOptions(options: FileSyncOptions): DisclosedFileSyncOptions {
  return {
    ...(options.peerTimeoutMs !== undefined
      ? { peerTimeoutMs: options.peerTimeoutMs }
      : {}),
    ...(options.inactivityTimeoutMs !== undefined
      ? { inactivityTimeoutMs: options.inactivityTimeoutMs }
      : {}),
    ...(options.serverConnectTimeoutMs !== undefined
      ? { serverConnectTimeoutMs: options.serverConnectTimeoutMs }
      : {}),
    ...(options.maxReconnectAttempts !== undefined
      ? { maxReconnectAttempts: options.maxReconnectAttempts }
      : {}),
    ...(options.pollIntervalMs !== undefined
      ? { pollIntervalMs: options.pollIntervalMs }
      : {}),
    ...(options.timestampInFilename !== undefined
      ? { timestampInFilename: options.timestampInFilename }
      : {}),
    ...(options.locklessRendezvous !== undefined
      ? { locklessRendezvous: options.locklessRendezvous }
      : {}),
    ...(options.peerId !== undefined ? { peerId: options.peerId } : {}),
    ...(options.retainFiles !== undefined
      ? { retainFiles: options.retainFiles }
      : {}),
    ...(options.unexpectedFiles !== undefined
      ? { unexpectedFiles: options.unexpectedFiles }
      : {}),
    ...(options.connectionPerPoll !== undefined
      ? { connectionPerPoll: options.connectionPerPoll }
      : {}),
    ...(options.writeWithoutRenaming !== undefined
      ? { writeWithoutRenaming: options.writeWithoutRenaming }
      : {}),
    ...(options.ignoreFilesOlderThanMs !== undefined
      ? { ignoreFilesOlderThanMs: options.ignoreFilesOlderThanMs }
      : {}),
  };
}

/**
 * The parsed document as the browser receives it. An explicit mapping rather
 * than a strip of the parsed object: every disclosed field is written here by
 * name, so a credential, a container path, or a field a later schema version
 * adds reaches no browser until this function states it.
 */
export function disclosedDocument(
  document: ExchangeSpec,
): DisclosedExchangeDocument {
  const { connection } = document;
  const options: FileSyncOptions | undefined =
    connection.channel === "sftp" || connection.channel === "filedrop"
      ? connection.options
      : undefined;
  return {
    channel: openedChannel(document),
    ...(connection.channel === "sftp"
      ? { server: disclosedServer(document) }
      : {}),
    ...(connection.channel === "webrtc"
      ? { signalingServer: signalingServerAddress(connection.server) }
      : {}),
    ...(relayTurnUrls(document).length > 0
      ? { relayTurnUrls: relayTurnUrls(document) }
      : {}),
    ...(connection.channel === "webrtc" &&
    connection.allowedRelays !== undefined
      ? { allowedRelays: connection.allowedRelays }
      : {}),
    ...(mintsOwnRelayCredential(document)
      ? { relayCredentialMinted: true as const }
      : {}),
    ...(options !== undefined ? { options: disclosedOptions(options) } : {}),
    linkageTerms: document.linkageTerms,
    ...(document.metadata !== undefined ? { metadata: document.metadata } : {}),
    ...(document.standardization !== undefined
      ? { standardization: document.standardization }
      : {}),
    ...(document.expectedPartnerDeduplicate !== undefined
      ? { expectedPartnerDeduplicate: document.expectedPartnerDeduplicate }
      : {}),
    ...(document.includeOwnColumns !== undefined
      ? { includeOwnColumns: document.includeOwnColumns }
      : {}),
    ...(document.includeMatchingKey !== undefined
      ? { includeMatchingKey: document.includeMatchingKey }
      : {}),
    ...(document.csvDelimiter !== undefined
      ? { csvDelimiter: document.csvDelimiter }
      : {}),
    ...(document.retentionDisposition !== undefined
      ? { retentionDisposition: document.retentionDisposition }
      : {}),
    ...(document.signing !== undefined
      ? {
          signing: {
            mode: document.signing.mode,
            ...(document.signing.partnerFingerprint !== undefined
              ? { partnerFingerprint: document.signing.partnerFingerprint }
              : {}),
          },
        }
      : {}),
    ...(document.authentication?.tokenMaxAgeDays !== undefined
      ? { tokenMaxAgeDays: document.authentication.tokenMaxAgeDays }
      : {}),
  };
}

/**
 * Read one configuration document from its source text: the sensitive-parse
 * chokepoint, the shared schema, then the console's own refusals.
 *
 * @throws {ConfigurationLoadRefusedError} when the file is not a configuration
 *   the console can open.
 */
export function mountedConfigurationDocument(source: string): ExchangeSpec {
  return openedConfiguration(source);
}

/** The document {@link mountedConfigurationDocument} reads. */
function openedConfiguration(source: string): ExchangeSpec {
  const raw = parsedYaml(source);
  const document = parsedDocument(raw);
  openedChannel(document);
  assertNoStatedSecret(document);
  assertRecordsSurvive(document);
  assertHeldSettingsSurvive(document);
  return document;
}

/**
 * The same read as a response body: the settings the authoring forms edit and
 * the ones the console holds without an editor. No credential warning: that
 * reads the working folder ({@link openMountedConfiguration}).
 *
 * @throws {ConfigurationLoadRefusedError} when the file is not a configuration
 *   the console can open.
 */
export function readMountedConfiguration(
  source: string,
): LoadedConfigurationResponse {
  return responseFor(openedConfiguration(source));
}

/** The response body stating an opened document. */
function responseFor(document: ExchangeSpec): LoadedConfigurationResponse {
  return {
    configured: true,
    present: true,
    document: disclosedDocument(document),
    carriedThrough: carriedThroughFields(document),
    warnings: [],
    signingPathSettings: signingPathSettings(document),
    folderPathSettings: folderPathSettings(document),
    ...(namesRelayRegistrar(document)
      ? { relayRegistrarNamed: true as const }
      : {}),
  };
}

/**
 * The configuration the operator opened, as the server keeps it for the run
 * that follows: the bytes the open read, and the document they parse to where
 * the console conducts its channel (undefined on another, whose run the
 * browser withholds).
 */
export interface OpenedMountedConfiguration {
  source: string;
  document: ExchangeSpec | undefined;
}

/**
 * Open the configuration mounted at `<dataRoot>/alcove.yaml`: the response
 * body, and the configuration as opened, which a run of it composes from
 * rather than from a later read of the mount. An absent file is
 * `present: false` and no error: a console whose operator has authored nothing
 * yet is the ordinary first run. A file that IS there but the load cannot open
 * -- unreadable, not a regular file, or over the size cap -- is refused ahead of
 * the parse instead of reported as absent, so the operator is told there is
 * something in the folder to fix rather than being pointed at authoring a
 * configuration that already exists.
 *
 * A configuration run in place states the identity file it signs with,
 * placed among the console's own identity locations under `dataRoot` and
 * `secretsDir` ({@link consoleSigningIdentityLocation}), and its credential
 * fields are named as {@link credentialFieldFindings} finds them.
 *
 * @throws {ConfigurationLoadRefusedError} when the file is not a configuration
 *   the console can open.
 */
export function openMountedConfiguration(
  dataRoot: string,
  secretsDir?: string,
): {
  response: LoadedConfigurationResponse;
  opened: OpenedMountedConfiguration | undefined;
} {
  const source = mountedConfigurationSource(dataRoot);
  if (source === null)
    return {
      response: {
        configured: true,
        present: false,
        carriedThrough: [],
        warnings: [],
      },
      opened: undefined,
    };
  const document = openedConfiguration(source);
  const { channel } = document.connection;
  const keyFileFault =
    isJobChannel(channel) || runsInPlace(channel)
      ? mountedKeyFileFault(dataRoot, document.keyStore !== undefined)
      : undefined;
  const identityFile = runsInPlaceHere(document)
    ? inPlaceSigningIdentityFile(document)
    : undefined;
  const consoleLocation =
    identityFile === undefined
      ? undefined
      : consoleSigningIdentityLocation(identityFile, { dataRoot, secretsDir });
  const credentials = credentialFieldFindings(document, dataRoot, secretsDir);
  return {
    response: {
      ...responseFor(document),
      warnings: credentials.inWorkingFolder,
      ...(credentials.inline.length > 0
        ? { inlineCredentials: credentials.inline }
        : {}),
      ...(credentials.consoleOwned.length > 0
        ? { consoleOwnedCredentials: credentials.consoleOwned }
        : {}),
      ...(credentials.unreadable.length > 0
        ? { unreadableCredentials: credentials.unreadable }
        : {}),
      ...(keyFileFault !== undefined ? { keyFileFault } : {}),
      ...(identityFile !== undefined
        ? {
            inPlaceSigningIdentity: {
              identityFile,
              ...(consoleLocation !== undefined ? { consoleLocation } : {}),
            },
          }
        : {}),
    },
    opened: {
      source,
      document: isJobChannel(document.connection.channel)
        ? document
        : undefined,
    },
  };
}

/**
 * {@link openMountedConfiguration}'s response body alone.
 *
 * @throws {ConfigurationLoadRefusedError} when the file is not a configuration
 *   the console can open.
 */
export function loadMountedConfiguration(
  dataRoot: string,
  secretsDir?: string,
): LoadedConfigurationResponse {
  return openMountedConfiguration(dataRoot, secretsDir).response;
}

/**
 * The mounted `alcove.yaml` as it is now, read through the sensitive-parse
 * chokepoint and the shared schema alone: the document the CLI would load
 * from it, whoever wrote it. Null where the mount holds no such file.
 *
 * @throws {ConfigurationLoadRefusedError} when a file is there and is not a
 *   configuration the schema reads.
 */
export function mountedExchangeDocument(
  dataRoot: string,
): { source: string; document: ExchangeSpec } | null {
  const source = mountedConfigurationSource(dataRoot);
  if (source === null) return null;
  return { source, document: parsedDocument(parsedYaml(source)) };
}

/**
 * Whether the mount still holds, byte for byte, the configuration opened from
 * `openedSource`. A file removed, unreadable, or changed in any byte is not.
 */
export function mountedConfigurationUnchanged(
  dataRoot: string,
  openedSource: string,
): boolean {
  try {
    return mountedConfigurationSource(dataRoot) === openedSource;
  } catch (error) {
    if (error instanceof ConfigurationLoadRefusedError) return false;
    throw error;
  }
}

/**
 * The mounted configuration's bytes, or null where the mount holds no such file
 * at all.
 *
 * Read through {@link readBoundedMountedFile}: an open failure other than
 * `ENOENT` -- including a permission denied that a `stat` would have missed --
 * is the unreadable refusal, as is anything at the name that is not a regular
 * file.
 *
 * @throws {ConfigurationLoadRefusedError} when a file IS there and the console
 *   cannot read it -- unreadable, not a regular file, or over the size cap.
 */
function mountedConfigurationSource(dataRoot: string): string | null {
  const filePath = resolveWorkdirFile(dataRoot, JOB_FILE_NAMES.config);
  if (filePath === null) return null;
  const read = readBoundedMountedFile(filePath, MAX_CONFIGURATION_FILE_BYTES);
  switch (read.outcome) {
    case "read":
      return read.source;
    case "absent":
      return null;
    case "unreadable":
      throw new ConfigurationLoadRefusedError(UNREADABLE_CONFIGURATION_MESSAGE);
    case "over-large":
      throw new ConfigurationLoadRefusedError(OVER_LARGE_CONFIGURATION_MESSAGE);
  }
}

/** A webrtc configuration's connection. */
type MountedWebrtcConnection = Extract<
  ExchangeSpec["connection"],
  { channel: "webrtc" }
>;

/** Whether the console runs `document` in place ({@link runsInPlace}). */
export function runsInPlaceHere(document: ExchangeSpec): boolean {
  return runsInPlace(document.connection.channel);
}

/**
 * The `signing.identity_file` a document names, as the file spells it, in any
 * mode: a save turning the signed receipt on keeps it. Undefined where it names
 * none or the hand-off's placeholder, which names no file this console has.
 */
export function inPlaceSigningIdentityFile(
  document: ExchangeSpec,
): string | undefined {
  const identityFile = document.signing?.identityFile;
  return identityFile === HANDOFF_SIGNING_IDENTITY_PLACEHOLDER
    ? undefined
    : identityFile;
}

/**
 * The mounted configuration a run here runs in place over `channel`, read as
 * it is now: the bytes of the document, and the `signing.identity_file` it
 * names where it signs in `certificate` mode, as the file spells it,
 * whether it names a `key_store`, and the credential fields its sftp server
 * states, from the bytes the CLI child reads, a link followed, with the
 * server's identity ({@link sftpServerIdentity}) where it is an sftp file,
 * and the shared folders it names where it is a filedrop file
 * ({@link RunSharedFolders}). Undefined for any other mount -- no file, one
 * the console cannot open, or another channel.
 */
export function mountedInPlaceConfiguration(
  dataRoot: string,
  channel: "webrtc" | "sftp" | "filedrop",
):
  | {
      source: string;
      certificateIdentityFile?: string;
      namesKeyStore: boolean;
      serverCredentials: Partial<Record<CredentialFileField, string>>;
      serverIdentity?: string;
      server?: RefusedSftpServer;
      sharedFolders?: RunSharedFolders;
    }
  | undefined {
  let source: string | null;
  let document: ExchangeSpec;
  try {
    source = mountedConfigurationSource(dataRoot);
    if (source === null) return undefined;
    document = mountedConfigurationDocument(source);
  } catch (error) {
    if (error instanceof ConfigurationLoadRefusedError) return undefined;
    throw error;
  }
  if (document.connection.channel !== channel) return undefined;
  const { signing } = document;
  const namesKeyStore = document.keyStore !== undefined;
  const serverCredentials = documentServerCredentials(document);
  const server = sftpServerOf(document);
  const serverIdentity =
    server === undefined ? undefined : sftpServerIdentity(server);
  const sharedFolders = sharedFoldersOf(document);
  return {
    source,
    ...(signing?.mode === "certificate" && signing.identityFile !== undefined
      ? { certificateIdentityFile: signing.identityFile }
      : {}),
    namesKeyStore,
    serverCredentials,
    ...(serverIdentity !== undefined ? { serverIdentity } : {}),
    ...(server !== undefined ? { server } : {}),
    ...(sharedFolders !== undefined ? { sharedFolders } : {}),
  };
}

/**
 * The shared folders a filedrop run reads and writes, each with the leg it
 * is, and the two of its options the console's pre-run checks read: a file
 * run in place states them, and the console's own mounts are any other run's.
 */
export interface RunSharedFolders {
  legs: Array<[string, RendezvousLeg]>;
  retainFiles: boolean;
  peerId?: string;
}

/** {@link RunSharedFolders} of a filedrop document, as the file states
 * them; undefined for any other channel. */
function sharedFoldersOf(document: ExchangeSpec): RunSharedFolders | undefined {
  const { connection } = document;
  if (connection.channel !== "filedrop") return undefined;
  const legs =
    connection.path !== undefined
      ? jobRendezvousLegs(connection.path, undefined)
      : jobRendezvousLegs(connection.inboundPath, connection.outboundPath);
  const peerId = connection.options?.peerId;
  return {
    legs,
    retainFiles: connection.options?.retainFiles === true,
    ...(peerId !== undefined ? { peerId } : {}),
  };
}

/** The server an sftp document connects to, as its host, port, and username;
 * undefined for any other channel. */
function sftpServerOf(document: ExchangeSpec): RefusedSftpServer | undefined {
  const { connection } = document;
  if (connection.channel !== "sftp") return undefined;
  const { host, port, username } = connection.server;
  return {
    host,
    ...(port !== undefined ? { port } : {}),
    ...(username !== undefined ? { username } : {}),
  };
}

/** `server` as one comparable string of its host, port, and username. */
function sftpServerIdentity({
  host,
  port,
  username,
}: RefusedSftpServer): string {
  return JSON.stringify([host, port ?? null, username ?? null]);
}

/** The credential fields an sftp document's server block states; empty for
 * any other channel. */
function documentServerCredentials(
  document: ExchangeSpec,
): Partial<Record<CredentialFileField, string>> {
  const { connection } = document;
  const credentials: Partial<Record<CredentialFileField, string>> = {};
  if (connection.channel !== "sftp") return credentials;
  for (const field of CREDENTIAL_FILE_FIELDS) {
    const value = connection.server[field];
    if (value !== undefined) credentials[field] = value;
  }
  return credentials;
}

/**
 * The mounted configuration a hand-back is written over: the document the
 * operator opened on a channel the console does not compose into a job folder,
 * read again at the moment of the write so the connection it keeps is the one
 * the file holds now.
 *
 * @throws {ConfigurationLoadRefusedError} when the mount holds no configuration,
 *   one the console cannot open, or one on a channel the console runs itself --
 *   a file changed on disk since it was opened.
 */
export function mountedUnconductedDocument(dataRoot: string): ExchangeSpec {
  const source = mountedConfigurationSource(dataRoot);
  if (source === null)
    throw new ConfigurationLoadRefusedError(
      "Your working folder no longer holds an alcove.yaml to save these " +
        "changes to. Put the configuration back, then open it again.",
    );
  const document = mountedConfigurationDocument(source);
  const { channel } = document.connection;
  if (isJobChannel(channel))
    throw new ConfigurationLoadRefusedError(
      `The alcove.yaml in your working folder has changed since you opened ` +
        `it, and runs over ${channel} now. Close the configuration and open ` +
        "it again.",
    );
  return document;
}
