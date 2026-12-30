/**
 * The file-step assurance line on the hosted build. It shows before a channel
 * is chosen, and a save-file flow leaves the encrypting to the command-line
 * tool on the operator's machine, so it names no place the encrypting happens.
 */
export const HOSTED_FILE_ASSURANCE =
  "Your file is never uploaded to our servers. What is sent to your partner " +
  "is encrypted first.";

/**
 * The file-assurance line for a console surface that reads input from a mounted
 * folder. It names no folder, since the picker beside it does, and an input
 * folder can be mounted apart from the working folder. The lobby and the
 * receipt verifier never read input there, so neither shows it.
 */
export const APPLIANCE_FILE_ASSURANCE =
  "The console reads your file itself; your browser does not upload it.";
