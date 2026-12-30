import { ConnectionConfigSchema } from "@alcove/connection-settings/connection";
import { sftpUrlDirectoryFault } from "@alcove/connection-settings/sftpUrl";

import {
  fingerprintErrorFor,
  hostKeyFingerprintEntries,
  hostKeyFingerprintField,
  sftpPortError,
  sftpServerAddressError,
  sftpUsernameError,
  splitDirectoryError,
} from "@psi/sftpServerFields";

import type {
  AuthoredCredential,
  FieldCredential,
  OpenedSftpServerChange,
  SftpConnectionProjection,
} from "@alcove/console-job-api/sftpConnection";
import type {
  AuthoredSftpConnectionRequest,
  CredentialMount,
} from "@psi/jobClient/sftpAuthoringClient";
import type { DisclosedSftpServer } from "@alcove/console-job-api/disclosedConfiguration";
import type { PastedSftpAddress } from "@psi/sftpServerFields";

/**
 * The pure model behind the console's SFTP connection authoring form: the field
 * set, its validation (a required host and username, an optional port, a required
 * literal host-key fingerprint, and exactly one credential source), and the
 * single derivation that turns valid fields into the `PUT /api/jobs/sftp` body.
 * The checks of the server's own fields are `@psi/sftpServerFields`. No React,
 * no I/O -- the tested boundary for "the form only submits a valid authoring
 * request".
 *
 * The credential is a FILE by default -- one the operator picked from the secrets
 * mount (a locator the server resolves) or a typed `@path` reference -- with a
 * de-emphasized fallback to paste the value, which the server materializes to a
 * file on the console. A private key's optional passphrase comes from the same
 * three sources.
 */

/** The review step's control that opens an opened file's SFTP connection in
 * the form. */
export const EDIT_CONNECTION_LABEL = "Edit connection";

/** The form's control that reads the server's host-key fingerprint. */
export const READ_FINGERPRINT_LABEL = "Read fingerprint from server";

/** Which primary auth method the credential feeds; the radio enforces at-most-one
 * primary at the control level. */
export type SftpCredentialMethod = "password" | "private_key";

/**
 * Where a credential, the primary one or a private key's passphrase, comes from:
 * - `mount`: a file the operator picked in the credential browser -- under the
 *   secrets directory, or under the working folder when none is mounted -- as
 *   its path segments under that mount; the server resolves them to an
 *   absolute path.
 * - `path`: a typed `@path` for a credential outside any listable mount.
 * - `raw`: a pasted value (the de-emphasized fallback); the server materializes it
 *   to a file on the console. It is held in component state only, never
 *   persisted to browser storage or the query cache.
 */
export type SftpCredentialSource =
  | { kind: "mount"; mount: CredentialMount; subPath: Array<string> }
  | { kind: "path"; ref: string }
  | { kind: "raw"; value: string };

/** The authoring form's field values. */
export interface SftpConnectionFormValues {
  host: string;
  username: string;
  /** The remote working directory. On its own it is the single directory both
   * parties exchange through; paired with an {@link outboundDirectory}
   * it is the INBOUND (peer-written) half of a split-directory connection. */
  remoteDirectory: string;
  /** The outbound (self-written) remote directory, for a server with distinct
   * drop and pickup folders. Undefined for the ordinary single-directory
   * connection; blank where separate folders are chosen and it is still to be
   * filled in. */
  outboundDirectory: string | undefined;
  port: string;
  /** One host-key fingerprint, or several separated by commas or spaces for a
   * server whose key is changing: the connection accepts any one of them
   * ({@link hostKeyFingerprintEntries}). */
  hostKeyFingerprint: string;
  method: SftpCredentialMethod;
  /** The chosen primary credential file, or undefined until one is picked/typed. */
  source: SftpCredentialSource | undefined;
  /** The private key's passphrase (private_key only, optional), or undefined
   * where none is chosen. */
  passphrase: SftpCredentialSource | undefined;
  /** Answer the server's keyboard-interactive prompts with the configured
   * password (password only, optional). Not a second credential: the same
   * password, offered over a different SSH authentication method. */
  keyboardInteractive: boolean;
}

