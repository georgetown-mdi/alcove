import { parseExchangeSpec } from "@alcove/core/config/exchangeSpec";
import { serializeExchangeDocument } from "@alcove/core/config/exchangeDocument";

import {
  CREDENTIAL_FILE_FIELD_SPELLINGS,
  HANDOFF_CREDENTIAL_PATH_PLACEHOLDER,
  HANDOFF_PASSPHRASE_PATH_PLACEHOLDER,
  composedCredentialFields,
  credentialFileReference,
} from "@alcove/printed-run-commands/connectionPathFields";
import {
  HANDOFF_LOG_FILE_NAME,
  HANDOFF_SIGNING_IDENTITY_PLACEHOLDER,
  bindPathsIn,
  credentialBindPaths,
  uniqueAbsoluteBindPaths,
} from "@alcove/printed-run-commands/handoffBindPaths";

import { CONSOLE_MOUNT_POINTS } from "@alcove/printed-run-commands/containerMountPoints";
import { isAcceptanceIntent } from "@alcove/console-job-api/intentSchemas";

import { zeroSetupOptionsArgv, zeroSetupSftpArgv } from "./intentArgv";
import { identityFlag } from "./capturedCliChild";

import {
  composeFiledropConfigSpec,
  composeSftpConfigSpec,
} from "./intentConfig";

import type {
  JobAcceptanceIntent,
  JobCreateIntent,
  JobExchangeIntent,
  JobWebrtcExchangeIntent,
  JobZeroSetupIntent,
} from "@alcove/console-job-api/intentSchemas";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";

import type {
  HandoffKeptCredential,
  HandoffSigningSetting,
  JobHandoff,
  JobHandoffTemplate,
} from "@alcove/console-job-api/jobHandoff";
import type { CredentialFileField } from "@alcove/printed-run-commands/connectionPathFields";
import type { HandoffBindPath } from "@alcove/printed-run-commands/handoffBindPaths";
import type { JobSftpServerEntry } from "@alcove/console-job-api/sftpConnection";

export {
  HANDOFF_CREDENTIAL_PATH_PLACEHOLDER,
  HANDOFF_PASSPHRASE_PATH_PLACEHOLDER,
  HANDOFF_SIGNING_IDENTITY_PLACEHOLDER,
};

/** The mount points a hand-off names the shared folder at, or a pair's
 * inbound folder and then its outbound one: the fixed ones, whatever paths
 * this console's own folders are at. */
function sharedFolderMountPoints(
  split: boolean,
): [inbound: string, outbound?: string] {
  const { sharedFolder, outboundSharedFolder } = CONSOLE_MOUNT_POINTS;
  return split ? [sharedFolder, outboundSharedFolder] : [sharedFolder];
}

/** {@link sharedFolderMountPoints} as the paths a container run mounts. */
function sharedFolderBindPaths(split: boolean): Array<HandoffBindPath> {
  return uniqueAbsoluteBindPaths(
    sharedFolderMountPoints(split).map((path) => ({ path, readOnly: false })),
  );
}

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
 * `.alcove.key` -- every webrtc run's, a run's of an opened file, an
 * acceptance's, and an inviter's run over its minted pair -- the
 * `alcove exchange` command alone, run on the two files as they
 * stand. The CLI rotates the key and records the partner's pin in them, so no
 * recomposed template states what the next run needs. Each credential and
 * signing identity path the file names on this console is named by the
 * placeholder the panel has the operator set it to, and the shared folders by
 * their fixed mount points. Where `document` is given, the configuration on
 * disk, its signing, shared folders and key store decide the hand-off, not
 * the intent's.
 */
