import fs from "node:fs";
import path from "node:path";

import { z } from "zod";

import {
  ConnectionConfigSchema,
  HOST_KEY_FINGERPRINT_REGEX,
  withRetainModeImplications,
} from "@alcove/connection-settings/connection";
import {
  SftpPortSchema,
  isBareSftpHost,
} from "@alcove/connection-settings/sftpUrl";

import {
  CREDENTIAL_FILE_FIELDS,
  CREDENTIAL_FILE_FIELD_SPELLINGS,
  credentialFileReference,
} from "@alcove/printed-run-commands/connectionPathFields";

import {
  consoleOwnedCredentialField,
  consoleOwnedCredentialMessage,
  consoleOwnedMountPath,
} from "./consoleOwnedFiles";
import {
  materializeSftpCredential,
  removeSftpCredentialFile,
} from "./sftpScratch";
import { JobApiConfigError } from "./gate";
import { consoleSigningIdentityPaths } from "./signingIdentity";
import { formatIssues } from "./schemaIssueMessage";
import { isPathWithin } from "./pathContainment";
import { resolveMountFile } from "./mountBrowse";
import { unreadableCredentialFields } from "./credentialReadability";

import type {
  AuthoredCredential,
  AuthoredMountRefCredential,
  AuthoredSftpServerRequest,
  FieldCredential,
  JobSftpServerEntry,
} from "@alcove/console-job-api/sftpConnection";
import type { CredentialFileField } from "@alcove/printed-run-commands/connectionPathFields";
import type { RefusedSftpServer } from "@alcove/console-job-api/jobCreateRefusal";

/**
 * The strict allowlist of fields the server block may hold -- stricter than
 * @alcove/connection-settings's SFTP server schema, which is non-strict and admits blocks the console
 * must never see: `provision` (whose auth block holds inline HTTP credentials)
 * and the detected-but-rejected `certificate`/`known_hosts`. Any key outside
 * this list fails validation naming the key, so an operator cannot smuggle -- or
 * typo -- a field into the composed connection.
 *
 * The split `inbound_path`/`outbound_path` pair IS admitted: a remote directory
 * layout on the partner's SFTP host, the same class of value as `path`, holding
 * no credential and driving no pre-connect egress. Which of the two directory
 * forms is coherent stays the library's call, decided by the composition check
 * below.
 */
const jobSftpServerEntrySchema: z.ZodType<JobSftpServerEntry> = z.strictObject({
  host: z.string().min(1),
  port: SftpPortSchema.optional(),
  username: z.string().min(1).optional(),
  path: z.string().min(1).optional(),
  inboundPath: z.string().min(1).optional(),
  outboundPath: z.string().min(1).optional(),
  password: z.string().optional(),
  privateKey: z.string().optional(),
  privateKeyPassphrase: z.string().optional(),
  keyboardInteractive: z.boolean().optional(),
  hostKeyFingerprint: z.union([
    z.string(),
    z
      .array(z.string())
      .min(1, "host_key_fingerprint must list at least one fingerprint"),
  ]),
});

const credTypeSchema = z.enum(["password", "private_key"]);

const refCredentialSchema = z.strictObject({
  kind: z.literal("ref"),
  ref: z.string().min(1),
  credType: credTypeSchema,
});

// The two mount ids are an allowlist, so an unknown id fails the parse naming
// the field. Each subPath segment must be a non-empty string; resolveMountFile
// re-admits every segment's shape and re-confines the realpath to the mount.
const mountRefCredentialSchema = z.strictObject({
  kind: z.literal("mountRef"),
  mount: z.enum(["secrets", "folder"]),
  subPath: z.array(z.string().min(1)).min(1),
  credType: credTypeSchema,
});

// A pasted value. `value` is a non-empty string; a zod failure names the field
// shape (never the submitted value), so a malformed raw credential 400 does not
// echo the secret.
const rawCredentialSchema = z.strictObject({
  kind: z.literal("raw"),
  value: z.string().min(1),
  credType: credTypeSchema,
});