/** The form's initial state, before the operator authors anything. */
export const EMPTY_SFTP_FORM: SftpConnectionFormValues = {
  host: "",
  username: "",
  remoteDirectory: "",
  outboundDirectory: undefined,
  port: "",
  hostKeyFingerprint: "",
  method: "password",
  source: undefined,
  passphrase: undefined,
  keyboardInteractive: false,
};

/** A partner-supplied SFTP locator: the credential-free host, port, and
 * directories an accepted invitation's endpoint holds, its directory pair seen
 * from this party's side ({@link acceptorSftpLocator}). It names WHERE to
 * connect and nothing else -- an {@link SFTPEndpoint} structurally cannot hold
 * a credential or a host-key fingerprint. */
export interface SftpEndpointLocator {
  host: string;
  port?: number;
  path?: string;
  /** The directory this party reads from, where the invitation names a pair:
   * the inviter's outbound one. Present with {@link outboundPath}, never with
   * {@link path}. */
  inboundPath?: string;
  /** The directory this party writes to: the inviter's inbound one. */
  outboundPath?: string;
}

/**
 * The locator an accepted SFTP invitation's endpoint pre-fills, its pair
 * mirrored so the directory the inviter writes to is the one this party reads
 * from. The form saves what the operator leaves in it, which the console
 * passes to `alcove accept` as this party's own connection.
 */
export function acceptorSftpLocator(endpoint: {
  host: string;
  port?: number;
  path?: string;
  inboundPath?: string;
  outboundPath?: string;
}): SftpEndpointLocator {
  return {
    host: endpoint.host,
    ...(endpoint.port !== undefined ? { port: endpoint.port } : {}),
    ...(endpoint.inboundPath !== undefined &&
    endpoint.outboundPath !== undefined
      ? {
          inboundPath: endpoint.outboundPath,
          outboundPath: endpoint.inboundPath,
        }
      : endpoint.path !== undefined
        ? { path: endpoint.path }
        : {}),
  };
}

// An input shows partner text unescaped, so text that could display as other
// text starts its field blank. A real host is ASCII or punycode; a directory
// may hold non-ASCII letters, so only control, line and paragraph separator,
// format (Cf: the zero-width and bidirectional ones, the BOM), lone
// surrogate and default-ignorable characters (fillers, joiners and variation
// selectors that render as nothing) blank it. A lookalike letter, or a symbol
// drawn as a blank such as U+2800 BRAILLE BLANK, is not caught. The save trims the host and directories, so the host is filled
// trimmed and a directory that trimming would change starts blank: the field
// shows what the save sends.
const PREFILLABLE_HOST_PATTERN = /^[\x20-\x7e]*$/;
const UNPREFILLABLE_DIRECTORY_PATTERN =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Default_Ignorable_Code_Point}]/u;

function prefillableHost(text: string): string {
  const trimmed = text.trim();
  return PREFILLABLE_HOST_PATTERN.test(trimmed) ? trimmed : "";
}

function prefillableDirectory(text: string | undefined): string {
  return text === undefined ||
    UNPREFILLABLE_DIRECTORY_PATTERN.test(text) ||
    text !== text.trim()
    ? ""
    : text;
}

/** The form fields {@link sftpFormFromLocator} leaves blank where the
 * locator names text for them: the server address and each directory. */
export function sftpFieldsBlankedByPrefill(
  locator: SftpEndpointLocator,
): Array<"host" | "remoteDirectory" | "outboundDirectory"> {
  const form = sftpFormFromLocator(locator);
  const named: Array<
    [
      string | undefined,
      string | undefined,
      "host" | "remoteDirectory" | "outboundDirectory",
    ]
  > = [
    [locator.host.trim(), form.host, "host"],
    [
      locator.inboundPath ?? locator.path,
      form.remoteDirectory,
      "remoteDirectory",
    ],
    [locator.outboundPath, form.outboundDirectory, "outboundDirectory"],
  ];
  return named.flatMap(([text, filled, field]) =>
    text !== undefined && text !== "" && filled === "" ? [field] : [],
  );
}

