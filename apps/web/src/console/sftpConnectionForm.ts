import {
  ConnectionConfigSchema,
  HOST_KEY_FINGERPRINT_REGEX,
  withRetainModeImplications,
} from "@alcove/connection-settings/connection";
import {
  isBareSftpHost,
  isSftpPort,
  parseSftpUrl,
  sftpUrlDirectoryFault,
} from "@alcove/connection-settings/sftpUrl";
import type { SftpUrlFields } from "@alcove/connection-settings/sftpUrl";

import type {
  AuthoredCredential,
  FieldCredential,
  OpenedSftpServerChange,
} from "@alcove/console-job-api/sftpConnection";
import type {
  AuthoredSftpConnectionRequest,
  CredentialMount,
} from "@psi/jobClient/sftpAuthoringClient";
import type { DisclosedSftpServer } from "@alcove/console-job-api/disclosedConfiguration";

/**
 * The pure model behind the console's SFTP connection authoring form: the field
 * set, its validation (a required host and username, an optional port, a required
 * literal host-key fingerprint, and exactly one credential source), the
 * pasted-`sftp://`-URL split, and the single derivation that turns valid fields
 * into the `PUT /api/jobs/sftp` body. No React, no I/O -- the tested boundary for
 * "the form only submits a valid authoring request".
 *
 * The credential is a FILE by default -- one the operator picked from the secrets
 * mount (a locator the server resolves) or a typed `@path` reference -- with a
 * de-emphasized fallback to paste the value, which the server materializes to a
 * file on the console. A private key's optional passphrase comes from the same
 * three sources.
 */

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
  /** Set when the last host input was a pasted address core could not read: the
   * host field was cleared rather than keep text that may hold a password. */
  hostPasteUnreadable?: boolean;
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
interface SftpFormError {
  field: SftpFormField;
  message: string;
}

/** A blocking error over a split directory pair, on one of its two fields. */
interface SftpDirectoryError extends SftpFormError {
  field: "remoteDirectory" | "outboundDirectory";
}

// The shape of a signing partner_fingerprint (43 base64url characters, no
// prefix): a UX heuristic used only to name the "you pasted a signing
// fingerprint" confusion. It is NOT the security control -- the authoritative
// host-key format check is HOST_KEY_FINGERPRINT_REGEX (imported from @alcove/connection-settings, so it
// cannot drift), re-run server-side on every PUT.
const SIGNING_FINGERPRINT_SHAPE = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

/**
 * The fingerprints the fingerprint field holds, in the order written. Neither a
 * comma nor whitespace is in the base64 alphabet a fingerprint is written in, so
 * either separates two entries without ambiguity.
 */
export function hostKeyFingerprintEntries(value: string): Array<string> {
  return value.split(/[\s,]+/).filter((entry) => entry !== "");
}

/** The fingerprint field's text for the fingerprints a configuration states. */
export function hostKeyFingerprintField(
  stated: string | ReadonlyArray<string> | undefined,
): string {
  if (stated === undefined) return "";
  return typeof stated === "string" ? stated : stated.join(", ");
}

const SFTP_URL_SCHEME = /^(sftp|ssh):\/\//i;

/** The connection fields a pasted `sftp://` or `ssh://` URL states, or null when
 * the input is not such a URL or its parser refuses it. */
function sftpUrlFieldsOf(input: string): SftpUrlFields | null {
  if (!SFTP_URL_SCHEME.test(input.trim())) return null;
  try {
    return parseSftpUrl(input);
  } catch {
    return null;
  }
}

/** Apply a typed change to the host field: the text is kept as typed, and a
 * value that is not a bare host is reported by the form's bare-host check. */
export function hostTyped(
  values: SftpConnectionFormValues,
  raw: string,
): SftpConnectionFormValues {
  return { ...values, host: raw, hostPasteUnreadable: false };
}

/** Apply a paste into the host field: a full `sftp://` URL is split across the
 * host, username, port, and remote-directory fields. An `sftp://` or `ssh://`
 * address core refuses, or any text holding login details (`@`), clears the
 * field and flags it, since the text may hold a password. Returns `undefined`
 * for any other text, which the input then inserts as typed. A password in the
 * URL is not read: the credential is chosen as a file. */