// The connection fields minus the credential and the key passphrase, which are
// pulled aside and validated per-kind after a kind branch, so an unaccepted kind
// reaches a dedicated rejection rather than a generic union error.
const authoredConnectionFieldsSchema = z.strictObject({
  host: z.string().min(1),
  port: SftpPortSchema.optional(),
  username: z.string().min(1).optional(),
  path: z.string().min(1).optional(),
  inboundPath: z.string().min(1).optional(),
  outboundPath: z.string().min(1).optional(),
  hostKeyFingerprint: z.union([
    z.string(),
    z
      .array(z.string())
      .min(1, "host_key_fingerprint must list at least one fingerprint"),
  ]),
  keyboardInteractive: z.boolean().optional(),
});

/**
 * A resolved directory a credential `@path` reference is warned against resolving
 * inside, paired with the operator-facing label and the kind that shapes the
 * warning's reason clause.
 */
interface CredentialRefExclusion {
  dir: string;
  label: string;
  kind: "dataRoot" | "rendezvous";
}

/**
 * The directories a credential `@path` reference must not resolve under: the job
 * data root (client-written per job) and every configured rendezvous mount
 * (partner-reachable through folder sync) -- one on a single-mount console, both
 * legs on a split-provisioned console, since either leg is a folder the partner
 * syncs. Each is added both as its lexical resolve and -- when it exists -- its
 * realpath, so a symlinked exclusion dir is caught too. Duplicates are dropped.
 */
function credentialRefExclusions(
  dataRoot: string,
  rendezvousDirs: ReadonlyArray<string>,
): Array<CredentialRefExclusion> {
  const exclusions: Array<CredentialRefExclusion> = [];
  const seen = new Set<string>();
  const add = (
    dir: string,
    label: string,
    kind: CredentialRefExclusion["kind"],
  ): void => {
    for (const form of [dir, canonicalizeIfPresent(dir)]) {
      if (seen.has(form)) continue;
      seen.add(form);
      exclusions.push({ dir: form, label, kind });
    }
  };
  add(path.resolve(dataRoot), "your folder", "dataRoot");
  for (const rendezvousDir of rendezvousDirs)
    add(path.resolve(rendezvousDir), "the shared folder", "rendezvous");
  return exclusions;
}

/** Canonicalize `dir` to its realpath, or return it unchanged when it does not
 * yet exist (the data root is created lazily on the first job). */
function canonicalizeIfPresent(dir: string): string {
  try {
    return fs.realpathSync(dir);
  } catch {
    return dir;
  }
}

/**
 * Validate a raw SFTP server block into a {@link JobSftpServerEntry} against the
 * console's rules -- strict field allowlist, mandatory literal fingerprint,
 * credential-must-be-an-existing-`@path`, library-schema compose. Used by the
 * request-sourced authoring path. A credential that resolves inside an excluded
 * directory is a non-blocking warning, not a hard error, so the returned
 * `credentialWarnings` contains one entry per offending credential field (empty
 * when every credential resolves safely outside). A credential naming one of
 * the console's own files ({@link consoleOwnedCredentialField}) is refused.
 */
function validateServerEntry(
  rawEntry: unknown,
  exclusions: Array<CredentialRefExclusion>,
  ownedRoots: ConsoleOwnedRoots,
): { entry: JobSftpServerEntry; credentialWarnings: Array<string> } {
  if (
    rawEntry === null ||
    typeof rawEntry !== "object" ||
    Array.isArray(rawEntry)
  )
    throw new JobApiConfigError("server must be a mapping of server fields");

  const camelized = camelizeEntryKeys(rawEntry as Record<string, unknown>);
  const result = jobSftpServerEntrySchema.safeParse(camelized);
  if (!result.success)
    throw new JobApiConfigError(formatIssues(result.error.issues, "server"));
  const entry = result.data;

  assertBareHost(entry.host);
  assertLiteralFingerprints(entry.hostKeyFingerprint);
  const credentialWarnings: Array<string> = [];
  for (const field of CREDENTIAL_FILE_FIELDS)
    credentialWarnings.push(
      ...collectCredentialRefWarnings(field, entry[field], exclusions),
    );
  const owned = consoleOwnedCredentialField(
    entry,
    ownedRoots.folder,
    ownedRoots,
    consoleSigningIdentityPaths(ownedRoots.folder),
  );
  if (owned !== undefined)
    throw new JobApiConfigError(
      consoleOwnedCredentialMessage(
        owned.ownedName,
        CREDENTIAL_FIELD_LABELS[owned.field],
      ),
    );
  assertComposesThroughLibrarySchema(entry);

  return { entry, credentialWarnings };
}