/** The form's directory fields as a locator names them: the pair's inbound
 * half in the remote-directory field, its outbound half beside it, blank and
 * still to be filled in where it cannot be pre-filled. */
function locatorDirectories(
  locator: SftpEndpointLocator,
): Pick<SftpConnectionFormValues, "remoteDirectory" | "outboundDirectory"> {
  return {
    remoteDirectory: prefillableDirectory(locator.inboundPath ?? locator.path),
    outboundDirectory:
      locator.outboundPath === undefined
        ? undefined
        : prefillableDirectory(locator.outboundPath),
  };
}

/** Whether a directory the locator names starts its field blank. */
function locatorHasUnprefillableDirectory(
  locator: SftpEndpointLocator,
): boolean {
  return [locator.inboundPath ?? locator.path, locator.outboundPath].some(
    (directory) =>
      directory !== undefined && prefillableDirectory(directory) === "",
  );
}

/**
 * Seed the authoring form from a partner-supplied SFTP locator (an accepted
 * invitation's endpoint). ONLY the host, port, and directories pre-fill; the
 * fingerprint, credential, method, and passphrase stay EMPTY -- the operator
 * supplies every one of those. This is the accept-side pre-fill boundary: no
 * invitation field can populate a credential or the host-key fingerprint, because
 * the locator holds neither and this reads only its host, port, and directories.
 * A form built from this alone is unsubmittable ({@link buildAuthoringRequest}
 * returns undefined) until the operator adds the fingerprint and a credential.
 */
export function sftpFormFromLocator(
  locator: SftpEndpointLocator,
): SftpConnectionFormValues {
  return {
    ...EMPTY_SFTP_FORM,
    host: prefillableHost(locator.host),
    port: locator.port !== undefined ? String(locator.port) : "",
    ...locatorDirectories(locator),
  };
}

/** The form for editing `connection`, the operator's own saved one. Its
 * credential never reaches the browser, so an edit chooses it again. */
export function sftpFormFromConnection(
  connection: SftpConnectionProjection,
): SftpConnectionFormValues {
  return {
    ...EMPTY_SFTP_FORM,
    host: connection.host,
    port: connection.port !== undefined ? String(connection.port) : "",
    username: connection.username ?? "",
    hostKeyFingerprint: hostKeyFingerprintField(connection.hostKeyFingerprint),
    remoteDirectory: connection.inboundPath ?? connection.path ?? "",
    outboundDirectory: connection.outboundPath,
  };
}

/** Whether two forms name the same host and port. */
export function sameSftpServer(
  a: Pick<SftpConnectionFormValues, "host" | "port">,
  b: Pick<SftpConnectionFormValues, "host" | "port">,
): boolean {
  const [first, second] = [a, b].map(({ host, port }) => ({
    host: host.trim().toLowerCase(),
    port: port.trim() === "" ? "22" : port.trim(),
  }));
  return first.host === second.host && first.port === second.port;
}

/** The form's values, and the fingerprints its field held when they last left
 * the server the form opened with. */
export interface SftpFormWithHeldFingerprints {
  values: SftpConnectionFormValues;
  held: ReadonlyArray<string>;
}

/** The fingerprints of `held` that the form opened with. */
export function savedFingerprintsHeld(
  held: ReadonlyArray<string>,
  opened: SftpConnectionFormValues,
): ReadonlyArray<string> {
  const saved = hostKeyFingerprintEntries(opened.hostKeyFingerprint);
  return held.filter((entry) => saved.includes(entry));
}

/**
 * The form after an edit from `current` to `next`, with the fingerprints it
 * opened with (`opened`) kept to the server they belong to. An edit that names
 * another host or port takes them out of the field, and one that names the
 * first server again puts back those the field then held, so an entry the
 * operator removed stays removed. A fingerprint the operator typed stays, and
 * one typed for the other server keeps the rest from coming back.
 */
