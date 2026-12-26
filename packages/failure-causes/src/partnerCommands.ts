// The commands this party is told its partner runs. A partner may still run an
// earlier release, which named some commands differently, so each is given in
// this version's words and in each such release's.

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
  /** This version's command first, then each earlier release's, newest first. */
  commands: readonly PartnerCommand[];
  /** The step after the partner's, as a clause: "run this check again." */
  then: string;
}

/**
 * The words after `alcove` that ran a command in each earlier release a partner
 * may still run. A release whose words are this version's is left out.
 */
export interface EarlierCommandWords {
  "0.9.0-beta.2"?: string;
  "0.9.0-beta.1"?: string;
}

/**
 * A command a partner runs, as `words` after `alcove` in this version and as
 * `earlier` states for each release that named it otherwise, each followed by
 * `rest`.
 */
export function partnerCommands(
  words: string,
  earlier: EarlierCommandWords,
  rest = "",
): readonly PartnerCommand[] {
  const tail = rest === "" ? "" : ` ${rest}`;
  const releases = ["0.9.0-beta.2", "0.9.0-beta.1"] as const;
  return [
    { command: `alcove ${words}${tail}` },
    ...releases.flatMap((release) => {
      const earlierWords = earlier[release];
      return earlierWords === undefined
        ? []
        : [
            {
              command: `alcove ${earlierWords}${tail}`,
              release: `Alcove ${release}`,
            },
          ];
    }),
  ];
}

/** The commands a partner makes a terms update with. */
export function partnerTermsUpdateCommands(): readonly PartnerCommand[] {
  return partnerCommands("terms update", { "0.9.0-beta.1": "update" });
}

/**
 * The commands a partner applies the terms update at `update`, an `@` path,
 * with. It is double-quoted because PowerShell parses a bare `@name` as
 * splatting, and the partner's shell is not known here.
 */
export function partnerTermsApplyCommands(
  update: string,
): readonly PartnerCommand[] {
  return partnerCommands(
    "terms apply",
    { "0.9.0-beta.1": "apply" },
    `"${update}"`,
  );
}

/**
 * The commands a partner prints its signing fingerprint with, each followed by
 * `rest`.
 */
export function partnerFingerprintCommands(
  rest = "",
): readonly PartnerCommand[] {
  return partnerCommands(
    "signing fingerprint",
    {
      "0.9.0-beta.2": "identity fingerprint",
      "0.9.0-beta.1": "fingerprint",
    },
    rest,
  );
}

/**
 * `commands` in a sentence, each in single quotes: "'alcove terms update', or
 * 'alcove update' on Alcove 0.9.0-beta.1".
 */
export function partnerCommandsInline(
  commands: readonly PartnerCommand[],
): string {
  const quoted = commands.map(({ command, release }) =>
    release === undefined ? `'${command}'` : `'${command}' on ${release}`,
  );
  return quoted.length === 1
    ? quoted[0]
    : `${quoted.slice(0, -1).join(", ")}, or ${quoted[quoted.length - 1]}`;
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