export function hostPasted(
  values: SftpConnectionFormValues,
  raw: string,
): SftpConnectionFormValues | undefined {
  const parsed = sftpUrlFieldsOf(raw);
  if (parsed === null) {
    if (!SFTP_URL_SCHEME.test(raw.trim()) && !raw.includes("@"))
      return undefined;
    return { ...values, host: "", hostPasteUnreadable: true };
  }
  return {
    ...values,
    hostPasteUnreadable: false,
    host: parsed.host,
    ...(parsed.username !== undefined ? { username: parsed.username } : {}),
    port: parsed.port !== undefined ? String(parsed.port) : values.port,
    remoteDirectory: parsed.path ?? values.remoteDirectory,
  };
}

/** What the form says when the host field holds more than a bare host. */
export const BARE_HOST_REQUIREMENT =
  "Enter just the server address (like sftp.example.org) - not a full URL " +
  "or login details.";

/** What the console says when a pasted address could not be read and the host
 * field was cleared. */
export const UNREADABLE_HOST_PASTE =
  "The pasted address could not be read and was cleared. " +
  BARE_HOST_REQUIREMENT;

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
 * What both SFTP forms say when a split pair names only its outbound half. It
 * lands on the empty INBOUND field, the one the operator has to fill, and offers
 * the other way out of the state -- dropping back to one shared directory.
 */
export const SPLIT_DIRECTORY_BOTH_HALVES_REQUIREMENT =
  "Enter the folder your partner writes to, or choose Use one folder.";

/** What both SFTP forms say, on the OUTBOUND field, while separate folders are
 * chosen and it is blank. */
export const SPLIT_DIRECTORY_OUTBOUND_REQUIREMENT =
  "Enter the folder you write to, or choose Use one folder.";

/**
 * What the console says when the two halves name one directory. Worded as
 * different folders rather than as differing text, because core
 * refuses only the pairs its own textual comparison can see as one directory
 * -- a trailing slash or a "." segment makes two different strings one
 * folder. Core under-collapses by design: a pair that differs only
 * through ".." segments, case, or the login-home expansion of a relative
 * path is the operator's own to keep distinct, per `pathsResolveToSameDir`'s
 * stated design.
 */
export const SPLIT_DIRECTORY_DISTINCT_REQUIREMENT =
  "Choose two different folders.";

/**
 * The console's wording for core's split-directory verdicts, keyed by the
 * message core produces, each with the field the operator fills to resolve it.
 * Core's refines stay the single statement of WHEN a pair is wrong; these say it
 * in the labels this form shows, because core words its rules over
 * `inbound_path` and `outbound_path` -- configuration keys the console never
 * puts in front of an operator.
 *
 * An unmapped verdict falls through in core's own words rather than being
 * swallowed; the form-model tests drive every pair shape this form can compose
 * and hold each one to a mapped message.
 */
const SPLIT_DIRECTORY_CONSOLE_ERRORS = new Map<string, SftpDirectoryError>([
  [
    "inbound_path and outbound_path must be set together; a split " +
      "directory needs both halves",
    {
      field: "remoteDirectory",
      message: SPLIT_DIRECTORY_BOTH_HALVES_REQUIREMENT,
    },
  ],
  [
    "inbound_path and outbound_path must differ",
    {
      field: "outboundDirectory",
      message: SPLIT_DIRECTORY_DISTINCT_REQUIREMENT,
    },
  ],
]);

/**
 * Core's own verdict on a split directory pair, in the console's words and on
 * the field that resolves it, or undefined when the pair is coherent. The rules
 * over the pair -- both halves set together, the two resolving to different
 * directories -- are core's single statement, so this composes the connection
 * core would parse and asks core rather than restating any rule of its own.
 *
 * `retain_files` is set on the composed options because separate folders turn
 * retain mode on for the run; leaving it off would fire the schema's retain
 * refine. A blank
 * inbound half is OMITTED rather than sent as an empty string, so an outbound
 * directory named without an inbound one meets the both-halves-together rule
 * instead of a min-length complaint. A blank outbound half is asked for first:
 * core would read the pair without it as one shared directory. The host is a
 * stand-in, as each form checks its own.
 */
