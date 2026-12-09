import {
  parseExchangeSpec,
  serializeExchangeDocument,
  snakeizeKey,
} from "@alcove/core";

import {
  CREDENTIAL_FILE_FIELDS,
  CREDENTIAL_FILE_FIELD_SPELLINGS,
  FILEDROP_FOLDER_FIELDS,
  HANDOFF_CREDENTIAL_PATH_PLACEHOLDER,
  HANDOFF_PASSPHRASE_PATH_PLACEHOLDER,
  composedCredentialFields,
  credentialFileReference,
} from "@jobContract/connectionPathFields";
import {
  HANDOFF_INBOUND_DIRECTORY_PLACEHOLDER,
  HANDOFF_LOG_FILE_NAME,
  HANDOFF_OUTBOUND_DIRECTORY_PLACEHOLDER,
  HANDOFF_SHARED_DIRECTORY_PLACEHOLDER,
  HANDOFF_SIGNING_IDENTITY_PLACEHOLDER,
  bindPathsIn,
  credentialBindPaths,
  uniqueAbsoluteBindPaths,
} from "@jobContract/handoffBindPaths";

import { isAcceptanceIntent, isJobChannel } from "@jobContract/intentSchemas";

import {
  COMPOSED_BLOCKS,
  RUN_COMPOSED_HAND_BACK_HELD_BLOCK,
} from "./configLoad";

import { zeroSetupOptionsArgv, zeroSetupSftpArgv } from "./intentArgv";

import {
  composeFiledropConfigSpec,
  composeSftpConfigSpec,
} from "./intentConfig";

import type { ExchangeSpec, SigningConfig } from "@alcove/core";
import type {
  JobAcceptanceIntent,
  JobConfigurationHandBack,
  JobCreateIntent,
  JobExchangeIntent,
  JobHandBackSigning,
  JobWebrtcExchangeIntent,
  JobZeroSetupIntent,
} from "@jobContract/intentSchemas";

import type {
  CredentialFileField,
  FiledropConnection,
  FiledropFolderField,
} from "@jobContract/connectionPathFields";
import type {
  HandoffPathsAsRead,
  HandoffSigningSetting,
  JobHandoff,
  JobHandoffTemplate,
} from "@jobContract/jobHandoff";
import type { HandoffBindPath } from "@jobContract/handoffBindPaths";
import type { JobSftpServerEntry } from "@jobContract/sftpConnection";

export {
  HANDOFF_CREDENTIAL_PATH_PLACEHOLDER,
  HANDOFF_INBOUND_DIRECTORY_PLACEHOLDER,
  HANDOFF_OUTBOUND_DIRECTORY_PLACEHOLDER,
  HANDOFF_PASSPHRASE_PATH_PLACEHOLDER,
  HANDOFF_SHARED_DIRECTORY_PLACEHOLDER,
  HANDOFF_SIGNING_IDENTITY_PLACEHOLDER,
};

/** The placeholder the filedrop shared folder is shown as in a zero-setup
 * command's `file://` locator (the CLI requires the three-slash URL form for a
 * filedrop positional). */
export const HANDOFF_SHARED_DIRECTORY_URL_PLACEHOLDER =
  "file:///path/to/your/shared-directory";

/** The placeholder the inbound mount is shown as in a zero-setup command's
 * `file://` locator, the split counterpart to
 * {@link HANDOFF_SHARED_DIRECTORY_URL_PLACEHOLDER}. */
export const HANDOFF_INBOUND_DIRECTORY_URL_PLACEHOLDER =
  "file:///path/to/your/inbound-directory";

/** The input positional a template names for a run whose input was uploaded
 * rather than picked from the work-input folder by name. */
const HANDOFF_UPLOADED_INPUT_NAME = "input.csv";

/** The output positional both templates end on: the folder the run starts in
 * (docs/spec/EXCHANGE_RECORD.md, Result file name). */
export const HANDOFF_OUTPUT_FOLDER = "./";

/** The flags and positionals both templates end on. */
function handoffRunArgs(intent: JobCreateIntent): Array<string> {
  return [
    `--log-file=${HANDOFF_LOG_FILE_NAME}`,
    handoffInputPositional(
      intent.inputFile?.name ?? HANDOFF_UPLOADED_INPUT_NAME,
    ),
    HANDOFF_OUTPUT_FOLDER,
  ];
}