export function withFingerprintsOfItsServer(
  { values: current, held }: SftpFormWithHeldFingerprints,
  next: SftpConnectionFormValues,
  opened: SftpConnectionFormValues,
): SftpFormWithHeldFingerprints {
  const was = sameSftpServer(current, opened);
  const is = sameSftpServer(next, opened);
  if (was === is) return { values: next, held };
  const entries = hostKeyFingerprintEntries(next.hostKeyFingerprint);
  const withEntries = (kept: ReadonlyArray<string>) =>
    kept.length === entries.length
      ? next
      : { ...next, hostKeyFingerprint: hostKeyFingerprintField(kept) };
  if (is) {
    if (!entries.every((entry) => held.includes(entry)))
      return { values: next, held };
    const saved = savedFingerprintsHeld(held, opened);
    return {
      values: withEntries(
        held.filter(
          (entry) => saved.includes(entry) || entries.includes(entry),
        ),
      ),
      held,
    };
  }
  const saved = savedFingerprintsHeld(entries, opened);
  return {
    values: withEntries(entries.filter((entry) => !saved.includes(entry))),
    held: entries,
  };
}

/** The accepted invitation as the accept side's form compares with it: its
 * locator, and whether it keeps its exchange files (`inviterRetainsFiles`). */
export interface SftpAcceptInvitation {
  locator: SftpEndpointLocator;
  keepsFiles: boolean;
}

/**
 * How this party's directories cannot meet the ones an invitation names. Only
 * the kind is compared: the same directory can have another path on this
 * party's account.
 */
export interface SftpDirectoriesMismatch {
  /** `one-against-pair` where this party uses one directory and the
   * invitation a pair, `pair-against-one` the other way round. */
  kind: "one-against-pair" | "pair-against-one";
  /** `alcove accept` refuses this party's pair against the invitation's one
   * directory, the invitation not keeping its exchange files. */
  refused: boolean;
  /** A directory the invitation names starts its field blank under the
   * pre-fill rule, so {@link withLocatorDirectories} cannot put it back. */
  unfillable: boolean;
}

/** {@link SftpDirectoriesMismatch} for the form's directory fields, or
 * undefined where both sides use the same kind. */
export function sftpDirectoriesMismatch(
  values: Pick<SftpConnectionFormValues, "outboundDirectory">,
  invitation: SftpAcceptInvitation,
): SftpDirectoriesMismatch | undefined {
  const ownPair = values.outboundDirectory !== undefined;
  const invitationPair = invitation.locator.inboundPath !== undefined;
  if (ownPair === invitationPair) return undefined;
  return {
    kind: ownPair ? "pair-against-one" : "one-against-pair",
    refused: ownPair && !invitation.keepsFiles,
    unfillable: locatorHasUnprefillableDirectory(invitation.locator),
  };
}

/** `values` with the directory fields set to the ones the invitation names,
 * every other field kept. */
export function withLocatorDirectories(
  values: SftpConnectionFormValues,
  locator: SftpEndpointLocator,
): SftpConnectionFormValues {
  return { ...values, ...locatorDirectories(locator) };
}

/** The form fields an error can attach to. */
export type SftpFormField =
  | "host"
  | "username"
  | "remoteDirectory"
  | "outboundDirectory"
  | "port"
  | "hostKeyFingerprint"
  | "credential"
  | "passphrase"
  | "keyboardInteractive";

/** One blocking error on the form: the field and the message. */
export interface SftpFormError {
  field: SftpFormField;
  message: string;
}

/** `values` with the fields a pasted address states, and every other field
 * kept. */
export function withPastedAddress(
  values: SftpConnectionFormValues,
  { directory, ...stated }: PastedSftpAddress,
): SftpConnectionFormValues {
  return {
    ...values,
    ...stated,
    remoteDirectory: directory ?? values.remoteDirectory,
  };
}

/** Whether a typed credential reference is an `@`-prefixed path. */
function isAtPath(value: string): boolean {
  return value.startsWith("@") && value.length > 1;
}

/** The direct-exchange refusal of a remote directory with a `.` or `..` part. */
export const DIRECT_DIRECTORY_DOT_SEGMENT_REQUIREMENT =
  "A quick exchange cannot use . or .. in this folder. Enter the path " +
  "without them, like /exchange/in.";

