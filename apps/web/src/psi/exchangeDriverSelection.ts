import type { DeploymentProfile } from "@utils/clientConfig";
import type { Transport } from "./transportChooser";

/**
 * How a chosen channel runs in a given build. `browser` runs the live
 * exchange in this tab, over WebRTC or, on a hosted build, over SFTP through
 * an SFTP relay (this browser's own, the invitation's, or the saved
 * exchange's); `server-job` runs a filedrop, sftp or webrtc exchange
 * through the console's job API; `save-file` mints an exchange file the
 * operator runs with the command-line tool. Two call sites read it: the
 * transport chooser, whose Create branch routes `save-file` to the save surface
 * and both live kinds to the run, and the accept run hook, which builds the
 * matching {@link ExchangeDriver}.
 */
export type ExchangeDriverSelection =
  { kind: "browser" } | { kind: "server-job" } | { kind: "save-file" };

/**
 * How the SFTP transport stands on a given build, distinct from the binary
 * "configured or not":
 * - `runHere`: an authored-and-complete connection exists, so the exchange runs
 *   here as a server job.
 * - `authoringRequired`: a console build offers to run SFTP here but no connection
 *   is authored yet -- the card reveals the authoring form rather than silently
 *   degrading to save-a-file.
 * - `inBrowser`: a hosted build runs SFTP in this tab, with the connection
 *   entered on the card.
 */
type SftpConnectionAvailability = "runHere" | "authoringRequired" | "inBrowser";

/** The SFTP availability for a build: hosted runs it in this tab; a console runs
 * it here when a connection is configured, else it needs one authored first. */
export function sftpConnectionAvailability(
  profile: DeploymentProfile,
  sftpConfigured: boolean,
): SftpConnectionAvailability {
  if (profile !== "console") return "inBrowser";
  return sftpConfigured ? "runHere" : "authoringRequired";
}

/**
 * Map a chosen `channel`, the build's `profile`, and the operator's explicit
 * save-a-file choice to how the exchange runs. A filedrop channel runs
 * server-side on the console. An sftp channel on a console runs server-side
 * whether or not a connection is configured: it runs here once the operator
 * authors one. A hosted build runs sftp in this tab unless the operator chose to save a
 * file for their own command-line tool (`sftpSaveFilePreferred`). Browser
 * always runs live.
 *
 * The `channel` switch is exhaustive over {@link Transport} with no default: a
 * new channel makes this fail to compile rather than silently falling through
 * to a branch it was never vetted for -- the allowlist discipline
 * CONTRIBUTING.md requires for transport branching.
 */
export function selectExchangeDriver(
  channel: Transport,
  profile: DeploymentProfile,
  sftpSaveFilePreferred = false,
): ExchangeDriverSelection {
  switch (channel) {
    case "browser":
      return { kind: "browser" };
    case "filedrop":
      return profile === "console"
        ? { kind: "server-job" }
        : { kind: "save-file" };
    case "sftp":
      if (profile === "console") return { kind: "server-job" };
      return sftpSaveFilePreferred
        ? { kind: "save-file" }
        : { kind: "browser" };
    // Offered on the console alone; a hosted build's WebRTC exchange is the
    // `browser` transport.
    case "webrtc":
      return profile === "console"
        ? { kind: "server-job" }
        : { kind: "browser" };
  }
}