/** `name` as a positional the CLI reads as a file rather than a flag: a name
 * starting with `-` is given a leading `./`. */
function handoffInputPositional(name: string): string {
  return name.startsWith("-") ? `./${name}` : name;
}

/**
 * Rebuild the authored SFTP server entry with every container-internal
 * credential `@path` replaced by a placeholder, keeping every portable field
 * verbatim (host, port, username, the REMOTE working directories, the
 * host-key fingerprint, the keyboard-interactive toggle). Constructed
 * field-by-field, never by spreading the entry, so no real credential
 * `@path` and no future field can ride along. The remote directories are on
 * the partner's SFTP server and identical on any machine, so they stay;
 * only the LOCAL credential files differ per machine.
 */
function placeholderServerEntry(entry: JobSftpServerEntry): JobSftpServerEntry {
  const sanitized: JobSftpServerEntry = {
    host: entry.host,
    ...(entry.port !== undefined ? { port: entry.port } : {}),
    ...(entry.username !== undefined ? { username: entry.username } : {}),
    ...(entry.path !== undefined ? { path: entry.path } : {}),
    ...(entry.inboundPath !== undefined
      ? { inboundPath: entry.inboundPath }
      : {}),
    ...(entry.outboundPath !== undefined
      ? { outboundPath: entry.outboundPath }
      : {}),
    ...(entry.keyboardInteractive !== undefined
      ? { keyboardInteractive: entry.keyboardInteractive }
      : {}),
    hostKeyFingerprint: entry.hostKeyFingerprint,
  };
  for (const { field } of composedCredentialFields(entry))
    sanitized[field] = CREDENTIAL_FILE_FIELD_SPELLINGS[field].placeholder;
  return sanitized;
}

/** Each credential field of `credentials` stated as an `@path`, set to its
 * placeholder. */
function placeholderCredentials(
  credentials: Partial<Record<CredentialFileField, string>>,
): Partial<Record<CredentialFileField, string>> {
  const placeholdered: Partial<Record<CredentialFileField, string>> = {};
  for (const { field, value } of composedCredentialFields(credentials))
    if (credentialFileReference(value) !== undefined)
      placeholdered[field] = CREDENTIAL_FILE_FIELD_SPELLINGS[field].placeholder;
  return placeholdered;
}

/** An exchange whose hand-off states a recomposed `alcove.yaml`. */
type TemplatedExchangeIntent = Exclude<
  JobExchangeIntent,
  JobWebrtcExchangeIntent | JobAcceptanceIntent
>;

/**
 * The hand-off of a run over the working folder's `alcove.yaml` and
 * `.alcove.key` -- every webrtc run's, and an inviter's run over its minted
 * pair -- the `alcove exchange` command alone, run on the two files as they
 * stand. The CLI rotates the key and records the partner's pin in them, so no
 * recomposed template states what the next run needs. Each path the file
 * names on this console -- an sftp credential, the shared folders, the
 * signing identity -- is named by the placeholder the panel has the operator
 * set it to.
 */
function workingFolderHandoff(
  intent: JobExchangeIntent,
  {
    credentialPasted,
    filedropSplit,
    credentials,
  }: {
    credentialPasted: boolean;
    filedropSplit: boolean;
    credentials: Partial<Record<CredentialFileField, string>>;
  },
): JobHandoff {
  const usedSigningIdentity = intent.signing?.mode === "certificate";
  const connectionPaths =
    intent.channel === "sftp"
      ? credentialBindPaths(placeholderCredentials(credentials))
      : intent.channel === "filedrop"
        ? (filedropSplit
            ? [
                HANDOFF_INBOUND_DIRECTORY_PLACEHOLDER,
                HANDOFF_OUTBOUND_DIRECTORY_PLACEHOLDER,
              ]
            : [HANDOFF_SHARED_DIRECTORY_PLACEHOLDER]
          ).map((path) => ({ path, readOnly: false }))
        : [];
  return {
    mode: "exchange",
    channel: intent.channel,
    usedKeyFile: true,
    keyFileBesideConfiguration: true,
    credentialPasted: intent.channel === "sftp" && credentialPasted,
    usedSigningIdentity,
    pathsAsRead: NO_PATHS_AS_READ,
    bindPaths: uniqueAbsoluteBindPaths([
      ...connectionPaths,
      ...(usedSigningIdentity
        ? [{ path: HANDOFF_SIGNING_IDENTITY_PLACEHOLDER, readOnly: true }]
        : []),
    ]),
    template: {
      kind: "workingFolder",
      argv: ["alcove", "exchange", ...handoffRunArgs(intent)],
    },
  };
}