/**
 * The outcome of validating a request-sourced authoring body: the resolved server
 * entry, the non-blocking credential warnings (empty when every credential
 * resolves safely outside the excluded directories), and the server-owned scratch
 * file of each PASTED value, the credential's or its passphrase's. The manager
 * tracks those paths to delete the files on clear, delete, or a re-author that
 * replaces them -- a pasted secret must not outlive the connection it belongs to.
 * A file reference (`ref`/`mountRef`) adds none: its file is the operator's own
 * and is never touched.
 */
interface ValidatedAuthoredSftpServer {
  entry: JobSftpServerEntry;
  credentialWarnings: Array<string>;
  materializedCredentialPaths: Array<string>;
}

/**
 * Validate a request-sourced authoring body ({@link AuthoredSftpServerRequest})
 * into a {@link JobSftpServerEntry} -- the strict field allowlist, mandatory
 * literal fingerprint, credential-must-be-an-existing-`@path`, and library-schema
 * compose -- by folding the resolved credential into a server block and running
 * it through {@link validateServerEntry}. The credential and the key passphrase
 * (each a typed `@path`, a mount locator, or a pasted value materialized under
 * `scratchDir`) always land as an `@path` that runs the same checks. A credential
 * resolving inside the data root or rendezvous mount is a non-blocking warning (naming the field and directory only), not a rejection: a
 * single-mount prototyping operator may reference a credential in their one
 * folder. A validation failure AFTER materialization deletes the just-written
 * files, so a rejected paste leaves nothing at rest. Every failure is a
 * {@link JobApiConfigError} naming a field path only -- never a submitted value,
 * a resolved path, or a secret.
 */
export function validateAuthoredSftpServer(
  rawBody: unknown,
  dataRoot: string,
  rendezvousDirs: ReadonlyArray<string>,
  secretsDir?: string,
  scratchDir?: string,
): ValidatedAuthoredSftpServer {
  if (rawBody === null || typeof rawBody !== "object" || Array.isArray(rawBody))
    throw new JobApiConfigError(
      "connection must be a mapping of connection fields",
    );
  const {
    credential: rawCredential,
    privateKeyPassphrase: rawPassphrase,
    ...rawConnection
  } = rawBody as Record<string, unknown>;

  const parsed = authoredConnectionFieldsSchema.safeParse(rawConnection);
  if (!parsed.success)
    throw new JobApiConfigError(
      formatIssues(parsed.error.issues, "connection"),
    );
  const body = parsed.data;
  const { credType, ...credential } = parseCredentialForm(
    rawCredential,
    AUTHORED_CREDENTIAL_SCHEMAS,
    "connection.credential",
  );
  const passphrase =
    rawPassphrase === undefined
      ? undefined
      : parseCredentialForm(
          rawPassphrase,
          FIELD_CREDENTIAL_SCHEMAS,
          "connection.privateKeyPassphrase",
        );

  const materializedCredentialPaths: Array<string> = [];
  const referenceOf = (
    chosen: FieldCredential,
    field: CredentialFileField,
    fieldPath: string,
  ): string => {
    const { reference, materializedPath } = resolveFieldCredential(
      chosen,
      field,
      fieldPath,
      { secrets: secretsDir, folder: dataRoot },
      scratchDir,
    );
    if (materializedPath !== undefined)
      materializedCredentialPaths.push(materializedPath);
    return reference;
  };
  try {
    const field = credType === "password" ? "password" : "privateKey";
    const rawEntry: Record<string, unknown> = {
      host: body.host,
      ...(body.port !== undefined ? { port: body.port } : {}),
      ...(body.username !== undefined ? { username: body.username } : {}),
      ...(body.path !== undefined ? { path: body.path } : {}),
      ...(body.inboundPath !== undefined
        ? { inboundPath: body.inboundPath }
        : {}),
      ...(body.outboundPath !== undefined
        ? { outboundPath: body.outboundPath }
        : {}),
      [field]: referenceOf(credential, field, "connection.credential"),
      ...(passphrase !== undefined
        ? {
            privateKeyPassphrase: referenceOf(
              passphrase,
              "privateKeyPassphrase",
              "connection.privateKeyPassphrase",
            ),
          }
        : {}),
      ...(body.keyboardInteractive !== undefined
        ? { keyboardInteractive: body.keyboardInteractive }
        : {}),
      hostKeyFingerprint: body.hostKeyFingerprint,
    };
    const { entry, credentialWarnings } = validateServerEntry(
      rawEntry,
      credentialRefExclusions(dataRoot, rendezvousDirs),
      { folder: dataRoot, secrets: secretsDir },
    );
    return { entry, credentialWarnings, materializedCredentialPaths };
  } catch (error) {
    materializedCredentialPaths.forEach(removeSftpCredentialFile);
    throw error;
  }
}

