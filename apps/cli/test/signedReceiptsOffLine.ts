import { pathAsShellWord } from "./platformPaths";

/**
 * What `alcove check` prints for a configuration that does not sign, checked
 * with `--config-file`. `keyShown` is the key file already where a signing run
 * would look, as the line shows it.
 *
 * @internal test-only helper
 */
export function signedReceiptsOffLine(
  configFile: string,
  keyShown?: string,
): string {
  return (
    "Signed receipts are off. They are optional, but a partner who signs " +
    "refuses a run that does not. To turn them on, run alcove config set " +
    `--config-file=${pathAsShellWord(configFile)} signing.mode=certificate. ` +
    (keyShown === undefined
      ? "It makes your signing key, a private key that signs a receipt of " +
        "each exchange."
      : `You already have a signing key file at ${keyShown}.`)
  );
}