/** The direct-exchange refusal of `/`; a split pair's inbound half cannot be
 * left blank, so it is offered no blank alternative. */
export function directDirectoryRootRequirement(splitInbound: boolean): string {
  const alternative = splitInbound
    ? "like /exchange/in."
    : "like /exchange, or leave this blank to use the account's home " +
      "folder.";
  return (
    "A quick exchange cannot use / as this folder. Enter a folder under it, " +
    alternative
  );
}

/**
 * The direct-exchange refusal of a remote directory its `sftp://` URL cannot
 * state, or undefined when it has a URL form. Only the remote-directory field
 * is asked: the outbound half of a split pair travels as a flag, not in the
 * URL.
 */
function directDirectoryError(
  remoteDirectory: string,
  split: boolean,
): SftpFormError | undefined {
  if (remoteDirectory === "") return undefined;
  const fault = sftpUrlDirectoryFault(remoteDirectory);
  if (fault === undefined) return undefined;
  return {
    field: "remoteDirectory",
    message:
      fault === "dot-segment"
        ? DIRECT_DIRECTORY_DOT_SEGMENT_REQUIREMENT
        : directDirectoryRootRequirement(split),
  };
}

/** The title of the refusal of a run or an invitation whose SFTP connection
 * names one of the console's own files as its credential. */
export const SFTP_CREDENTIAL_CONSOLE_FILE_TITLE =
  "The saved SFTP connection uses one of the console's own files";

/** That refusal's account of the fault and its remedy, which follows the
 * sentence saying what the console did not do. */
export const SFTP_CREDENTIAL_CONSOLE_FILE_FAULT =
  "The saved SFTP connection names a credential file that is one of the " +
  "console's own - your signing key, the exchange's key file, or its " +
  "configuration - and none of them is a server credential.";

/** The step that fixes that fault in place, without its leading verb. */
export const SFTP_CREDENTIAL_CONSOLE_FILE_EDIT_STEP =
  "Edit connection on the SFTP connection, and choose the file that " +
  "holds your SFTP password or private key.";

export const SFTP_CREDENTIAL_CONSOLE_FILE_REMEDY =
  `${SFTP_CREDENTIAL_CONSOLE_FILE_FAULT} Start over, choose ` +
  SFTP_CREDENTIAL_CONSOLE_FILE_EDIT_STEP;

/**
 * What the console says when a key passphrase is set while the connection signs
 * in with a password. It states the library's `privateKeyPassphrase is only
 * valid with privateKey` rule -- the same one the CLI raises against
 * `--server-private-key-passphrase` -- over the two controls the operator has:
 * the sign-in choice and the passphrase field. Showing it here is what keeps a
 * chosen passphrase from being silently dropped on the way to the console.
 */
export const PASSPHRASE_REQUIRES_PRIVATE_KEY =
  'A key passphrase only decrypts a private key: choose "Private key" under ' +
  '"How Alcove signs in", or clear the passphrase.';

/**
 * What the console says when keyboard-interactive is armed while the connection
 * signs in with a private key. It states the library's `keyboard_interactive
 * requires password` rule -- the same one the CLI raises against
 * `--server-keyboard-interactive` -- over the controls the operator has.
 */
export const KEYBOARD_INTERACTIVE_REQUIRES_PASSWORD =
  "Answering the server's prompts sends the password, so it needs one: choose " +
  '"Password" under "How Alcove signs in", or turn this off.';

/**
 * The console's wording for the library's credential-coherence verdicts, keyed
 * by the message the library produces, each with the field the operator changes
 * to resolve it. The library's refines stay the single statement of WHICH
 * credential combinations are coherent; these say it in the labels this form
 * shows, because the library words its rules over `privateKeyPassphrase` and
 * `keyboard_interactive` -- configuration keys the console never puts in front
 * of an operator, and which the CLI in turn words as flag names.
 *
 * An unmapped verdict falls through in the library's own words rather than
 * being swallowed; the form-model tests drive every credential combination this
 * form can compose and hold each one to a mapped message.
 */