/** The schema of each form a credential arrives in, by its `kind`. */
interface CredentialFormSchemas<TForm> {
  ref: z.ZodType<TForm>;
  mountRef: z.ZodType<TForm>;
  raw: z.ZodType<TForm>;
}

const AUTHORED_CREDENTIAL_SCHEMAS: CredentialFormSchemas<AuthoredCredential> = {
  ref: refCredentialSchema,
  mountRef: mountRefCredentialSchema,
  raw: rawCredentialSchema,
};

/** The three forms without the sign-in method, for a request that names the
 * field. */
const FIELD_CREDENTIAL_SCHEMAS: CredentialFormSchemas<FieldCredential> = {
  ref: refCredentialSchema.omit({ credType: true }),
  mountRef: mountRefCredentialSchema.omit({ credType: true }),
  raw: rawCredentialSchema.omit({ credType: true }),
};

// The file's own spelling, compared and never dialed, so its fields are not
// checked further.
const shownServerSchema: z.ZodType<RefusedSftpServer> = z.strictObject({
  host: z.string(),
  port: SftpPortSchema.optional(),
  username: z.string().optional(),
});

/** Parse the server a supplied credential was chosen for: the file's, as the
 * page last knew it.
 *
 * @throws {JobApiConfigError} naming the field, never a submitted value. */
export function parseShownServer(rawServer: unknown): RefusedSftpServer {
  const parsed = shownServerSchema.safeParse(rawServer);
  if (!parsed.success)
    throw new JobApiConfigError(formatIssues(parsed.error.issues, "server"));
  return parsed.data;
}

/** Parse a credential in the form its `kind` names. A refusal names
 * `fieldPath` only, never a submitted value. */
function parseCredentialForm<TForm>(
  rawCredential: unknown,
  schemas: CredentialFormSchemas<TForm>,
  fieldPath: string,
): TForm {
  const kind =
    rawCredential !== null &&
    typeof rawCredential === "object" &&
    !Array.isArray(rawCredential)
      ? (rawCredential as { kind?: unknown }).kind
      : undefined;
  if (kind !== "ref" && kind !== "mountRef" && kind !== "raw")
    throw new JobApiConfigError(
      `${fieldPath}.kind must be "ref", "mountRef", or "raw"`,
    );
  const parsed = schemas[kind].safeParse(rawCredential);
  if (!parsed.success)
    throw new JobApiConfigError(formatIssues(parsed.error.issues, fieldPath));
  return parsed.data;
}

/** A credential as an `@path` reference, with the server-owned scratch file it
 * was materialized to when it arrived as a pasted value, for the caller to
 * delete once nothing uses it. */
