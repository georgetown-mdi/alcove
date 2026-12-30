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
  credentialBindPaths,
  uniqueAbsoluteBindPaths,
} from "@alcove/printed-run-commands/handoffBindPaths";

import { CONSOLE_MOUNT_POINTS } from "@alcove/printed-run-commands/containerMountPoints";

import { allowBlankColumnFlag, identityFlag } from "./capturedCliChild";
import { zeroSetupOptionsArgv, zeroSetupSftpArgv } from "./intentArgv";

import type {
  JobCreateIntent,
  JobExchangeIntent,
  JobZeroSetupIntent,
} from "@alcove/console-job-api/intentSchemas";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";

import type {
  HandoffKeptCredential,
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

/**
 * The hand-off of an exchange, which runs over the working folder's
 * `alcove.yaml` and `.alcove.key`: the `alcove exchange` command, run on the
 * two files as they stand, since the CLI rotates the key and records the
 * partner's pin in them. Each credential and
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
 * Compose the zero-setup mode's portable command tokens: `alcove` plus the
 * connection portion (sftp's `sftp://` URL and `--server-*` flags with the
 * credential `@path` placeholdered, or filedrop's `file://` locator at the
 * fixed mount point), the run's tuning flags, its identity, linkage-strategy,
 * deduplicate, field-delimiter and blank-column selectors when set, and the
 * input/output positionals. That is `argv`. `localArgv`, composed only where
 * `localConnectionArgs` is given, takes those as its connection portion
 * instead, so it names this computer's own paths, credential files included.
 *
 * The sftp arm reuses {@link zeroSetupSftpArgv} against a
 * placeholder-credential entry, so the URL, username, and mandatory
 * fingerprint pin are exactly what ran while `argv` names no credential file
 * of this console's. The tuning flags come from {@link zeroSetupOptionsArgv}
 * -- the same builder the live run's argv uses -- and name no path or
 * credential.
 */
function buildZeroSetupHandoffTemplate(
  intent: JobZeroSetupIntent,
  serverEntry: JobSftpServerEntry | undefined,
  filedropSplit: boolean,
  localConnectionArgs: ReadonlyArray<string> | undefined,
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
  const commandOver = (connection: ReadonlyArray<string>): Array<string> => [
    "alcove",
    ...connection,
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
    ...(intent.allowedBlankColumns ?? []).map(handoffAllowBlankColumnFlag),
    ...handoffRunArgs(intent),
  ];
  return {
    template: {
      kind: "command",
      argv: commandOver(connectionArgs),
      ...(localConnectionArgs !== undefined
        ? { localArgv: commandOver(localConnectionArgs) }
        : {}),
    },
    bindPaths,
  };
}

/** `entry` with each credential whose file is among `filePaths` set to its
 * placeholder. */
export function withCredentialPlaceholders(
  entry: JobSftpServerEntry,
  filePaths: ReadonlyArray<string>,
): JobSftpServerEntry {
  const replaced: JobSftpServerEntry = { ...entry };
  for (const { field, value } of composedCredentialFields(entry)) {
    const filePath = credentialFileReference(value);
    if (filePath !== undefined && filePaths.includes(filePath))
      replaced[field] = CREDENTIAL_FILE_FIELD_SPELLINGS[field].placeholder;
  }
  return replaced;
}

/** The `--identity` token of the copyable command, plain unless the label
 * begins and ends with the same quote mark: the CLI's argument parser would
 * take that pair off, so {@link identityFlag} adds one for it to take. */
function handoffIdentityFlag(label: string): string {
  return IN_MATCHING_QUOTES.test(label)
    ? identityFlag(label)
    : `--identity=${label}`;
}

/** The `--allow-blank-column` token of the copyable command, spelled by
 * {@link handoffIdentityFlag}'s rule. */
function handoffAllowBlankColumnFlag(column: string): string {
  return IN_MATCHING_QUOTES.test(column)
    ? allowBlankColumnFlag(column)
    : `--allow-blank-column=${column}`;
}

/** A value that begins and ends with the same quote mark. */
const IN_MATCHING_QUOTES = /^(["'])[^]*\1$/;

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
   * The credential fields the server block of an exchange's `alcove.yaml`
   * states. Unread for a zero-setup run, whose server is the entry given.
   */
  credentials: Partial<Record<CredentialFileField, string>>;
  /**
   * The working folder's `alcove.yaml` as parsed, where the console ran over
   * one already there, whose settings the run uses rather than the intent's.
   */
  document?: ExchangeSpec;
  /**
   * The connection portion of a zero-setup run's command over this computer's
   * own paths, on a native console only. Unread for an exchange.
   */
  localConnectionArgs?: ReadonlyArray<string>;
}

/**
 * Build the recurring-run hand-off from a job's create intent and the resources it
 * ran against, captured at job creation so it reflects exactly what ran (rather
 * than re-reading authored state that a later action could change).
 */
export function buildJobHandoff(
  intent: JobCreateIntent,
  serverEntry: JobSftpServerEntry | undefined,
  {
    credentialPasted,
    credentialKept,
    filedropSplit,
    keyStoreNamed = false,
    credentials,
    document,
    localConnectionArgs,
  }: JobHandoffRunFacts,
): JobHandoff {
  const split = intent.channel === "filedrop" && filedropSplit;
  if (intent.mode === "zeroSetup")
    return {
      mode: "zeroSetup",
      channel: intent.channel,
      usedKeyFile: false,
      credentialPasted: intent.channel === "sftp" && credentialPasted,
      usedSigningIdentity: false,
      ...buildZeroSetupHandoffTemplate(
        intent,
        serverEntry,
        split,
        localConnectionArgs,
      ),
    };
  return workingFolderHandoff(intent, {
    credentialPasted,
    credentialKept,
    filedropSplit,
    credentials,
    keyStoreNamed,
    document,
  });
}