const CREDENTIAL_CONSOLE_ERRORS = new Map<string, SftpFormError>([
  [
    "privateKeyPassphrase is only valid with privateKey",
    { field: "passphrase", message: PASSPHRASE_REQUIRES_PRIVATE_KEY },
  ],
  [
    "keyboard_interactive requires password; it answers the server's " +
      "keyboard-interactive prompts with that password and has no effect " +
      "without one",
    {
      field: "keyboardInteractive",
      message: KEYBOARD_INTERACTIVE_REQUIRES_PASSWORD,
    },
  ],
]);

/** A syntactically valid host and credential reference, standing in for the
 * operator's own while the credential COMBINATION is asked about. The host and
 * the credential source have their own errors above, so feeding the library the
 * real ones here would answer a coherence question with an unrelated verdict.
 */
const CREDENTIAL_PROBE_HOST = "sftp.invalid";
const CREDENTIAL_PROBE_REF = "@/credential-file";

/**
 * The library's own verdict on the credential combination the form has
 * composed, in the console's words and on the control that resolves it, or
 * undefined when the combination is coherent. The rules over it -- a passphrase
 * only with a private key, keyboard-interactive only with a password, at most
 * one primary method -- are the library's single statement, re-run by the
 * console on every `PUT` and by the CLI on every run, so this composes the
 * connection the library would parse and asks the library rather than restating
 * any rule of its own.
 */
function credentialCoherenceError(
  values: SftpConnectionFormValues,
): SftpFormError | undefined {
  const parsed = ConnectionConfigSchema.safeParse({
    channel: "sftp",
    server: {
      host: CREDENTIAL_PROBE_HOST,
      ...(values.method === "password"
        ? { password: CREDENTIAL_PROBE_REF }
        : { privateKey: CREDENTIAL_PROBE_REF }),
      ...(passphraseChosen(values.passphrase)
        ? { privateKeyPassphrase: CREDENTIAL_PROBE_REF }
        : {}),
      ...(values.keyboardInteractive ? { keyboardInteractive: true } : {}),
    },
  });
  if (parsed.success) return undefined;
  const libraryMessage = parsed.error.issues[0].message;
  return (
    CREDENTIAL_CONSOLE_ERRORS.get(libraryMessage) ?? {
      field: "credential",
      message: libraryMessage,
    }
  );
}

/**
 * The blocking errors on the form, at most one for each field, empty when the
 * fields are savable.
 * Host, username, a literal fingerprint, and a credential source are required, as
 * is each folder of a split pair; the port is optional but bounded; a typed
 * credential or passphrase must be an `@path`.
 * Each fingerprint is validated against @alcove/connection-settings's `HOST_KEY_FINGERPRINT_REGEX`, and a
 * value shaped like a signing fingerprint gets the confusion message. The two
 * companions of a sign-in method -- the key passphrase and keyboard-interactive
 * -- are held to the library's rules over the combination by
 * {@link credentialCoherenceError}, so a companion left armed against the other
 * method blocks the save on its own control instead of being dropped in silence.
 *
 * `directExchange` holds the connection to what a direct exchange's command
 * line can state: a remote directory with an `sftp://` URL form
 * ({@link directDirectoryError}). `kept` is the credential an opened
 * configuration's connection keeps where none is chosen here.
 */
