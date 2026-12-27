import fs from "node:fs";
import { win32 } from "node:path";

/** Where each program of Windows' own is, below {@link windowsFolder}. */
const WINDOWS_PROGRAM_PATHS = {
  icacls: ["System32", "icacls.exe"],
  powershell: ["System32", "WindowsPowerShell", "v1.0", "powershell.exe"],
  rundll32: ["System32", "rundll32.exe"],
  whoami: ["System32", "whoami.exe"],
} as const;

/**
 * Whether `folder` starts with a drive's root (`C:\`, `\\?\C:\`) or a network
 * share (`\\server\share\`). `win32.isAbsolute` alone also accepts a path
 * whose root is one separator, which is on whatever drive is current.
 */
function namesDriveOrShare(folder: string): boolean {
  return win32.isAbsolute(folder) && win32.parse(folder).root.length > 1;
}

/**
 * Windows' own folder: `%SystemRoot%`, or `C:\Windows` where the variable is
 * unset or not a full path with its drive or network share.
 */
export function windowsFolder(): string {
  const named = process.env["SystemRoot"];
  return named !== undefined && namesDriveOrShare(named)
    ? named
    : "C:\\Windows";
}

/**
 * The full path to start `program`, one of Windows' own, by. A bare name is
 * looked for in the working folder first.
 */
export function windowsProgramPath(
  program: keyof typeof WINDOWS_PROGRAM_PATHS,
): string {
  return win32.join(windowsFolder(), ...WINDOWS_PROGRAM_PATHS[program]);
}

/**
 * The full path of `<name>.exe` in the first folder on PATH that has it, for a
 * program that is not Windows' own and so has no fixed place. A PATH entry that
 * is not a full path with its drive or network share is skipped, since the
 * folder it names depends on the working one. Undefined where no folder has it.
 */
export function windowsProgramOnPath(name: string): string | undefined {
  return (process.env["PATH"] ?? "")
    .split(win32.delimiter)
    .map((entry) => entry.replace(/^"(.*)"$/, "$1"))
    .filter(namesDriveOrShare)
    .map((folder) => win32.join(folder, `${name}.exe`))
    .find((program) => fs.existsSync(program));
}
