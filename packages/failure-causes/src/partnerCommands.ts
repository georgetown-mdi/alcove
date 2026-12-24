// The commands this party is told its partner runs. A partner may still run
// 0.9.0-beta.1, which named some commands differently, so each is given in
// this version's words and in that release's.

/** One command a partner runs, and the release that uses it when not this one. */
export interface PartnerCommand {
  command: string;
  release?: string;
}

/**
 * A step that asks the partner to run a command, in the parts a rendering that
 * lists the commands on lines of their own needs: the ask, the commands, and
 * what to do after.
 */
export interface PartnerCommandStep {
  /** The ask, without its closing punctuation. */
  ask: string;
  /** This version's command first, then each earlier release's. */
  commands: readonly PartnerCommand[];
  /** The step after the partner's, as a clause: "run this check again." */
  then: string;
}

/** The earlier release whose command names a partner may still run. */
export const EARLIER_COMMAND_RELEASE = "Alcove 0.9.0-beta.1";

/**
 * A command a partner runs, as `words` after `alcove` in this version and
 * `earlierWords` in {@link EARLIER_COMMAND_RELEASE}, each followed by `rest`.
 */
export function partnerCommands(
  words: string,
  earlierWords: string,
  rest = "",
): readonly PartnerCommand[] {
  const tail = rest === "" ? "" : ` ${rest}`;
  return [
    { command: `alcove ${words}${tail}` },
    {
      command: `alcove ${earlierWords}${tail}`,
      release: EARLIER_COMMAND_RELEASE,
    },
  ];
}

/** The commands a partner makes a terms update with. */
export function partnerTermsUpdateCommands(): readonly PartnerCommand[] {
  return partnerCommands("terms update", "update");
}

/**
 * The commands a partner applies the terms update at `update`, an `@` path,
 * with. It is double-quoted because PowerShell parses a bare `@name` as
 * splatting, and the partner's shell is not known here.
 */
export function partnerTermsApplyCommands(
  update: string,
): readonly PartnerCommand[] {
  return partnerCommands("terms apply", "apply", `"${update}"`);
}

/**
 * The commands a partner prints its signing fingerprint with, each followed by
 * `rest`.
 */
export function partnerFingerprintCommands(
  rest = "",
): readonly PartnerCommand[] {
  return partnerCommands("identity fingerprint", "fingerprint", rest);
}

/**
 * `commands` in a sentence, each in single quotes: "'alcove terms update', or
 * 'alcove update' on Alcove 0.9.0-beta.1".
 */
export function partnerCommandsInline(
  commands: readonly PartnerCommand[],
): string {
  return commands
    .map(({ command, release }) =>
      release === undefined ? `'${command}'` : `'${command}' on ${release}`,
    )
    .join(", or ");
}

/** The sentence that introduces the commands a partner runs. */
export function partnerCommandLead(
  commands: readonly PartnerCommand[],
): string {
  return commands.length === 1
    ? "They run this command:"
    : "They run the command for their version of Alcove:";
}

/**
 * {@link partnerCommandLead} and `commands` as one sentence, for copy that
 * cannot give each command a line of its own.
 */
export function partnerCommandsSentence(
  commands: readonly PartnerCommand[],
): string {
  return `${partnerCommandLead(commands)} ${partnerCommandsInline(commands)}.`;
}
