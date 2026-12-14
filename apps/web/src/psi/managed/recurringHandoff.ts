import {
  MAX_JOB_HANDOFF_RESPONSE_BYTES,
  readBoundedJson,
} from "@psi/jobClient/jobApiBody";

import type {
  HandoffPathsAsRead,
  HandoffSameMachineCredential,
  HandoffSameMachineLines,
  HandoffSigningSetting,
  JobHandoff,
  JobHandoffTemplate,
} from "@jobContract/jobHandoff";
import type { HandoffBindPath } from "@jobContract/handoffBindPaths";

/**
 * The browser-side reader for `GET /api/jobs/:jobId/handoff`: the recurring-run
 * hand-off the console shows after a completed exchange. It is purely
 * informational -- a failure resolves to null and the panel renders nothing rather
 * than surfacing an error -- so every non-2xx, network error, or malformed body
 * fails safe to null.
 */

/** Fetch the hand-off for a job, or null on any failure. Injectable `fetchImpl`
 * for the tests; the default hits the real same-origin endpoint. */
export async function fetchRecurringHandoff(
  jobId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<JobHandoff | null> {
  try {
    const response = await fetchImpl(`/api/jobs/${jobId}/handoff`, {
      method: "GET",
    });
    if (!response.ok) return null;
    return parseHandoff(
      await readBoundedJson(response, MAX_JOB_HANDOFF_RESPONSE_BYTES),
    );
  } catch {
    return null;
  }
}

/**
 * Validate a hand-off response body into a {@link JobHandoff}, or null when it is
 * not a well-formed hand-off -- a partial or ill-formed body renders nothing
 * rather than a half-built panel. The template is discriminated on `kind`: a
 * `config` holds a `yaml` string, and every kind holds the command it runs as
 * an `argv` array of strings.
 *
 * @internal exported for the unit test.
 */
export function parseHandoff(body: unknown): JobHandoff | null {
  if (body === null || typeof body !== "object" || Array.isArray(body))
    return null;
  const {
    mode,
    channel,
    usedKeyFile,
    keyFileBesideConfiguration,
    credentialPasted,
    usedSigningIdentity,
    signingSettingsToSet,
    pathsAsRead,
    bindPaths,
    template,
    sameMachine,
  } = body as Record<string, unknown>;
  if (mode !== "exchange" && mode !== "zeroSetup") return null;
  if (channel !== "sftp" && channel !== "filedrop" && channel !== "webrtc")
    return null;
  if (typeof usedKeyFile !== "boolean") return null;
  if (typeof keyFileBesideConfiguration !== "boolean") return null;
  if (typeof credentialPasted !== "boolean") return null;
  if (typeof usedSigningIdentity !== "boolean") return null;
  const parsedSigningSettings = parseSigningSettings(signingSettingsToSet);
  if (parsedSigningSettings === null) return null;
  const parsedPathsAsRead = parsePathsAsRead(pathsAsRead);
  if (parsedPathsAsRead === null) return null;
  const parsedBindPaths = parseBindPaths(bindPaths);
  if (parsedBindPaths === null) return null;
  const parsedTemplate = parseTemplate(template);
  if (parsedTemplate === null) return null;
  const parsedSameMachine =
    sameMachine === undefined ? undefined : parseSameMachineLines(sameMachine);
  if (parsedSameMachine === null) return null;
  return {
    mode,
    channel,
    usedKeyFile,
    keyFileBesideConfiguration,
    credentialPasted,
    usedSigningIdentity,
    ...(parsedSigningSettings.length > 0
      ? { signingSettingsToSet: parsedSigningSettings }
      : {}),
    pathsAsRead: parsedPathsAsRead,
    bindPaths: parsedBindPaths,
    template: parsedTemplate,
    ...(parsedSameMachine !== undefined
      ? { sameMachine: parsedSameMachine }
      : {}),
  };
}

/** `value`'s string fields named in `keys`, or null unless it is an object
 * holding a string at each. */
function stringFields<TKey extends string>(
  value: unknown,
  keys: ReadonlyArray<TKey>,
): Record<TKey, string> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return null;
  const record = value as Record<string, unknown>;
  const fields: Partial<Record<TKey, string>> = {};
  for (const key of keys) {
    const field = record[key];
    if (typeof field !== "string") return null;
    fields[key] = field;
  }
  return fields as Record<TKey, string>;
}

/** Whether `value` is an array of strings. */
function isStringArray(value: unknown): value is Array<string> {
  return (
    Array.isArray(value) && value.every((entry) => typeof entry === "string")
  );
}

/** The same-machine credential step, or null unless its settings are strings
 * and its secrets folder, where present, is one. */
