import { expect } from "vitest";

/**
 * `config`, the text of a configuration, with each part of `proposal`, the
 * lines a step has the operator add, pasted where the comment above it says.
 */
export function withProposalPasted(config: string, proposal: string): string {
  const parts = proposal.trimEnd().split(/^(# Add this .*)\n/m);
  expect(parts.shift()).toBe("");
  let text = config.trimEnd();
  for (let i = 0; i < parts.length; i += 2) {
    const entries = parts[i + 1].trimEnd();
    if (
      /^# Add this at the end of [^ ]+, as its metadata block:$/.test(parts[i])
    )
      text += `\n${entries}`;
    else {
      const block = /^# Add this at the end of the (\w+) block of /.exec(
        parts[i],
      )![1];
      const end = new RegExp(`^${block}:\n(?:[ ].*(?:\n|$))*`, "m");
      expect(text).toMatch(end);
      text = text.replace(end, (whole) => `${whole.trimEnd()}\n${entries}\n`);
    }
  }
  return `${text.trimEnd()}\n`;
}
