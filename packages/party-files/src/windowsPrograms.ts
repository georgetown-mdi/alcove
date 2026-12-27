import fs from "node:fs";
import path from "node:path";

/** Where each program of Windows' own is, below {@link windowsFolder}. */
const WINDOWS_PROGRAM_PATHS = {
  icacls: ["System32", "icacls.exe"],
  powershell: ["System32", "WindowsPowerShell", "v1.0", "powershell.exe"],
  rundll32: ["System32", "rundll32.exe"],
  whoami: ["System32", "whoami.exe"],
} as const;

/**
 * Windows' own folder: `%SystemRoot%`, or `C:\Windows` where the variable is
 * unset or not absolute.
 */
export function windowsFolder(): string {
  const named = process.env["SystemRoot"];
  return named !== undefined && path.isAbsolute(named) ? named : "C:\\Windows";
}

/**
 * The full path to start `program`, one of Windows' own, by. A bare name is
 * looked for in the working folder first.
 */
export function windowsProgramPath(
  program: keyof typeof WINDOWS_PROGRAM_PATHS,
): string {
  return path.join(windowsFolder(), ...WINDOWS_PROGRAM_PATHS[program]);
}

/**
 * The full path of `<name>.exe` in the first folder on PATH that has it, for a
 * program that is not Windows' own and so has no fixed place. A PATH entry that
 * is not absolute, which names a folder below the working one, is skipped.
 * Undefined where no folder has it.
 */
export function windowsProgramOnPath(name: string): string | undefined {
  return (process.env["PATH"] ?? "")
    .split(path.delimiter)
    .map((entry) => entry.replace(/^"(.*)"$/, "$1"))
    .filter((folder) => path.isAbsolute(folder))
    .map((folder) => path.join(folder, `${name}.exe`))
    .find((program) => fs.existsSync(program));
}