export function sftpFormErrors(
  values: SftpConnectionFormValues,
  directExchange = false,
  kept?: KeptCredential,
): Array<SftpFormError> {
  const errors = new Map<SftpFormField, SftpFormError>();
  const add = (error: SftpFormError | undefined): void => {
    if (error !== undefined && !errors.has(error.field))
      errors.set(error.field, error);
  };
  const addAt = (field: SftpFormField, message: string | undefined): void =>
    add(message === undefined ? undefined : { field, message });

  addAt("host", sftpServerAddressError(values.host));
  addAt("username", sftpUsernameError(values.username));
  const outboundDirectory = values.outboundDirectory?.trim();
  if (directExchange)
    add(
      directDirectoryError(
        values.remoteDirectory.trim(),
        outboundDirectory !== undefined,
      ),
    );
  if (outboundDirectory !== undefined)
    add(splitDirectoryError(values.remoteDirectory.trim(), outboundDirectory));
  addAt("port", sftpPortError(values.port));
  addAt("hostKeyFingerprint", fingerprintErrorFor(values.hostKeyFingerprint));
  if (values.source !== undefined || !keepsCredential(values, kept))
    addAt("credential", credentialSourceError(values.source));
  // The combination first, then the shape: a passphrase set against a password
  // sign-in is answered by the rule that explains it, not by a reference-format
  // complaint about a field that does not belong there at all.
  add(credentialCoherenceError(values));
  if (values.method === "private_key" && values.passphrase !== undefined)
    addAt("passphrase", passphraseSourceError(values.passphrase));
  return [...errors.values()];
}

/** The first of {@link sftpFormErrors}, undefined when the fields are savable. */
export function sftpFormError(
  values: SftpConnectionFormValues,
  directExchange = false,
  kept?: KeptCredential,
): SftpFormError | undefined {
  return sftpFormErrors(values, directExchange, kept)[0];
}

/** Whether `passphrase` names or holds one: an opened paste field with nothing
 * in it does not. */
export function passphraseChosen(
  passphrase: SftpCredentialSource | undefined,
): passphrase is SftpCredentialSource {
  return (
    passphrase !== undefined &&
    !(passphrase.kind === "raw" && passphrase.value === "")
  );
}

/** {@link credentialSourceError} for the passphrase, which can be left out. */
function passphraseSourceError(
  passphrase: SftpCredentialSource,
): string | undefined {
  return passphraseChosen(passphrase)
    ? credentialSourceError(passphrase)
    : EMPTY_PASSPHRASE_PASTE;
}

/** What the form says of a passphrase paste field opened and left empty. */
export const EMPTY_PASSPHRASE_PASTE =
  "Paste the passphrase or choose its file. If your key has no passphrase, " +
  "choose Hide paste-the-value fallback.";

/** The credential an opened configuration names, known here only by the
 * sign-in method it feeds: undefined where the file states none. */
export interface KeptCredential {
  method: SftpCredentialMethod | undefined;
}

/** Whether the form, with no credential chosen, keeps the file's: its sign-in
 * method is the file's, or the file states none. */
function keepsCredential(
  values: Pick<SftpConnectionFormValues, "method">,
  kept: KeptCredential | undefined,
): boolean {
  return (
    kept !== undefined &&
    (kept.method === undefined || kept.method === values.method)
  );
}

/** Why a credential source cannot be sent yet, or undefined where it can. */
export function credentialSourceError(
  source: SftpCredentialSource | undefined,
): string | undefined {
  if (
    source === undefined ||
    (source.kind === "mount" && source.subPath.length === 0)
  )
    return (
      "Choose the credential file, type a file reference, or paste " +
      "the value."
    );
  if (source.kind === "path" && !isAtPath(source.ref.trim()))
    return (
      "Type an @ and the file's absolute path, as in the example above " +
      "this box."
    );
  // A pasted value must be non-empty; whitespace is significant in a secret, so
  // it is not trimmed. An opened paste with an empty value is a raw source with an
  // empty string (not an absent source), so this dedicated message is reachable
  // and renders at the paste field.
  if (source.kind === "raw" && source.value === "")
    return "Enter the pasted credential value, or choose a file instead.";
  return undefined;
}

/**
 * Build the `PUT /api/jobs/sftp` body from valid form values, or undefined when
 * the form still has a blocking error (so the caller never submits an invalid
 * request). The credential, and the key passphrase where there is one, is a
 * mount locator, a typed `@path`, or a pasted value (`kind: "raw"`), the last of
 * which the server materializes to a file. A pasted value is sent verbatim
 * (whitespace is significant in a secret), never trimmed.
 *
 * The remote directory travels in ONE of its two forms and never both: a named
 * outbound directory makes the request a split pair (`inbound_path`/
 * `outbound_path`, the remote-directory field supplying the inbound half, which
 * is the same mapping the CLI's `--outbound-path` applies), and a blank one
 * makes it the single shared `path`.
 *
 * A set companion -- the key passphrase, keyboard-interactive -- travels on the
 * value alone, not on the sign-in method beside it: the combination is already
 * coherent by the time this runs, so there is no method test here that could
 * quietly drop one the operator set.
 */