interface ResolvedCredential {
  reference: string;
  materializedPath?: string;
}

/**
 * Resolve a credential to an `@path` file reference, whichever form it arrived
 * in:
 * - `kind: "ref"` -- a typed `@path`, passed through verbatim (the documented
 *   exception for a credential outside any listable mount).
 * - `kind: "mountRef"` -- a locator resolved server-side against the mount it
 *   names in `mounts` and rewritten to `@<realpath>`.
 * - `kind: "raw"` -- a pasted value, materialized ONCE to a server-owned 0600
 *   file under `scratchDir` and rewritten to `@<that file>`; the value is
 *   written and dropped, never returned, logged, or placed in argv/env.
 * The reference then runs the SAME `collectCredentialRefWarnings` checks
 * whatever its form. The scratch dir is asserted outside the excluded
 * directories at boot, so a materialized paste never warns. Every failure names
 * `fieldPath` or the mount only -- never a subPath value, a resolved path, or a
 * secret.
 */
function resolveFieldCredential(
  credential: FieldCredential,
  field: CredentialFileField,
  fieldPath: string,
  mounts: CredentialMounts,
  scratchDir: string | undefined,
): ResolvedCredential {
  switch (credential.kind) {
    case "ref":
      return { reference: credential.ref };
    case "mountRef":
      return {
        reference: `@${resolveMountRefPath(credential, mounts, field, fieldPath)}`,
      };
    case "raw": {
      const materializedPath = materializePastedValue(
        credential.value,
        scratchDir,
        fieldPath,
      );
      return { reference: `@${materializedPath}`, materializedPath };
    }
  }
}

/**
 * Write a pasted credential to a server-owned 0600 file under the scratch
 * directory and return its path. The scratch directory is required: a console
 * without it (the API disabled, or boot setup skipped) refuses a paste rather
 * than composing an inline value. A write failure is swallowed into a generic
 * error naming `fieldPath` and holding neither the value nor the path.
 */
function materializePastedValue(
  value: string,
  scratchDir: string | undefined,
  fieldPath: string,
): string {
  if (scratchDir === undefined)
    throw new JobApiConfigError(
      `${fieldPath} is a pasted value, which this console is not ` +
        "configured to accept",
    );
  try {
    return materializeSftpCredential(scratchDir, value);
  } catch {
    throw new JobApiConfigError(
      `${fieldPath} could not be saved on this console`,
    );
  }
}

/** The directories a credential locator's mount id resolves against: the
 * secrets mount (absent when `JOB_SECRETS_DIR` is unset) and the working
 * folder. */
interface CredentialMounts {
  secrets: string | undefined;
  folder: string;
}

/** How a credential-locator refusal names each mount to the operator. */
const CREDENTIAL_MOUNT_LABELS: Record<
  AuthoredMountRefCredential["mount"],
  string
> = { secrets: "the secrets folder", folder: "your folder" };

/**
 * Resolve a credential locator to the absolute path of the `field` credential
 * file it names: `subPath` under the mount it names, to a confined regular
 * file's realpath (never reading its bytes). Both mounts are server-side
 * config; the secrets mount has no data-root fallback, so a
 * `secrets` locator on a console without one is refused rather than resolved
 * in the folder. An unset mount, or a subPath naming no readable regular file
 * (or escaping the mount), is a {@link JobApiConfigError} naming the field and
 * the mount only -- never a path. A `folder` credential takes the same
 * containment warning a typed reference into the folder does.
 */