/**
 * The exchange mode's portable template: the `alcove.yaml` text of
 * `handoffSpec` ({@link exchangeHandoffSpec}), beside the command that runs
 * it. The command ends on the same input/output positionals as the zero-setup
 * command, and names no config or key file: the panel has both copied into the
 * folder the command runs in.
 */
function buildExchangeHandoffTemplate(
  intent: JobExchangeIntent,
  handoffSpec: ExchangeSpec,
  mountedDocument: ExchangeSpec | undefined,
): JobHandoffTemplate {
  return {
    kind: "config",
    yaml: handoffConfigDocument(handoffSpec, mountedDocument),
    argv: ["alcove", "exchange", ...handoffRunArgs(intent)],
  };
}

/**
 * The exchange mode's composed blocks as the template states them, through the
 * SAME compose functions the live run used, so linkage terms, metadata,
 * standardization, and connection fields are byte-for-byte what ran, with
 * only the container paths substituted first (a placeholder-credential
 * server entry on sftp, a placeholder rendezvous path on filedrop, and
 * {@link HANDOFF_SIGNING_IDENTITY_PLACEHOLDER} as the signing path on both).
 * Recomposing, rather than reading and munging the on-disk file, keeps the
 * container path out by construction. An unconverted opened document's own
 * paths are then put back ({@link withPathsAsRead}); the held settings outside
 * these blocks are merged in by {@link handoffConfigDocument}.
 */
function exchangeHandoffSpec(
  intent: TemplatedExchangeIntent,
  serverEntry: JobSftpServerEntry | undefined,
  filedropSplit: boolean,
  mountedDocument: ExchangeSpec | undefined,
  mountedDocumentConverted: boolean,
): ExchangeSpec {
  const composed = composedHandoffSpec(intent, serverEntry, filedropSplit);
  return mountedDocument === undefined || mountedDocumentConverted
    ? composed
    : withPathsAsRead(composed, mountedDocument, intent);
}

/**
 * The settings a `certificate`-mode signing block in `handoffSpec` lacks, of
 * the two the CLI refuses the block without before it exchanges anything:
 * `linkage_terms.identity` (core's `assertCertificateModeNamesLocalParty`)
 * and `signing.identity_file` (the exchange command's
 * `assertSigningIdentityNamed`). Each test is the one its refusal makes.
 */
function unsetCertificateSigningSettings(
  handoffSpec: ExchangeSpec,
): Array<HandoffSigningSetting> {
  const { signing, linkageTerms } = handoffSpec;
  if (signing?.mode !== "certificate") return [];
  const unset: Array<HandoffSigningSetting> = [];
  if (linkageTerms.identity === undefined) unset.push("linkage_terms.identity");
  if (signing.identityFile === undefined) unset.push("signing.identity_file");
  return unset;
}

/**
 * Which paths `handoffSpec` states as the opened configuration read them. A
 * path is as read when it is stated and is not the placeholder for its field:
 * the placeholders are the only other value the composition writes there, and
 * a file that itself names a placeholder still needs setting.
 */