function parseSameMachineCredential(
  value: unknown,
): HandoffSameMachineCredential | null {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return null;
  const { settings, secretsFolder } = value as Record<string, unknown>;
  if (!isStringArray(settings)) return null;
  if (secretsFolder !== undefined && typeof secretsFolder !== "string")
    return null;
  return {
    settings,
    ...(secretsFolder !== undefined ? { secretsFolder } : {}),
  };
}

/** The same-machine lines, or null unless each platform's lines present are
 * strings, at least one platform is present, the placeholders and volumes
 * are strings, and the credential step, where present, is well formed. */
function parseSameMachineLines(value: unknown): HandoffSameMachineLines | null {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return null;
  const { posix, windows, placeholders, volumes, inputFolder, credential } =
    value as Record<string, unknown>;
  const parsedPosix =
    posix === undefined
      ? undefined
      : stringFields(posix, [
          "runCommand",
          "cronLine",
          "podmanRunCommand",
          "podmanCronLine",
        ]);
  const parsedWindows =
    windows === undefined
      ? undefined
      : stringFields(windows, ["runCommand", "taskSchedulerLine"]);
  if (parsedPosix === null || parsedWindows === null) return null;
  if (parsedPosix === undefined && parsedWindows === undefined) return null;
  if (!isStringArray(placeholders) || !isStringArray(volumes)) return null;
  if (typeof inputFolder !== "boolean") return null;
  const parsedCredential =
    credential === undefined
      ? undefined
      : parseSameMachineCredential(credential);
  if (parsedCredential === null) return null;
  return {
    ...(parsedPosix !== undefined ? { posix: parsedPosix } : {}),
    ...(parsedWindows !== undefined ? { windows: parsedWindows } : {}),
    placeholders,
    volumes,
    inputFolder,
    ...(parsedCredential !== undefined ? { credential: parsedCredential } : {}),
  };
}

/** The bind paths, or null unless each is an absolute path and a boolean. */
function parseBindPaths(value: unknown): Array<HandoffBindPath> | null {
  if (!Array.isArray(value)) return null;
  const bindPaths: Array<HandoffBindPath> = [];
  for (const entry of value as Array<unknown>) {
    if (entry === null || typeof entry !== "object") return null;
    const { path, readOnly } = entry as Record<string, unknown>;
    if (typeof path !== "string" || !path.startsWith("/")) return null;
    if (typeof readOnly !== "boolean") return null;
    bindPaths.push({ path, readOnly });
  }
  return bindPaths;
}

/** The paths-as-read record, or null unless it is an object holding exactly
 * the three booleans. */
function parsePathsAsRead(value: unknown): HandoffPathsAsRead | null {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return null;
  const { credential, sharedDirectory, signing } = value as Record<
    string,
    unknown
  >;
  if (
    typeof credential !== "boolean" ||
    typeof sharedDirectory !== "boolean" ||
    typeof signing !== "boolean"
  )
    return null;
  return { credential, sharedDirectory, signing };
}

/** What the panel asks the operator to set each missing signing setting to. */
const SIGNING_SETTING_REMEDY: Record<HandoffSigningSetting, string> = {
  "linkage_terms.identity": "linkage_terms.identity to this party's name",
  "signing.identity_file":
    "signing.identity_file to the path of your signing identity file",
};

/** The settings list a hand-off may state, with absent read as none and
 * anything else as a malformed body (null). */
function parseSigningSettings(
  value: unknown,
): Array<HandoffSigningSetting> | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const settings: Array<HandoffSigningSetting> = [];
  for (const setting of value) {
    if (
      typeof setting !== "string" ||
      !Object.hasOwn(SIGNING_SETTING_REMEDY, setting)
    )
      return null;
    settings.push(setting as HandoffSigningSetting);
  }
  return settings;
}

/**
 * The caveat for a `certificate`-mode configuration missing settings Alcove
 * refuses to run it without, naming each setting and what to set it to.
 */
export function unsetSigningSettingsCaveat(
  settings: ReadonlyArray<HandoffSigningSetting>,
): string {
  return (
    "This configuration signs receipts with a certificate (signing.mode: " +
    `certificate) but does not set ${settings.join(" or ")}, so Alcove ` +
    "refuses to run it. Set " +
    settings.map((setting) => SIGNING_SETTING_REMEDY[setting]).join(" and ") +
    ", or set signing.mode to none to run unsigned."
  );
}

/**
 * The step a scheduled run on the console's machine needs where the run's
 * SFTP credential is in no folder the same-machine commands mount.
 */