function resolveMountRefPath(
  locator: {
    mount: AuthoredMountRefCredential["mount"];
    subPath: Array<string>;
  },
  mounts: CredentialMounts,
  field: CredentialFileField,
  fieldPath: string,
): string {
  const mountRoot = mounts[locator.mount];
  if (mountRoot === undefined)
    throw new JobApiConfigError(
      `${fieldPath} names ${CREDENTIAL_MOUNT_LABELS[locator.mount]}, ` +
        "which this console does not have. Choose the file again.",
    );
  const resolved = resolveMountFile(mountRoot, locator.subPath);
  if (resolved === null)
    throw new JobApiConfigError(
      `The ${CREDENTIAL_FIELD_LABELS[field]} file you chose is no longer a ` +
        `readable file in ${CREDENTIAL_MOUNT_LABELS[locator.mount]}. Choose ` +
        "it again.",
    );
  const owned = consoleOwnedMountPath(
    locator.mount,
    mountRoot,
    locator.subPath,
    resolved.absolutePath,
  );
  if (owned !== undefined)
    throw new JobApiConfigError(
      consoleOwnedCredentialMessage(owned, CREDENTIAL_FIELD_LABELS[field]),
    );
  return resolved.absolutePath;
}

/** A credential supplied for one run of an opened configuration in place of
 * the file's own: the `@path` the run passes, the non-blocking containment
 * warnings, and the scratch file a pasted value was written to. */
export interface SuppliedServerCredential {
  reference: string;
  warnings: Array<string>;
  materializedPath?: string;
}

/**
 * Validate a credential supplied for the `field` of an opened configuration
 * into an `@path` the run can read: a typed absolute `@path`, a locator in
 * the secrets mount or the working folder, or a pasted value materialized
 * under `scratchDir`, each through the checks the authored connection's
 * credential takes. A file naming one of the console's own files
 * ({@link consoleOwnedCredentialField}) or one the run cannot read is refused,
 * and a refusal after a paste was written deletes it. Every failure names the
 * field only, never a submitted value, a path, or a secret.
 */
export function validateSuppliedCredential(
  field: CredentialFileField,
  rawCredential: unknown,
  places: {
    dataRoot: string;
    rendezvousDirs: ReadonlyArray<string>;
    secretsDir?: string;
    scratchDir?: string;
    identityPaths: ReadonlyArray<string>;
  },
): SuppliedServerCredential {
  const fieldPath = CREDENTIAL_FILE_FIELD_SPELLINGS[field].yamlPath;
  const credential = parseCredentialForm(
    rawCredential,
    FIELD_CREDENTIAL_SCHEMAS,
    fieldPath,
  );
  const { dataRoot, secretsDir, scratchDir } = places;
  if (credential.kind === "raw" && credential.value.trim() === "")
    throw new JobApiConfigError(
      `The pasted ${CREDENTIAL_FIELD_LABELS[field]} is empty. Paste the ` +
        `${CREDENTIAL_FIELD_LABELS[field]}, or choose the file that holds it.`,
    );
  const { reference, materializedPath } = resolveFieldCredential(
    credential,
    field,
    fieldPath,
    { secrets: secretsDir, folder: dataRoot },
    scratchDir,
  );
  try {
    const warnings = collectCredentialRefWarnings(
      field,
      reference,
      credentialRefExclusions(dataRoot, places.rendezvousDirs),
      fieldPath,
    );
    const owned = consoleOwnedCredentialField(
      { [field]: reference },
      dataRoot,
      {
        folder: dataRoot,
        secrets: secretsDir,
        ...(materializedPath === undefined ? { scratch: scratchDir } : {}),
      },
      places.identityPaths,
    );
    if (owned !== undefined)
      throw new JobApiConfigError(
        consoleOwnedCredentialMessage(
          owned.ownedName,
          CREDENTIAL_FIELD_LABELS[field],
        ),
      );
    if (unreadableCredentialFields({ [field]: reference }, dataRoot).length > 0)
      throw new JobApiConfigError(
        `The console cannot read the ${CREDENTIAL_FIELD_LABELS[field]} file ` +
          "you chose, or it is empty. Check that it is a file with read " +
          "permission, or choose another.",
      );
    return materializedPath !== undefined
      ? { reference, warnings, materializedPath }
      : { reference, warnings };
  } catch (error) {
    if (materializedPath !== undefined)
      removeSftpCredentialFile(materializedPath);
    throw error;
  }
}

/** The mounts whose console-owned top-level entries a credential reference
 * may not name: the working folder and, when mounted, the secrets directory. */