function pathsAsReadIn(handoffSpec: ExchangeSpec): HandoffPathsAsRead {
  const { connection, signing } = handoffSpec;
  const credentialPaths =
    connection.channel === "sftp"
      ? CREDENTIAL_FILE_FIELDS.map((field) => connection.server[field]).filter(
          (value) => value !== undefined,
        )
      : [];
  const folderPaths =
    connection.channel === "filedrop"
      ? FILEDROP_FOLDER_FIELDS.map((field) => connection[field]).filter(
          (value) => value !== undefined,
        )
      : [];
  return {
    credential: statedAndNoneIn(credentialPaths, [
      HANDOFF_CREDENTIAL_PATH_PLACEHOLDER,
      HANDOFF_PASSPHRASE_PATH_PLACEHOLDER,
    ]),
    sharedDirectory: statedAndNoneIn(folderPaths, [
      HANDOFF_SHARED_DIRECTORY_PLACEHOLDER,
      HANDOFF_INBOUND_DIRECTORY_PLACEHOLDER,
      HANDOFF_OUTBOUND_DIRECTORY_PLACEHOLDER,
    ]),
    signing:
      signing?.identityFile !== undefined &&
      signing.identityFile !== HANDOFF_SIGNING_IDENTITY_PLACEHOLDER,
  };
}

/** Whether `values` is non-empty and holds none of `placeholders`. */
function statedAndNoneIn(
  values: ReadonlyArray<string>,
  placeholders: ReadonlyArray<string>,
): boolean {
  return (
    values.length > 0 && values.every((value) => !placeholders.includes(value))
  );
}

/** The paths a zero-setup template states: placeholders only. */
const NO_PATHS_AS_READ: HandoffPathsAsRead = {
  credential: false,
  sharedDirectory: false,
  signing: false,
};

/**
 * The composition with the paths an unconverted opened document read put back:
 * the shared folder or folder pair, where the run kept the document's filedrop
 * channel, each sftp credential `@path` ({@link withCredentialPathsAsRead}),
 * and the document's signing block exactly as read for a run that
 * signs nothing. The run's receipt mode is the run's choice; the hand-off is
 * the operator's file, so a path and a mode of theirs stay theirs until they
 * convert it. A signed run reaches here only for a document stating no signing
 * path (the create refuses the rest), and gets the block
 * {@link handBackSigning} writes for it.
 */
function withPathsAsRead(
  composed: ExchangeSpec,
  mountedDocument: ExchangeSpec,
  intent: JobExchangeIntent,
): ExchangeSpec {
  const { signing: _composedSigning, ...rest } = composed;
  const signing =
    intent.signing?.mode === "certificate"
      ? handBackSigning(
          { mode: "certificate" },
          mountedDocument.signing,
          undefined,
        )
      : mountedDocument.signing;
  const read = mountedDocument.connection;
  const connection =
    composed.connection.channel === "filedrop" && read.channel === "filedrop"
      ? { ...withoutFolderPaths(composed.connection), ...folderPathsOf(read) }
      : composed.connection.channel === "sftp" && read.channel === "sftp"
        ? {
            ...composed.connection,
            server: withCredentialPathsAsRead(
              composed.connection.server,
              read.server,
            ),
          }
        : composed.connection;
  return {
    ...rest,
    connection,
    ...(signing !== undefined ? { signing } : {}),
  };
}

/** An sftp server, as core's spec types it. */
type SftpServer = Extract<
  ExchangeSpec["connection"],
  { channel: "sftp" }
>["server"];

/**
 * The composed server with each credential field it states set to the
 * `@path` the read server states for that field. A field the read server
 * leaves out, or states as an inline value, keeps its placeholder: an inline
 * value is the credential itself, which no template holds, and carrying only
 * fields the composition states keeps the sign-in method the run used.
 */
function withCredentialPathsAsRead(
  composed: SftpServer,
  read: SftpServer,
): SftpServer {
  const server = { ...composed };
  for (const field of CREDENTIAL_FILE_FIELDS) {
    const readPath = credentialFileReference(read[field]);
    if (server[field] !== undefined && readPath !== undefined)
      server[field] = `@${readPath}`;
  }
  return server;
}

/** A filedrop connection with neither folder form, for a read one to fill. */
function withoutFolderPaths(
  connection: FiledropConnection,
): FiledropConnection {
  const { path, inboundPath, outboundPath, ...rest } = connection;
  return rest;
}

/** The folder form a filedrop connection states, whichever of the two. */
function folderPathsOf(
  connection: FiledropConnection,
): Pick<FiledropConnection, FiledropFolderField> {
  const paths: Pick<FiledropConnection, FiledropFolderField> = {};
  for (const field of FILEDROP_FOLDER_FIELDS) {
    const value = connection[field];
    if (value !== undefined) paths[field] = value;
  }
  return paths;
}

