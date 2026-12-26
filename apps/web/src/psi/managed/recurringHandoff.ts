import {
  MAX_JOB_HANDOFF_RESPONSE_BYTES,
  readBoundedJson,
} from "@psi/jobClient/jobApiBody";
import { releasePageUrl } from "@components/projectLinks";

import { CONSOLE_MOUNT_POINTS } from "@alcove/printed-run-commands/containerMountPoints";
import { WINDOWS_SHARED_FOLDER_PLACEHOLDERS } from "@alcove/printed-run-commands/handoffBindPaths";

import type {
  HandoffKeptCredential,
  HandoffSigningSetting,
  JobHandoff,
  JobHandoffTemplate,
} from "@alcove/console-job-api/jobHandoff";
import type { HandoffBindPath } from "@alcove/printed-run-commands/handoffBindPaths";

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
    credentialKept,
    usedSigningIdentity,
    signingSettingsToSet,
    bindPaths,
    template,
  } = body as Record<string, unknown>;
  if (mode !== "exchange" && mode !== "zeroSetup") return null;
  if (channel !== "sftp" && channel !== "filedrop" && channel !== "webrtc")
    return null;
  if (typeof usedKeyFile !== "boolean") return null;
  if (typeof keyFileBesideConfiguration !== "boolean") return null;
  if (typeof credentialPasted !== "boolean") return null;
  if (
    credentialKept !== undefined &&
    credentialKept !== "account" &&
    credentialKept !== "mount"
  )
    return null;
  if (typeof usedSigningIdentity !== "boolean") return null;
  const parsedSigningSettings = parseSigningSettings(signingSettingsToSet);
  if (parsedSigningSettings === null) return null;
  const parsedBindPaths = parseBindPaths(bindPaths);
  if (parsedBindPaths === null) return null;
  const parsedTemplate = parseTemplate(template);
  if (parsedTemplate === null) return null;
  return {
    mode,
    channel,
    usedKeyFile,
    keyFileBesideConfiguration,
    credentialPasted,
    ...(credentialKept === undefined ? {} : { credentialKept }),
    usedSigningIdentity,
    ...(parsedSigningSettings.length > 0
      ? { signingSettingsToSet: parsedSigningSettings }
      : {}),
    bindPaths: parsedBindPaths,
    template: parsedTemplate,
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

/** What the panel asks the operator to set each missing signing setting to. */
const SIGNING_SETTING_REMEDY: Record<HandoffSigningSetting, string> = {
  "linkage_terms.identity": "linkage_terms.identity to this party's name",
  "signing.identity_file":
    "signing.identity_file to the path of your signing key file",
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
    "This configuration signs receipts (signing.mode: " +
    `certificate) but does not set ${settings.join(" or ")}, so Alcove ` +
    "refuses to run it. Set " +
    settings.map((setting) => SIGNING_SETTING_REMEDY[setting]).join(" and ") +
    ", or set signing.mode to none to run unsigned."
  );
}

const { sharedFolder, outboundSharedFolder } = CONSOLE_MOUNT_POINTS;

/** Which scheduled run reads the kept credential files, and what any other
 * needs. */
const KEPT_CREDENTIAL_READERS: Record<HandoffKeptCredential, string> = {
  account:
    "An installed Alcove reads those files when your account runs it on this " +
    "computer. For a container or another machine, save each credential to " +
    "its own file there and set its credential path to that file.",
  mount:
    "A scheduled run reads those files only in a container with the same " +
    "volume at the same path. Otherwise, save each credential to its own " +
    "file and set its credential path to that file.",
};

/**
 * How a scheduled run on Windows reaches a shared folder Docker cannot open:
 * the exchange command the setup script printed, where the files are still in
 * the working folder, or a volume in the Windows commands the panel shows.
 * The script makes one volume of the folder holding both folders of a pair on
 * one share, so a pair takes a run for each.
 */