export function buildAuthoringRequest(
  values: SftpConnectionFormValues,
  directExchange = false,
): AuthoredSftpConnectionRequest | undefined {
  if (sftpFormError(values, directExchange) !== undefined) return undefined;
  const source = values.source;
  // sftpFormError guarantees a defined source; narrow for the type system.
  if (source === undefined) return undefined;
  return {
    ...connectionFields(values),
    credential: authoredCredential(source, values.method),
    ...(passphraseChosen(values.passphrase)
      ? { privateKeyPassphrase: fieldCredential(values.passphrase) }
      : {}),
  };
}

/** The connection fields the form states, all but the credential and its
 * passphrase. */
function connectionFields(
  values: SftpConnectionFormValues,
): Omit<AuthoredSftpConnectionRequest, "credential" | "privateKeyPassphrase"> {
  const port = values.port.trim();
  const remoteDirectory = values.remoteDirectory.trim();
  const outboundDirectory = values.outboundDirectory?.trim();
  const fingerprints = hostKeyFingerprintEntries(values.hostKeyFingerprint);
  return {
    host: values.host.trim(),
    ...(port !== "" ? { port: Number(port) } : {}),
    username: values.username.trim(),
    ...(remoteDirectory === ""
      ? {}
      : outboundDirectory === undefined
        ? { path: remoteDirectory }
        : { inboundPath: remoteDirectory, outboundPath: outboundDirectory }),
    hostKeyFingerprint:
      fingerprints.length === 1 ? fingerprints[0] : fingerprints,
    ...(values.keyboardInteractive ? { keyboardInteractive: true } : {}),
  };
}

/** A chosen credential as a request naming its field states it. */
export function fieldCredential(source: SftpCredentialSource): FieldCredential {
  switch (source.kind) {
    case "mount":
      return { kind: "mountRef", mount: source.mount, subPath: source.subPath };
    case "path":
      return { kind: "ref", ref: source.ref.trim() };
    case "raw":
      return { kind: "raw", value: source.value };
  }
}

/** A chosen primary credential as a request states it. */
function authoredCredential(
  source: SftpCredentialSource,
  credType: SftpCredentialMethod,
): AuthoredCredential {
  return { ...fieldCredential(source), credType };
}

/**
 * The change a save sends for an opened configuration's connection: each
 * setting `edited` states otherwise than `opened`, the form the file filled
 * in, `null` for one it leaves out, and a credential or key passphrase only
 * where one was chosen. Undefined where the two state the same connection.
 */
export function openedServerChange(
  opened: SftpConnectionFormValues,
  edited: SftpConnectionFormValues,
): OpenedSftpServerChange | undefined {
  const before = connectionFields(opened);
  const after = connectionFields(edited);
  const change: Record<string, unknown> = {};
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const field = name as keyof typeof after;
    if (JSON.stringify(after[field]) !== JSON.stringify(before[field]))
      change[name] = after[field] ?? null;
  }
  if (edited.source !== undefined)
    change.credential = authoredCredential(edited.source, edited.method);
  if (passphraseChosen(edited.passphrase))
    change.privateKeyPassphrase = fieldCredential(edited.passphrase);
  return Object.keys(change).length === 0 ? undefined : change;
}

/** The server a run connects to once `edited` is saved over `opened`. */
export function editedSftpServer(
  opened: DisclosedSftpServer,
  edited: SftpConnectionFormValues,
): DisclosedSftpServer {
  const credentialMethod =
    edited.source !== undefined ? edited.method : opened.credentialMethod;
  return {
    ...connectionFields(edited),
    ...(credentialMethod !== undefined ? { credentialMethod } : {}),
  };
}
