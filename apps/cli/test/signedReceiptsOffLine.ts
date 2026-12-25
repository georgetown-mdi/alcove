import { pathAsShellWord } from "./platformPaths";

/**
 * What `alcove check`, run with `--config-file`, prints for a configuration
 * that does not sign. `keyShown` is the key file already where a signing run
 * would look, as the line shows it.
 *
 * @internal test-only helper
 */
export function signedReceiptsOffLine(
  configFile: string,
  keyShown?: string,
): string {
  return (
    "Signed receipts are off. With them on, your signing key, a private key, " +
    "signs a receipt of each exchange. They are optional, but a partner who " +
    "signs refuses a run that does not." +
    (keyShown === undefined
      ? " To turn them on, and make your signing key if you have none, "
      : ` You already have a signing key file at ${keyShown}. To turn them on, `) +
    "run alcove config set " +
    `--config-file=${pathAsShellWord(configFile)} signing.mode=certificate`
  );
}