export function splitDirectoryError(
  inbound: string,
  outbound: string,
): SftpDirectoryError | undefined {
  if (outbound === "")
    return {
      field: "outboundDirectory",
      message: SPLIT_DIRECTORY_OUTBOUND_REQUIREMENT,
    };
  const parsed = ConnectionConfigSchema.safeParse({
    channel: "sftp",
    server: {
      host: "sftp.example.org",
      ...(inbound === "" ? {} : { inboundPath: inbound }),
      outboundPath: outbound,
    },
    options: withRetainModeImplications({ retainFiles: true }),
  });
  if (parsed.success) return undefined;
  const coreMessage = parsed.error.issues[0].message;
  return (
    SPLIT_DIRECTORY_CONSOLE_ERRORS.get(coreMessage) ?? {
      field: "outboundDirectory",
      message: coreMessage,
    }
  );
}

/**
 * What the console says when a key passphrase is set while the connection signs
 * in with a password. It states core's `privateKeyPassphrase is only valid with
 * privateKey` rule -- the same one the CLI raises against
 * `--server-private-key-passphrase` -- over the two controls the operator has:
 * the sign-in choice and the passphrase field. Showing it here is what keeps a
 * chosen passphrase from being silently dropped on the way to the console.
 */
export const PASSPHRASE_REQUIRES_PRIVATE_KEY =
  'A key passphrase only decrypts a private key: choose "Private key" under ' +
  '"How Alcove signs in", or clear the passphrase.';

/**
 * What the console says when keyboard-interactive is armed while the connection
 * signs in with a private key. It states core's `keyboard_interactive requires
 * password` rule -- the same one the CLI raises against
 * `--server-keyboard-interactive` -- over the controls the operator has.
 */
export const KEYBOARD_INTERACTIVE_REQUIRES_PASSWORD =
  "Answering the server's prompts sends the password, so it needs one: choose " +
  '"Password" under "How Alcove signs in", or turn this off.';

/**
 * The console's wording for core's credential-coherence verdicts, keyed by the
 * message core produces, each with the field the operator changes to resolve it.
 * Core's refines stay the single statement of WHICH credential combinations are
 * coherent; these say it in the labels this form shows, because core words its
 * rules over `privateKeyPassphrase` and `keyboard_interactive` -- configuration
 * keys the console never puts in front of an operator, and which the CLI in turn
 * words as flag names.
 *
 * An unmapped verdict falls through in core's own words rather than being
 * swallowed; the form-model tests drive every credential combination this form
 * can compose and hold each one to a mapped message.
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
 * the credential source have their own errors above, so feeding core the real
 * ones here would answer a coherence question with an unrelated verdict. */
const CREDENTIAL_PROBE_HOST = "sftp.invalid";
const CREDENTIAL_PROBE_REF = "@/credential-file";

/**
 * Core's own verdict on the credential combination the form has composed, in the
 * console's words and on the control that resolves it, or undefined when the
 * combination is coherent. The rules over it -- a passphrase only with a private
 * key, keyboard-interactive only with a password, at most one primary method --
 * are core's single statement, re-run by the console on every `PUT` and by the
 * CLI on every run, so this composes the connection core would parse and asks
 * core rather than restating any rule of its own.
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
  const coreMessage = parsed.error.issues[0].message;
  return (
    CREDENTIAL_CONSOLE_ERRORS.get(coreMessage) ?? {
      field: "credential",
      message: coreMessage,
    }
  );
}

/**
 * The first blocking error on the form, or undefined when the fields are savable.
 * Host, username, a literal fingerprint, and a credential source are required, as
 * is each folder of a split pair; the port is optional but bounded; a typed
 * credential or passphrase must be an `@path`.
 * Each fingerprint is validated against @alcove/connection-settings's `HOST_KEY_FINGERPRINT_REGEX`, and a
 * value shaped like a signing fingerprint gets the confusion message. The two
 * companions of a sign-in method -- the key passphrase and keyboard-interactive
 * -- are held to core's rules over the combination by
 * {@link credentialCoherenceError}, so a companion left armed against the other
 * method blocks the save on its own control instead of being dropped in silence.
 *
 * `directExchange` holds the connection to what a direct exchange's command
 * line can state: a remote directory with an `sftp://` URL form
 * ({@link directDirectoryError}). `kept` is the credential an opened
 * configuration's connection keeps where none is chosen here.
 */