function workingFolderHandoff(
  intent: JobExchangeIntent,
  {
    credentialPasted,
    credentialKept,
    filedropSplit,
    credentials,
    keyStoreNamed,
    document,
  }: {
    credentialPasted: boolean;
    credentialKept: HandoffKeptCredential | undefined;
    filedropSplit: boolean;
    credentials: Partial<Record<CredentialFileField, string>>;
    keyStoreNamed: boolean;
    document: ExchangeSpec | undefined;
  },
): JobHandoff {
  const usedSigningIdentity =
    document !== undefined
      ? document.signing?.mode === "certificate"
      : intent.signing?.mode === "certificate";
  const split =
    document !== undefined
      ? document.connection.channel === "filedrop" &&
        document.connection.inboundPath !== undefined
      : filedropSplit;
  const namesKeyStore =
    document !== undefined ? document.keyStore !== undefined : keyStoreNamed;
  const connectionPaths =
    intent.channel === "sftp"
      ? credentialBindPaths(placeholderCredentials(credentials))
      : intent.channel === "filedrop"
        ? sharedFolderBindPaths(split)
        : [];
  return {
    mode: "exchange",
    channel: intent.channel,
    usedKeyFile: !namesKeyStore,
    keyFileBesideConfiguration: !namesKeyStore,
    credentialPasted: intent.channel === "sftp" && credentialPasted,
    ...(intent.channel === "sftp" &&
    credentialPasted &&
    credentialKept !== undefined
      ? { credentialKept }
      : {}),
    usedSigningIdentity,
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
 * `handoffSpec` ({@link composedHandoffSpec}), beside the command that runs
 * it. The command ends on the same input/output positionals as the zero-setup
 * command, and names no config or key file: the panel has both copied into the
 * folder the command runs in.
 */
function buildExchangeHandoffTemplate(
  intent: JobExchangeIntent,
  handoffSpec: ExchangeSpec,
): JobHandoffTemplate {
  return {
    kind: "config",
    yaml: handoffConfigDocument(handoffSpec),
    argv: ["alcove", "exchange", ...handoffRunArgs(intent)],
  };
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
 * The exchange mode's composed blocks as the template states them, through the
 * SAME compose functions the live run used, so linkage terms, metadata,
 * standardization, and connection fields are byte-for-byte what ran, with
 * only the container paths substituted first (a placeholder-credential
 * server entry on sftp, the fixed mount points on filedrop, and
 * {@link HANDOFF_SIGNING_IDENTITY_PLACEHOLDER} as the signing path on both).
 * Recomposing, rather than reading and munging the on-disk file, keeps this
 * console's own container paths out by construction.
 */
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
  const [inbound, outbound] = sharedFolderMountPoints(filedropSplit);
  return composeFiledropConfigSpec(
    intent,
    inbound,
    outbound,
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
 * The composition is re-validated before it is written, and the parse fixes
 * the key order: the schema's, which is the order Alcove writes a
 * configuration it loaded. Core's serializer strips
 * `authentication.shared_secret` and `expires` from whatever it is handed.
 *
 * @throws {ZodError} if the composition fails exchange-file validation.
 */
function handoffConfigDocument(composed: ExchangeSpec): string {
  return serializeExchangeDocument(parseExchangeSpec(composed));
}

/**
 * Compose the zero-setup mode's portable command tokens: `alcove` plus the
 * connection portion (sftp's `sftp://` URL and `--server-*` flags with the
 * credential `@path` placeholdered, or filedrop's `file://` locator at the
 * fixed mount point), the run's tuning flags, its identity, linkage-strategy,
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
  } else {
    // Written literally: zeroSetupFiledropArgv reads a path as this host's,
    // and adds a drive letter to a container path on Windows.
    const [inbound, outbound] = sharedFolderMountPoints(filedropSplit);
    connectionArgs = [
      `file://${inbound}`,
      ...(outbound !== undefined ? [`--outbound-path=${outbound}`] : []),
    ];
    bindPaths = sharedFolderBindPaths(filedropSplit);
  }
  const argv: Array<string> = [
    "alcove",
    ...connectionArgs,
    ...zeroSetupOptionsArgv(intent.options),
    ...(intent.identity !== undefined
      ? [handoffIdentityFlag(intent.identity)]
      : []),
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

/** The `--identity` token of the copyable command, plain unless the label
 * begins and ends with the same quote mark: the CLI's argument parser would
 * take that pair off, so {@link identityFlag} adds one for it to take. */
function handoffIdentityFlag(label: string): string {
  return /^(["'])[^]*\1$/.test(label)
    ? identityFlag(label)
    : `--identity=${label}`;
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
   * Where the console keeps the pasted credential `alcove.yaml` names, stated
   * only for a file that is there. Absent where it keeps none.
   */
  credentialKept?: HandoffKeptCredential;
  /**
   * Whether this console provisions the inbound/outbound rendezvous pair. Read
   * only on the filedrop channel, whose template it decides between the single
   * shared directory and the two-directory form.
   */
  filedropSplit: boolean;
  /**
   * Whether the run's configuration names a `key_store`, which holds the key
   * in place of any key file, so there is none to copy. Absent is false.
   */
  keyStoreNamed?: boolean;
  /**
   * Present where the run's configuration is the working folder's
   * `alcove.yaml`, as every webrtc run's, an opened file's run's, and an
   * inviter's run over its minted pair's are: the credential fields its
   * server block states, and the file as parsed where the CLI ran over one
   * already there, whose settings the run uses rather than the intent's.
   */
  workingFolder?: {
    credentials: Partial<Record<CredentialFileField, string>>;
    document?: ExchangeSpec;
  };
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
    credentialKept,
    filedropSplit,
    keyStoreNamed = false,
    workingFolder,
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
      ...buildZeroSetupHandoffTemplate(intent, serverEntry, split),
    };
  if (intent.channel === "webrtc" || workingFolder !== undefined)
    return workingFolderHandoff(intent, {
      credentialPasted,
      credentialKept,
      filedropSplit,
      credentials: workingFolder?.credentials ?? {},
      keyStoreNamed,
      document: workingFolder?.document,
    });
  if (isAcceptanceIntent(intent))
    throw new Error(
      "an acceptance's hand-off is of the working folder's files",
    );
  const handoffSpec = composedHandoffSpec(intent, serverEntry, split);
  const signingSettingsToSet = unsetCertificateSigningSettings(handoffSpec);
  return {
    mode: "exchange",
    channel: intent.channel,
    usedKeyFile: true,
    keyFileBesideConfiguration: false,
    credentialPasted: credentialPastedOnSftp,
    usedSigningIdentity: intent.signing?.mode === "certificate",
    ...(signingSettingsToSet.length > 0 ? { signingSettingsToSet } : {}),
    bindPaths: bindPathsIn(handoffSpec),
    template: buildExchangeHandoffTemplate(intent, handoffSpec),
  };
}
