import { partnerCommandLead } from "@alcove/failure-causes/partnerCommands";
import type { PartnerCommand } from "@alcove/failure-causes/partnerCommands";

/**
 * Each of `commands` on a line of its own after `indent`, this version's
 * first and each earlier release's marked with the release that uses it, so
 * each can be copied whole.
 */
export function partnerCommandRows(
  commands: readonly PartnerCommand[],
  indent: string,
): string[] {
  const width = Math.max(...commands.map(({ command }) => command.length));
  return commands.map(({ command, release }) =>
    release === undefined
      ? `${indent}${command}`
      : `${indent}${command.padEnd(width)}   (${release})`,
  );
}

/** The sentence that introduces `commands`, then each on a line of its own. */
export function partnerCommandBlock(
  commands: readonly PartnerCommand[],
  indent = "  ",
): string {
  return [
    partnerCommandLead(commands),
    ...partnerCommandRows(commands, indent),
  ].join("\n");
}