/** The composition the template states, over the placeholder paths above. */
function composedHandoffSpec(
  intent: TemplatedExchangeIntent,
  serverEntry: JobSftpServerEntry | undefined,
  filedropSplit: boolean,
): ExchangeSpec {
  if (intent.channel === "sftp") {
    if (serverEntry === undefined)
      throw new Error("sftp handoff reached compose without a resolved server");
    return composeSftpConfigSpec(
      intent,
      placeholderServerEntry(serverEntry),
      HANDOFF_SIGNING_IDENTITY_PLACEHOLDER,
    );
  }
  return filedropSplit
    ? composeFiledropConfigSpec(
        intent,
        HANDOFF_INBOUND_DIRECTORY_PLACEHOLDER,
        HANDOFF_OUTBOUND_DIRECTORY_PLACEHOLDER,
        HANDOFF_SIGNING_IDENTITY_PLACEHOLDER,
      )
    : composeFiledropConfigSpec(
        intent,
        HANDOFF_SHARED_DIRECTORY_PLACEHOLDER,
        undefined,
        HANDOFF_SIGNING_IDENTITY_PLACEHOLDER,
      );
}

/**
 * The template's `alcove.yaml` text: core's
 * {@link serializeExchangeDocument}, the writer the CLI's own `saveConfig`
 * uses, over the composition -- so the file an operator takes to the command
 * line is the file Alcove itself would write for the same settings, guidance
 * comments included.
 *
 * A run composed from a configuration the operator opened off the mount merges
 * the mounted document's top-level keys OUTSIDE {@link COMPOSED_BLOCKS} (the
 * settings the console has no editor for, held unchanged) with the composed
 * document (every block the composition emits, whole -- the connection, the
 * linkage terms, the signing paths, each already placeholdered above or, for
 * a document the operator did not convert, put back as read). A block
 * in {@link COMPOSED_BLOCKS} the composition did not write for this run -- an
 * operator who converted a mounted `signing` block and turned signing off in
 * the console -- is therefore absent from the export rather than surviving
 * from the mount: the composition's absence is itself the operator's edit. So no
 * container path and no credential value from the opened file reaches the
 * template, and no held setting outlives a run that replaced it. What survives is the
 * settings the console has no control for and never composes, which the load
 * names for the operator ({@link ./configLoad}).
 *
 * The two agree because the load refuses a document whose held setting sits
 * inside a block a composition writes: a key-by-key merge is what such a
 * setting would need, and the name the load reports as kept is therefore a
 * setting this merge keeps.
 *
 * The merged document is re-validated before it is written, so a pair of
 * settings that only conflicts once combined is refused here rather than at the
 * operator's first scheduled run. The parse is also what fixes the key order:
 * the schema's, which is the order Alcove writes a configuration it loaded.
 *
 * The shared secret cannot reach the file: the load refuses a document stating
 * one, and core's serializer strips `authentication.shared_secret` and
 * `expires` from whatever it is handed.
 *
 * @throws {ZodError} if the merged document fails exchange-file validation.
 */
function handoffConfigDocument(
  composed: ExchangeSpec,
  mountedDocument: ExchangeSpec | undefined,
): string {
  const merged =
    mountedDocument === undefined
      ? composed
      : { ...heldTopLevelKeys(mountedDocument), ...composed };
  return serializeExchangeDocument(parseExchangeSpec(merged));
}

/**
 * The opened document as a run's hand-off merges its composition over it: the
 * document less {@link RUN_COMPOSED_HAND_BACK_HELD_BLOCK}, which a run composes
 * from the console's own control and a hand-back holds. A run whose operator
 * turned the max-age policy off therefore hands off no `authentication` block,
 * rather than the one the file stated.
 */
function runHandoffMergeBase(document: ExchangeSpec): ExchangeSpec {
  const { [RUN_COMPOSED_HAND_BACK_HELD_BLOCK]: _composedByTheRun, ...merged } =
    document;
  return merged;
}