export function sftpFormError(
  values: SftpConnectionFormValues,
  directExchange = false,
  kept?: KeptCredential,
): SftpFormError | undefined {
  if (values.host.trim() === "" && values.hostPasteUnreadable === true)
    return { field: "host", message: UNREADABLE_HOST_PASTE };
  if (values.host.trim() === "")
    return { field: "host", message: "Enter the SFTP server address." };
  if (!isBareSftpHost(values.host.trim()))
    return { field: "host", message: BARE_HOST_REQUIREMENT };
  if (values.username.trim() === "")
    return {
      field: "username",
      message: "Enter the username for the SFTP account.",
    };
  const outboundDirectory = values.outboundDirectory?.trim();
  if (directExchange) {
    const directoryError = directDirectoryError(
      values.remoteDirectory.trim(),
      outboundDirectory !== undefined,
    );
    if (directoryError !== undefined) return directoryError;
  }
  if (outboundDirectory !== undefined) {
    const splitError = splitDirectoryError(
      values.remoteDirectory.trim(),
      outboundDirectory,
    );
    if (splitError !== undefined) return splitError;
  }
  const port = values.port.trim();
  if (port !== "") {
    if (!isSftpPort(Number(port)))
      return {
        field: "port",
        message: "Enter a port number between 1 and 65535.",
      };
  }
  const fingerprintError = fingerprintErrorFor(values.hostKeyFingerprint);
  if (fingerprintError !== undefined)
    return { field: "hostKeyFingerprint", message: fingerprintError };

  const sourceError =
    values.source === undefined && keepsCredential(values, kept)
      ? undefined
      : credentialSourceError(values.source);
  if (sourceError !== undefined)
    return { field: "credential", message: sourceError };

  // The combination first, then the shape: a passphrase set against a password
  // sign-in is answered by the rule that explains it, not by a reference-format
  // complaint about a field that does not belong there at all.
  const coherenceError = credentialCoherenceError(values);
  if (coherenceError !== undefined) return coherenceError;

  const passphraseError =
    values.method === "private_key" && values.passphrase !== undefined
      ? passphraseSourceError(values.passphrase)
      : undefined;
  return passphraseError === undefined
    ? undefined
    : { field: "passphrase", message: passphraseError };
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
      "Enter the credential as an @-file reference to an absolute path " +
      "inside the console, e.g. @/secrets/sftp-password.txt."
    );
  // A pasted value must be non-empty; whitespace is significant in a secret, so
  // it is not trimmed. An opened paste with an empty value is a raw source with an
  // empty string (not an absent source), so this dedicated message is reachable
  // and renders at the paste field.
  if (source.kind === "raw" && source.value === "")
    return "Enter the pasted credential value, or choose a file instead.";
  return undefined;
}

/** The fingerprint field's error message, or undefined when every entry it holds
 * is a valid literal OpenSSH SHA256 host-key fingerprint. */
export function fingerprintErrorFor(value: string): string | undefined {
  const entries = hostKeyFingerprintEntries(value);
  if (entries.length === 0) return "Enter the server's identity fingerprint.";
  for (const [index, entry] of entries.entries()) {
    const error = fingerprintEntryError(entry);
    if (error === undefined) continue;
    return entries.length === 1
      ? error
      : `Fingerprint ${index + 1} (${fingerprintPreview(entry)}): ${error}`;
  }
  return undefined;
}

// Long enough to tell entries apart by their start, short enough that a pasted
// value is not echoed back whole.
const FINGERPRINT_PREVIEW_LENGTH = 16;

/** The start of a fingerprint entry, for naming it in a message. */
function fingerprintPreview(entry: string): string {
  return entry.length <= FINGERPRINT_PREVIEW_LENGTH
    ? entry
    : `${entry.slice(0, FINGERPRINT_PREVIEW_LENGTH)}...`;
}

/** One fingerprint entry's error message, or undefined when it is valid. */
function fingerprintEntryError(fingerprint: string): string | undefined {
  if (HOST_KEY_FINGERPRINT_REGEX.test(fingerprint)) return undefined;
  if (fingerprint.startsWith("@"))
    return "Enter a literal fingerprint, not an @-file reference.";
  if (SIGNING_FINGERPRINT_SHAPE.test(fingerprint))
    return (
      "This looks like a signing fingerprint (43 characters, no prefix), not " +
      "the server's identity fingerprint. A server identity fingerprint starts " +
      "with SHA256: - ask whoever runs the SFTP server for it."
    );
  return (
    "Enter the server's identity fingerprint in SHA256: form (SHA256: " +
    "followed by 43 characters)."
  );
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