function networkFolderCaveat(
  workingFolder: boolean,
  split: boolean,
  version: string | undefined,
): string {
  const [shared, inbound, outbound] = WINDOWS_SHARED_FOLDER_PLACEHOLDERS.map(
    (folder) => `type=bind,src=${folder}`,
  );
  const script =
    "Setup-AlcoveFileDrop.ps1 only from the release page at " +
    `${releasePageUrl(version)}. `;
  const download = workingFolder
    ? "If you ran the Windows setup script on this computer, use the " +
      "exchange command it printed, which reads input.csv in your input " +
      "folder, and leave alcove.yaml as it is. Otherwise, download " +
      script
    : `Download ${script}`;
  const run =
    "In the folder you saved it in, run powershell -ExecutionPolicy Bypass " +
    "-File .\\Setup-AlcoveFileDrop.ps1 " +
    (split
      ? "once for each folder, pressing Enter when it asks for the folder " +
        "you write into. "
      : "to make a volume for the shared folder. ");
  return (
    "On Windows, Docker cannot open a mapped drive or a network path. " +
    download +
    run +
    "In each Windows command, put type=volume,src=VOLUME in place of " +
    (split
      ? `${inbound} and of ${outbound}, with the name of that folder's ` +
        "volume as VOLUME."
      : `${shared}, with the volume's name as VOLUME.`)
  );
}

/**
 * The panel's "Before you schedule it" list, in order: a signing setting
 * Alcove would refuse to run without, the machine-specific paths to set, a
 * shared folder on a network location, the pasted credential, and the host-key
 * pin. `version` is this build's release, which the setup script is downloaded
 * from.
 */
export function handoffCaveats(
  handoff: JobHandoff,
  version?: string,
): Array<string> {
  const { channel, credentialPasted, credentialKept } = handoff;
  const caveats: Array<string> = [];
  if (handoff.signingSettingsToSet !== undefined)
    caveats.push(unsetSigningSettingsCaveat(handoff.signingSettingsToSet));
  const workingFolder = handoff.template.kind === "workingFolder";
  const split = handoff.bindPaths.some(
    ({ path }) => path === outboundSharedFolder,
  );
  const installed = split
    ? "For an installed Alcove, set both to the folders on the machine that " +
      "runs the schedule."
    : "For an installed Alcove, set it to the shared folder on the machine " +
      "that runs the schedule.";
  if (credentialKept !== undefined)
    caveats.push(
      "The connection details and host-key fingerprint are in alcove.yaml, " +
        "which also names a file the console keeps for each SFTP credential " +
        "you pasted (a private key and its passphrase are two). " +
        KEPT_CREDENTIAL_READERS[credentialKept],
    );
  else if (channel === "sftp" && workingFolder)
    caveats.push(
      "The connection details and host-key fingerprint are in alcove.yaml, " +
        "but each credential path in it is this console's - set each to its " +
        "file on the machine that runs the schedule.",
    );
  else if (channel === "filedrop" && workingFolder)
    caveats.push(
      split
        ? "The Docker commands mount your two shared folders at " +
            `${sharedFolder} and ${outboundSharedFolder}. If alcove.yaml ` +
            "names other paths, set connection.inbound_path to " +
            `${sharedFolder} and connection.outbound_path to ` +
            `${outboundSharedFolder}. ${installed}`
        : `The Docker commands mount the shared folder at ${sharedFolder}. ` +
            "If alcove.yaml names another path, set connection.path to " +
            `${sharedFolder}. ${installed}`,
    );
  else if (channel === "sftp")
    caveats.push(
      "The connection details and host-key fingerprint are filled in, " +
        "but each credential path is a placeholder - set each to its file on " +
        "the machine that runs the schedule.",
    );
  else if (channel === "filedrop" && handoff.template.kind === "config")
    caveats.push(
      split
        ? `alcove.yaml names your two shared folders at ${sharedFolder} and ` +
            `${outboundSharedFolder}, where the Docker commands mount them. ` +
            installed
        : `alcove.yaml names the shared folder at ${sharedFolder}, where the ` +
            `Docker commands mount it. ${installed}`,
    );
  else if (channel === "filedrop")
    caveats.push(
      split
        ? "The two shared folder paths are placeholders. Set them to the " +
            "folders on the machine that runs the schedule."
        : "The shared folder path is a placeholder. Set it to the shared " +
            "folder on the machine that runs the schedule.",
    );
  if (channel === "filedrop")
    caveats.push(networkFolderCaveat(workingFolder, split, version));
  if (credentialPasted && credentialKept === undefined)
    caveats.push(
      "A scheduled run cannot read the files the console wrote pasted SFTP " +
        "credentials to. Save each one you pasted (a private key and its " +
        "passphrase are two) to its own file on the scheduling machine and " +
        "point its credential path at that file.",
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
