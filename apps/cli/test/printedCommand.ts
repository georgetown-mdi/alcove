import { execFileSync } from "node:child_process";

/**
 * The words after `alcove` of the one command `output` prints, as `sh` splits
 * them when the line is pasted.
 *
 * @internal test-only helper
 */
export function printedCommandWords(output: string): string[] {
  const commands = output.match(/(?<=^ {2}|To fix, run )alcove .*$/gm) ?? [];
  if (commands.length !== 1)
    throw new Error(`expected one printed command, found ${commands.length}`);
  return execFileSync("sh", ["-c", `printf '%s\\0' ${commands[0]}`], {
    encoding: "utf8",
  })
    .split("\0")
    .slice(1, -1);
}