/**
 * The mounted document's top-level keys OUTSIDE {@link COMPOSED_BLOCKS}: the
 * held settings the export carries unchanged. A key inside that set is left
 * out here even when the composition did not end up writing it for this run
 * (e.g. `signing` with signing off), since the composition's absence of the
 * block is the operator's edit, not something to carry from the mount.
 *
 * {@link COMPOSED_BLOCKS} names blocks the FILE spells (snake_case, e.g.
 * `linkage_terms`); the mounted document's own keys are the parsed spec's
 * camelCase, so each is snakeized before the membership check.
 */
function heldTopLevelKeys(
  mountedDocument: ExchangeSpec,
): Partial<ExchangeSpec> {
  return Object.fromEntries(
    Object.entries(mountedDocument).filter(
      ([key]) => !COMPOSED_BLOCKS.has(snakeizeKey(key)),
    ),
  );
}

/**
 * The configuration handed back into the mount for a document on a channel the
 * console does not conduct: the settings the authoring steps edit, from
 * `handBack`, written over the document the operator opened, through the same
 * merge and writer as a run's template ({@link handoffConfigDocument}).
 *
 * Everything else comes from `mountedDocument` on the server: its `connection`
 * whole and unchanged, credentials included, since the file stays on this
 * machine and no browser reads it; the enforcement records no step edits; and
 * every top-level key outside {@link COMPOSED_BLOCKS}. Handed back the values it
 * opened with, a document is written as `serializeExchangeDocument` writes it.
 * `inPlaceIdentityFile` is the console's identity path, given for a document
 * the console runs in place ({@link handBackSigning}).
 *
 * @throws {ZodError} if the merged document fails exchange-file validation.
 */
export function handBackConfigDocument(
  handBack: JobConfigurationHandBack,
  mountedDocument: ExchangeSpec,
  inPlaceIdentityFile?: string,
): string {
  if (isJobChannel(mountedDocument.connection.channel))
    throw new Error(
      "a hand-back reached compose for a channel the console runs as a job",
    );
  const { expectedPartnerDeduplicate } = mountedDocument;
  const {
    metadata,
    standardization,
    includeOwnColumns,
    includeMatchingKey,
    csvDelimiter,
    retentionDisposition,
  } = handBack;
  const signing = handBackSigning(
    handBack.signing,
    mountedDocument.signing,
    inPlaceIdentityFile,
  );
  const composed: ExchangeSpec = {
    connection: mountedDocument.connection,
    linkageTerms: handBack.linkageTerms,
    ...(metadata !== undefined ? { metadata } : {}),
    ...(standardization !== undefined ? { standardization } : {}),
    ...(expectedPartnerDeduplicate !== undefined
      ? { expectedPartnerDeduplicate }
      : {}),
    ...(signing !== undefined ? { signing } : {}),
    ...(retentionDisposition !== undefined ? { retentionDisposition } : {}),
    ...(includeOwnColumns !== undefined ? { includeOwnColumns } : {}),
    ...(includeMatchingKey !== undefined ? { includeMatchingKey } : {}),
    ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
  };
  return handoffConfigDocument(composed, mountedDocument);
}

/**
 * The `signing` block a hand-back writes. A mode the file already states keeps
 * its block unchanged; `certificate` keeps the file's identity path, which is
 * the operator's own, and where the file names none, or only the placeholder,
 * names `inPlaceIdentityFile` for a file the console runs here and the
 * placeholder identity for one completed elsewhere, and keeps the file's
 * partner pin, since no browser request states one. Any other choice over a
 * file with a `signing` block changes only `mode` and keeps the block's other
 * fields (the pin, the identity path), the block `alcove config set
 * signing.mode` leaves, so signing turned off and on again keeps the pin.
 * `none` over a file with no `signing` block writes none, the CLI's "sign
 * nothing".
 */
function handBackSigning(
  choice: JobHandBackSigning,
  mounted: SigningConfig | undefined,
  inPlaceIdentityFile: string | undefined,
): SigningConfig | undefined {
  const mountedIdentityFile =
    mounted?.identityFile === HANDOFF_SIGNING_IDENTITY_PLACEHOLDER
      ? undefined
      : mounted?.identityFile;
  if (choice.mode === "certificate")
    return {
      mode: "certificate",
      identityFile:
        mountedIdentityFile ??
        inPlaceIdentityFile ??
        HANDOFF_SIGNING_IDENTITY_PLACEHOLDER,
      ...(mounted?.partnerFingerprint !== undefined
        ? { partnerFingerprint: mounted.partnerFingerprint }
        : {}),
    };
  if (mounted !== undefined && mounted.mode === choice.mode) return mounted;
  if (mounted !== undefined) return { ...mounted, mode: choice.mode };
  return choice.mode === "none" ? undefined : { mode: choice.mode };
}