interface ConsoleOwnedRoots {
  folder: string;
  secrets?: string;
}

/**
 * Camelize the block's keys (`host_key_fingerprint` -> `hostKeyFingerprint`);
 * values are never touched. A pair of keys that collide after camelization is
 * rejected rather than letting one silently overwrite the other.
 */
function camelizeEntryKeys(
  rawEntry: Record<string, unknown>,
): Record<string, unknown> {
  const camelized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawEntry)) {
    const camelKey = key.replace(/_([a-z0-9])/g, (_match, char: string) =>
      char.toUpperCase(),
    );
    if (camelKey in camelized)
      throw new JobApiConfigError(
        "server entry sets a key twice after camelization",
      );
    camelized[camelKey] = value;
  }
  return camelized;
}

/**
 * The host must be a bare server address: no userinfo (`@`), no scheme or path
 * (`/`, which also rules out `://`), and no ASCII whitespace. It is a safety
 * check on the client form, so a crafted request cannot smuggle a userinfo- or
 * path-bearing value into the partner-facing invitation endpoint, which mints
 * the host verbatim. Names the field only, never the submitted value.
 */
function assertBareHost(host: string): void {
  if (!isBareSftpHost(host))
    throw new JobApiConfigError(
      "server.host must be a bare server address, without a scheme, a path, " +
        "an @, or whitespace",
    );
}

/**
 * Every fingerprint entry must be a LITERAL in canonical OpenSSH SHA256 form.
 * An `@path` reference -- which the CLI's own loader would accept and resolve
 * -- is rejected here: the console pins host keys with values audited when
 * authored, not indirected through a file a later process resolves.
 */
function assertLiteralFingerprints(fingerprint: string | Array<string>): void {
  const entries = Array.isArray(fingerprint) ? fingerprint : [fingerprint];
  entries.forEach((entry, index) => {
    const fieldPath = Array.isArray(fingerprint)
      ? `server.hostKeyFingerprint.${index}`
      : "server.hostKeyFingerprint";
    if (entry.startsWith("@"))
      throw new JobApiConfigError(
        `${fieldPath} must be a literal fingerprint, not an @-file reference`,
      );
    if (!HOST_KEY_FINGERPRINT_REGEX.test(entry))
      throw new JobApiConfigError(
        `${fieldPath} must be an OpenSSH SHA256 host-key fingerprint ` +
          "(the SHA256: prefix followed by 43 standard base64 characters)",
      );
  });
}

/**
 * A credential field must be an `@path` reference to an ABSOLUTE path, and the
 * referenced file must exist at validation time -- all three are hard errors.
 * Existence and canonicalization go through `realpathSync` only -- the secret
 * bytes are never read into the server; the CLI child resolves the reference at
 * exchange time. A reference resolving inside an exclusion (the data root or a
 * rendezvous mount) is a NON-BLOCKING warning, not a rejection: the console is a
 * single-owner prototyping tool, so a credential in the operator's one mounted
 * folder is guided against, not forbidden. Checked BOTH lexically and by
 * realpath (so a symlink cannot resolve into an excluded dir undetected); at
 * most one warning per field. Messages name the field path and directory label
 * only, never the reference value.
 */
function collectCredentialRefWarnings(
  field: CredentialFileField,
  value: string | undefined,
  exclusions: Array<CredentialRefExclusion>,
  fieldPath = `server.${field}`,
): Array<string> {
  if (value === undefined) return [];
  const refPath = credentialFileReference(value);
  if (refPath === undefined)
    throw new JobApiConfigError(
      `${fieldPath} must be an @-file reference (@/absolute/path); an inline ` +
        "credential value is not accepted",
    );
  if (!path.isAbsolute(refPath))
    throw new JobApiConfigError(
      `${fieldPath} must reference an absolute path after the @`,
    );
  const resolvedRef = path.resolve(refPath);
  let realRef: string;
  try {
    realRef = fs.realpathSync(resolvedRef);
  } catch {
    throw new JobApiConfigError(
      `The ${CREDENTIAL_FIELD_LABELS[field]} file reference names no file ` +
        "the console can see. " +
        (process.platform === "win32"
          ? "Check the path and that your account can open the file, or " +
            "choose the file instead of typing its path."
          : "The console looks for it inside its container, not on your " +
            "computer, so a path on your computer is not found. Choose the " +
            "file from your folder instead of typing it."),
    );
  }
  const excluded =
    matchedExclusion(resolvedRef, exclusions) ??
    matchedExclusion(realRef, exclusions);
  return excluded !== undefined
    ? [credentialContainmentWarning(field, excluded)]
    : [];
}

