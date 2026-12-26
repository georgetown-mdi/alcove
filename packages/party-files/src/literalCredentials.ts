import type { HttpAuth } from "@alcove/connection-settings/connection";

/**
 * The credential fields a connection's `server` block and the matching
 * command-line flags share. Any one may hold an `@path` reference instead of
 * the secret itself.
 */
export interface CredentialFields {
  password?: string;
  privateKey?: string;
  privateKeyPassphrase?: string;
  provision?: { auth?: HttpAuth };
}

/** One credential field holding a secret as typed rather than an `@path`. */
export interface LiteralCredential {
  /** The field's path in the configuration file, snake_case. */
  configField: string;
  /** The `@path` form of the field, as a configuration line. */
  configExample: string;
  /** The flag that sets the same field from the command line. */
  flag: string;
  /** The `@path` form of the flag. */
  flagExample: string;
}

/** Each credential field, and how a connection block holds it. */
export const CREDENTIAL_FIELDS: ReadonlyArray<
  LiteralCredential & { read: (fields: CredentialFields) => unknown }
> = [
  {
    read: (fields) => fields.password,
    configField: "connection.server.password",
    configExample: 'password: "@./sftp-password.txt"',
    flag: "--server-password",
    flagExample: "--server-password @./sftp-password.txt",
  },
  {
    read: (fields) => fields.privateKey,
    configField: "connection.server.private_key",
    configExample: 'private_key: "@~/.ssh/id_alcove"',
    flag: "--server-private-key",
    flagExample: "--server-private-key @~/.ssh/id_alcove",
  },
  {
    read: (fields) => fields.privateKeyPassphrase,
    configField: "connection.server.private_key_passphrase",
    configExample: 'private_key_passphrase: "@./sftp-key-passphrase.txt"',
    flag: "--server-private-key-passphrase",
    flagExample: "--server-private-key-passphrase @./sftp-key-passphrase.txt",
  },
  {
    read: (fields) => fields.provision?.auth?.bearer,
    configField: "connection.server.provision.auth.bearer",
    configExample: 'bearer: "@./provision-token.txt"',
    flag: "--server-provision-bearer",
    flagExample: "--server-provision-bearer @./provision-token.txt",
  },
  {
    read: (fields) => fields.provision?.auth?.password,
    configField: "connection.server.provision.auth.password",
    configExample: 'password: "@./provision-password.txt"',
    flag: "--server-provision-password",
    flagExample: "--server-provision-password @./provision-password.txt",
  },
];

/**
 * The credential fields of `fields` that hold a secret as typed: a string
 * value not beginning with `@`, the prefix that makes a value a reference to
 * the file holding it.
 */
export function literalCredentials(
  fields: CredentialFields | undefined,
): LiteralCredential[] {
  if (fields === undefined) return [];
  return CREDENTIAL_FIELDS.filter((field) => {
    const value = field.read(fields);
    return typeof value === "string" && !value.startsWith("@");
  }).map(({ configField, configExample, flag, flagExample }) => ({
    configField,
    configExample,
    flag,
    flagExample,
  }));
}