/**
 * Compose the zero-setup mode's portable command tokens: `alcove` plus the
 * connection portion (sftp's `sftp://` URL and `--server-*` flags with the
 * credential `@path` placeholdered, or filedrop's placeholder `file://`
 * locator), the run's tuning flags, its identity, linkage-strategy,
 * deduplicate, and field-delimiter selectors when set, and the input/output
 * positionals.
 *
 * The sftp arm reuses {@link zeroSetupSftpArgv} against a
 * placeholder-credential entry, so the URL, username, and mandatory
 * fingerprint pin are exactly what ran while no credential `@path` is
 * emitted. The tuning flags come from {@link zeroSetupOptionsArgv} -- the
 * same builder the live run's argv uses -- and name no path or credential.
 */
function buildZeroSetupHandoffTemplate(
  intent: JobZeroSetupIntent,
  serverEntry: JobSftpServerEntry | undefined,
  filedropSplit: boolean,
): { template: JobHandoffTemplate; bindPaths: Array<HandoffBindPath> } {
  let connectionArgs: Array<string>;
  let bindPaths: Array<HandoffBindPath>;
  if (intent.channel === "sftp") {
    if (serverEntry === undefined)
      throw new Error(
        "sftp zero-setup handoff reached compose without a resolved server",
      );
    const placeholdered = placeholderServerEntry(serverEntry);
    connectionArgs = zeroSetupSftpArgv(placeholdered);
    bindPaths = uniqueAbsoluteBindPaths(credentialBindPaths(placeholdered));
  } else if (filedropSplit) {
    // Composed literally rather than through zeroSetupFiledropArgv: that builder
    // turns a real directory into a `file://` URL, and a placeholder is not a
    // directory to convert. The flag form and the ordering are the ones it emits.
    connectionArgs = [
      HANDOFF_INBOUND_DIRECTORY_URL_PLACEHOLDER,
      `--outbound-path=${HANDOFF_OUTBOUND_DIRECTORY_PLACEHOLDER}`,
    ];
    bindPaths = [
      { path: HANDOFF_INBOUND_DIRECTORY_PLACEHOLDER, readOnly: false },
      { path: HANDOFF_OUTBOUND_DIRECTORY_PLACEHOLDER, readOnly: false },
    ];
  } else {
    connectionArgs = [HANDOFF_SHARED_DIRECTORY_URL_PLACEHOLDER];
    bindPaths = [
      { path: HANDOFF_SHARED_DIRECTORY_PLACEHOLDER, readOnly: false },
    ];
  }
  const argv: Array<string> = [
    "alcove",
    ...connectionArgs,
    ...zeroSetupOptionsArgv(intent.options),
    ...(intent.identity !== undefined ? [`--identity=${intent.identity}`] : []),
    ...(intent.linkageStrategy !== undefined
      ? [`--linkage-strategy=${intent.linkageStrategy}`]
      : []),
    ...(intent.deduplicate === true ? ["--deduplicate"] : []),
    ...(intent.csvDelimiter !== undefined
      ? [`--csv-delimiter=${handoffCsvDelimiterSpelling(intent.csvDelimiter)}`]
      : []),
    ...handoffRunArgs(intent),
  ];
  return { template: { kind: "command", argv }, bindPaths };
}

/** The delimiter as the copyable command spells it: a tab is the word `tab`,
 * which the CLI reads back as the character, since a literal tab is invisible
 * in copied text and a paste can drop it. Every other choice is itself. */
function handoffCsvDelimiterSpelling(csvDelimiter: string): string {
  return csvDelimiter === "\t" ? "tab" : csvDelimiter;
}

/**
 * What the MANAGER knows about the run that the intent does not: whether the
 * credential was pasted, and whether this console rendezvouses over a split pair.
 * A record rather than two positional flags, because the two are same-typed and a
 * transposed pair would otherwise typecheck.
 */