/** The first excluded directory `candidate` is or is under, else undefined
 * (segment-aware over resolved absolute paths, so a `..`-prefixed sibling is not
 * confused as inside). */
function matchedExclusion(
  candidate: string,
  exclusions: Array<CredentialRefExclusion>,
): CredentialRefExclusion | undefined {
  for (const exclusion of exclusions)
    if (isPathWithin(exclusion.dir, candidate, "at-or-under")) return exclusion;
  return undefined;
}

/** The operator-facing label for a credential field in a warning. */
const CREDENTIAL_FIELD_LABELS: Record<CredentialFileField, string> = {
  password: "password",
  privateKey: "private key",
  privateKeyPassphrase: "private key passphrase",
};

/** Compose the non-blocking warning for a credential that resolves inside an
 * excluded directory: it names the field and the directory only (never the
 * reference, resolved path, or secret), leads with the hazard that is always true
 * for that directory, and points to the better practice. */
function credentialContainmentWarning(
  field: CredentialFileField,
  exclusion: CredentialRefExclusion,
): string {
  const fieldLabel = CREDENTIAL_FIELD_LABELS[field];
  const remediation =
    "For better isolation, move the file to a folder of its own, start the " +
    "console " +
    (process.platform === "win32"
      ? "again with JOB_SECRETS_DIR set to that folder, "
      : "with that folder mounted read-only as its secrets folder " +
        "(add -v <that folder>:/secrets:ro --env JOB_SECRETS_DIR=/secrets to " +
        "docker run), ") +
    "and choose the file there.";
  if (exclusion.kind === "rendezvous")
    return (
      `The ${fieldLabel} credential file is inside ${exclusion.label}, which you ` +
      "sync with your partner - so they could read it - and which Alcove also " +
      `writes exchange files into. ${remediation}`
    );
  return (
    `The ${fieldLabel} credential file is inside ${exclusion.label}, the folder ` +
    "Alcove writes the exchange's working files and results into. A credential " +
    "kept there can be overwritten or shared out with the results, and if you " +
    `sync that folder with your partner they could read it. ${remediation}`
  );
}

/**
 * Run the entry through the connection schema as `{channel: "sftp", server}`
 * so its cross-field refines (one primary auth method, passphrase requires a
 * key, keyboard-interactive requires a password, fingerprint canonical form, and
 * the directory-mode rules) hold when the connection is authored, not first at
 * exchange time inside the CLI child.
 *
 * A split entry is composed WITH the retain-mode options block: its directory
 * refine requires `retain_files` for a split, which an authored connection does
 * not hold and this endpoint cannot know (the operator sets retain mode on the
 * exchange, not the connection). The precondition is enforced where the two are
 * known together instead: the console's authoring form states it,
 * `composeSftpConfigDocument` parses the whole spec at the mint, and a
 * zero-setup run meets the CLI's own `--outbound-path` guard.
 */
function assertComposesThroughLibrarySchema(entry: JobSftpServerEntry): void {
  const split =
    entry.inboundPath !== undefined || entry.outboundPath !== undefined;
  const composed = ConnectionConfigSchema.safeParse({
    channel: "sftp",
    server: entry,
    ...(split
      ? { options: withRetainModeImplications({ retainFiles: true }) }
      : {}),
  });
  if (!composed.success)
    throw new JobApiConfigError(formatIssues(composed.error.issues, "server"));
}