export function sameMachineCredentialStep({
  settings,
  secretsFolder,
}: HandoffSameMachineCredential): string {
  const setting =
    settings.length > 0
      ? settings.join(" and ")
      : "the credential setting under connection.server";
  const first =
    "The SFTP credential this run used is not in a folder these commands " +
    "mount, so a scheduled run cannot read it.";
  if (secretsFolder !== undefined)
    return (
      `${first} Save it as a file in your secrets folder and set ${setting} ` +
      `in alcove.yaml to @${secretsFolder}/ followed by the file's name.`
    );
  return (
    `${first} Save it as a file in a folder of its own and start the ` +
    "console with that folder mounted read-only as its secrets folder, so " +
    `these commands mount it too. Then set ${setting} in alcove.yaml to @ ` +
    "followed by the file's path in the secrets folder as the console sees it."
  );
}

/**
 * The panel's "Before you schedule it" list, in order: a signing setting
 * Alcove would refuse to run without, the machine-specific paths -- each
 * named as the opened configuration's own to confirm, or as a placeholder to
 * set -- the pasted credential, and the host-key pin.
 */
export function handoffCaveats(handoff: JobHandoff): Array<string> {
  const { channel, pathsAsRead, credentialPasted } = handoff;
  const caveats: Array<string> = [];
  if (handoff.signingSettingsToSet !== undefined)
    caveats.push(unsetSigningSettingsCaveat(handoff.signingSettingsToSet));
  const workingFolder = handoff.template.kind === "workingFolder";
  if (channel === "sftp" && workingFolder)
    caveats.push(
      "The connection details and host-key fingerprint are in alcove.yaml, " +
        "but its credential path is this console's - set it to the " +
        "credential file on the machine that runs the schedule.",
    );
  else if (channel === "filedrop" && workingFolder)
    caveats.push(
      "The shared folder path in alcove.yaml is this console's. Set it to " +
        "the shared folder on the machine that runs the schedule.",
    );
  else if (channel === "sftp")
    caveats.push(
      pathsAsRead.credential
        ? "The connection details and host-key fingerprint are filled in, " +
            "and the credential path is the one in the configuration you " +
            "opened - check that the file is at that path on the machine " +
            "that runs the schedule."
        : "The connection details and host-key fingerprint are filled in, " +
            "but the credential path is a placeholder - set it to the " +
            "credential file on the machine that runs the schedule.",
    );
  else if (channel === "filedrop")
    caveats.push(
      pathsAsRead.sharedDirectory
        ? "The shared folder path is the one in the configuration you " +
            "opened. Check that the shared folder is at that path on the " +
            "machine that runs the schedule."
        : "The shared folder path is a placeholder. Set it to the shared " +
            "folder on the machine that runs the schedule.",
    );
  if (pathsAsRead.signing)
    caveats.push(
      "The signing identity path is the one in the configuration you " +
        "opened - check that signing.identity_file names the right location " +
        "on the machine that runs the schedule.",
    );
  if (credentialPasted)
    caveats.push(
      pathsAsRead.credential
        ? "The SFTP credential you pasted into the console is not saved as " +
            "a file. Save it on the scheduling machine at the credential " +
            "path the configuration names."
        : "The SFTP credential you pasted into the console is not saved as " +
            "a file. Save it to a file on the scheduling machine and point " +
            "the credential path at that file.",
    );
  if (channel === "sftp")
    caveats.push(
      "The host key is already pinned, so scheduled runs connect without a " +
        "prompt.",
    );
  return caveats;
}

function parseTemplate(value: unknown): JobHandoffTemplate | null {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return null;
  const { kind, argv } = value as { kind?: unknown; argv?: unknown };
  if (!isCommandArgv(argv)) return null;
  if (kind === "config") {
    const { yaml } = value as { yaml?: unknown };
    return typeof yaml === "string" && yaml.length > 0
      ? { kind: "config", yaml, argv }
      : null;
  }
  if (kind === "workingFolder") return { kind: "workingFolder", argv };
  if (kind === "command") return { kind: "command", argv };
  return null;
}

/** Whether `argv` is an `alcove` command line the panel can show: `alcove`,
 * a command or URL, and the input and output positionals last. */
function isCommandArgv(argv: unknown): argv is Array<string> {
  return (
    Array.isArray(argv) &&
    argv.length >= 4 &&
    argv[0] === "alcove" &&
    argv.every((token): token is string => typeof token === "string")
  );
}

