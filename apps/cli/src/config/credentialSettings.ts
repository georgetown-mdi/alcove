/** The last key of a connection setting that holds a credential. */
const CREDENTIAL_KEYS = new Set([
  "password",
  "private_key",
  "private_key_passphrase",
  "credential",
  "bearer",
  "api_token",
]);

/**
 * Whether the setting at `keyPath`, as the configuration file spells it, is a
 * credential of the connection: a server password, private key or its
 * passphrase, a coordination server key, the `server.provision` sign-in, a
 * TURN credential, or a TURN provider's API token. `alcove config set` refuses
 * to write one, and `alcove config show` shows only whether it is present.
 */
export function isCredentialSetting(keyPath: readonly string[]): boolean {
  if (keyPath[0] !== "connection") return false;
  const joined = keyPath.join(".");
  return (
    CREDENTIAL_KEYS.has(keyPath[keyPath.length - 1]) ||
    joined === "connection.server.key" ||
    joined.startsWith("connection.server.provision.auth")
  );
}
