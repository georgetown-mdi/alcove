import { pathAsShellWord } from "./platformPaths";

/**
 * What `alcove check`, run with `--config-file`, prints for a configuration
 * that does not sign where what is at the signing key's path cannot be used:
 * the line ends after the command.
 *
 * @internal test-only helper
 */
export function signedReceiptsOffCommandLine(configFile: string): string {
  return (
    "Signed receipts are off. They are optional, but a partner who signs " +
    "refuses a run that does not. To turn them on, run alcove config set " +
    `--config-file=${pathAsShellWord(configFile)} signing.mode=certificate.`
  );
}

/**
 * {@link signedReceiptsOffCommandLine} where no file is at the signing key's
 * path, or, with `keyShown`, where the key file there is named.
 *
 * @internal test-only helper
 */
export function signedReceiptsOffLine(
  configFile: string,
  keyShown?: string,
): string {
  return (
    `${signedReceiptsOffCommandLine(configFile)} ` +
    (keyShown === undefined
      ? "It makes your signing key, a private key that signs a receipt of " +
        "each exchange."
      : `You already have a signing key file at ${keyShown}.`)
  );
}