/**
 * Join a command's argv tokens into one copy-pasteable line, single-quoting any
 * token with a space or a shell metacharacter so a value like a
 * multi-word `--identity=` label survives the copy intact. A token with no such
 * character is emitted bare. The tokens are server-composed and secret-free (the
 * connection URL, portable flags, and placeholders), so this is display shaping,
 * not a security boundary. A token `verbatim` accepts is emitted as it stands,
 * for a value the shell is meant to expand. A token `alwaysQuote` accepts is
 * double-quoted whatever it holds: a token holding a placeholder the operator
 * replaces with a path, which stays one argument with a space or a single
 * quote in it.
 */
export function shellJoinCommand(
  argv: ReadonlyArray<string>,
  verbatim: (token: string) => boolean = () => false,
  alwaysQuote: (token: string) => boolean = () => false,
): string {
  return argv
    .map((token) => {
      if (verbatim(token)) return token;
      if (alwaysQuote(token)) return shellDoubleQuoteToken(token);
      return shellQuoteToken(token);
    })
    .join(" ");
}

const SHELL_SAFE_TOKEN = /^[A-Za-z0-9_@%+=:,./-]+$/;

function shellQuoteToken(token: string): string {
  if (token.length > 0 && SHELL_SAFE_TOKEN.test(token)) return token;
  return `'${token.replace(/'/g, "'\\''")}'`;
}

/** The characters a POSIX shell still reads inside double quotes. */
const SHELL_DOUBLE_QUOTE_SPECIAL = /["$`\\]/g;

function shellDoubleQuoteToken(token: string): string {
  return `"${token.replace(SHELL_DOUBLE_QUOTE_SPECIAL, "\\$&")}"`;
}

/**
 * Join a command's argv tokens into one line quoted for cmd.exe, for the
 * Windows Task Scheduler action, which runs under `cmd /c`. cmd.exe does not
 * honor the POSIX single quotes {@link shellJoinCommand} emits, so a token with
 * a space or a cmd metacharacter is wrapped in double quotes (any internal `"`
 * doubled) and a token with none is emitted bare, unless `alwaysQuote` holds
 * for it: a token holding a placeholder the operator replaces with a path that
 * may contain a space. Display shaping for the same server-composed,
 * secret-free tokens, not a security boundary.
 */
export function windowsJoinCommand(
  argv: ReadonlyArray<string>,
  alwaysQuote: (token: string) => boolean = () => false,
): string {
  return argv
    .map((token) => windowsQuoteToken(token, alwaysQuote(token)))
    .join(" ");
}

const CMD_NEEDS_QUOTING = /[\s"&|<>^()%!]/;

function windowsQuoteToken(token: string, alwaysQuote: boolean): string {
  if (!alwaysQuote && token.length > 0 && !CMD_NEEDS_QUOTING.test(token))
    return token;
  return `"${token.replace(/"/g, '""')}"`;
}

/** `text` as a PowerShell double-quoted string: each double quote doubled,
 * and a backtick before each character that would end or expand it, the
 * typographic double quotes PowerShell also reads as quotes included. */
export function powerShellString(text: string): string {
  const escaped = text.replace(/["\u201C\u201D\u201E`$]/g, (character) =>
    character === '"' ? '""' : `\`${character}`,
  );
  return `"${escaped}"`;
}

/** A word left bare in a PowerShell line: it starts with a letter, `_`, `/`
 * or a `.` followed by one of those, so it cannot start a number, an operator, a splat or a comment, and
 * holds none of the characters PowerShell expands or ends a word at. */
const POWERSHELL_BARE_WORD = /^(?:[A-Za-z_/]|\.[A-Za-z_/])[\w./:=@-]*$/;

/** An option left bare in a PowerShell line: only letters, digits and hyphens
 * after its dashes, since PowerShell parses a dash-led word as a parameter. */
const POWERSHELL_BARE_OPTION = /^--?[A-Za-z][A-Za-z0-9-]*$/;

/**
 * Join a command's argv tokens into one line for PowerShell, for the one-off
 * Windows command. A token that is not a bare word or option is a PowerShell
 * double-quoted string ({@link powerShellString}),
 * so a `;`, `$`, `$(...)` or backtick in it reaches the program as text, and so
 * is a token `alwaysQuote` accepts: one holding a placeholder the operator
 * replaces with a path that may contain a space. Windows PowerShell 5.1 does
 * not pass a `"` inside an argument to a program intact.
 */
export function powerShellJoinCommand(
  argv: ReadonlyArray<string>,
  alwaysQuote: (token: string) => boolean = () => false,
): string {
  return argv
    .map((token) =>
      !alwaysQuote(token) &&
      (POWERSHELL_BARE_WORD.test(token) || POWERSHELL_BARE_OPTION.test(token))
        ? token
        : powerShellString(token),
    )
    .join(" ");
}
