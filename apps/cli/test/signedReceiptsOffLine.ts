import { pathAsShellWord } from "./platformPaths";

/**
 * What `alcove check`, run with `--config-file`, prints for a configuration
 * that does not sign.
 *
 * @internal test-only helper
 */
export function signedReceiptsOffLine(configFile: string): string {
  return (
    "Signed receipts are off, and a partner who signs refuses a run that " +
    "does not. To turn them on, run alcove config set " +
    `--config-file=${pathAsShellWord(configFile)} signing.mode=certificate`
  );
}