interface JobHandoffRunFacts {
  /**
   * Whether the sftp credential the run used was a PASTED, server-materialized
   * value rather than a file the operator owns. Forced false on the filedrop
   * channel, which has no credential.
   */
  credentialPasted: boolean;
  /**
   * Whether this console provisions the inbound/outbound rendezvous pair. Read
   * only on the filedrop channel, whose template it decides between the single
   * shared directory and the two-directory form.
   */
  filedropSplit: boolean;
  /**
   * Whether the run used the key file beside the opened configuration rather
   * than one the console wrote into the run's own folder. Absent is false; a
   * webrtc run always uses the working folder's.
   */
  keyFileBesideConfiguration?: boolean;
  /**
   * Present where the run's configuration is the working folder's
   * `alcove.yaml`, as every webrtc run's and an inviter's run over its minted
   * pair's are: the credential fields its server block states.
   */
  workingFolder?: {
    credentials: Partial<Record<CredentialFileField, string>>;
  };
  /**
   * The configuration the operator opened off the mounted working folder, as
   * the open read it. The settings of it a run composed here does not emit are
   * written into the exchange mode's template unchanged (see
   * {@link handoffConfigDocument}), less the block a run composes and a
   * hand-back holds ({@link runHandoffMergeBase}). A zero-setup run composes
   * no configuration at all and reads it nowhere.
   */
  mountedDocument?: ExchangeSpec;
  /**
   * Whether the operator converted {@link mountedDocument} to the console's own
   * resources, so the template states the console's placeholders rather than
   * the paths the document read ({@link withPathsAsRead}). Absent is false.
   */
  mountedDocumentConverted?: boolean;
}

/**
 * Build the recurring-run hand-off from a job's create intent and the resources it
 * ran against, captured at job creation so it reflects exactly what ran (rather
 * than re-reading authored state that a later action could change). The exchange
 * arm recomposes the config template, except for a run whose own
 * configuration is in the working folder; the zero-setup arm the command
 * template.
 */
export function buildJobHandoff(
  intent: JobCreateIntent,
  serverEntry: JobSftpServerEntry | undefined,
  {
    credentialPasted,
    filedropSplit,
    keyFileBesideConfiguration = false,
    workingFolder,
    mountedDocument,
    mountedDocumentConverted = false,
  }: JobHandoffRunFacts,
): JobHandoff {
  const split = intent.channel === "filedrop" && filedropSplit;
  const credentialPastedOnSftp = intent.channel === "sftp" && credentialPasted;
  if (intent.mode === "zeroSetup")
    return {
      mode: "zeroSetup",
      channel: intent.channel,
      usedKeyFile: false,
      keyFileBesideConfiguration: false,
      credentialPasted: credentialPastedOnSftp,
      usedSigningIdentity: false,
      pathsAsRead: NO_PATHS_AS_READ,
      ...buildZeroSetupHandoffTemplate(intent, serverEntry, split),
    };
  if (intent.channel === "webrtc" || workingFolder !== undefined)
    return workingFolderHandoff(intent, {
      credentialPasted,
      filedropSplit,
      credentials: workingFolder?.credentials ?? {},
    });
  if (isAcceptanceIntent(intent))
    throw new Error(
      "an acceptance's hand-off is of the working folder's files",
    );
  const mergeBase =
    mountedDocument === undefined
      ? undefined
      : runHandoffMergeBase(mountedDocument);
  const handoffSpec = exchangeHandoffSpec(
    intent,
    serverEntry,
    split,
    mergeBase,
    mountedDocumentConverted,
  );
  const signingSettingsToSet = unsetCertificateSigningSettings(handoffSpec);
  return {
    mode: "exchange",
    channel: intent.channel,
    usedKeyFile: true,
    keyFileBesideConfiguration,
    credentialPasted: credentialPastedOnSftp,
    usedSigningIdentity: intent.signing?.mode === "certificate",
    ...(signingSettingsToSet.length > 0 ? { signingSettingsToSet } : {}),
    pathsAsRead: pathsAsReadIn(handoffSpec),
    bindPaths: bindPathsIn(handoffSpec),
    template: buildExchangeHandoffTemplate(intent, handoffSpec, mergeBase),
  };
}
