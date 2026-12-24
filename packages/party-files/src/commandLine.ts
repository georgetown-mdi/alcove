import { operatorSuppliedText } from "@alcove/untrusted-text/operatorSuppliedText";
import { redactAndRenderOperatorSuppliedText } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

/**
 * Default path for the exchange config file written by the provisioning
 * commands (`invite`, `accept`, and a zero-setup run with `--save`). Matches
 * the default the `exchange` command reads from, so a config written here is
 * found without an explicit `--config-file`.
 */
export const DEFAULT_CONFIG_PATH = "./alcove.yaml";

/** An operator's own path, as a log or consent-surface line shows it. */
export function shownPath(filePath: string): string {
  return redactAndRenderOperatorSuppliedText(operatorSuppliedText(filePath));
}

/**
 * {@link shownPath} with no length cut, for a line that shows the path outside
 * any message budget. Pass a path the operator's own command line or
 * configuration names, never text a partner chose.
 */
export function shownWholePath(filePath: string): string {
  return redactAndRenderOperatorSuppliedText(operatorSuppliedText(filePath), {
    maxLength: Number.POSITIVE_INFINITY,
  });
}

/**
 * One argument of a command line printed for copying, as a POSIX shell reads
 * it back to `shown`: bare where every character is one a shell leaves alone,
 * and single-quoted otherwise, a `'` written as `'\''`.
 */
export function posixShellWord(shown: string): string {
  return /^[\w@+:,./-]+$/.test(shown)
    ? shown
    : `'${shown.replace(/'/g, "'\\''")}'`;
}

/**
 * An operator's own argument -- a path or an identity name -- in a command line
 * printed for copying: rendered as any operator text is (markers, redaction,
 * the length cap), then quoted ({@link posixShellWord}), so a cut or marked
 * argument pastes back whole as the text shown. Every such command stands on
 * a line of its own that nothing renders or cuts again.
 */
export function shownCommandArgument(raw: string): string {
  return posixShellWord(shownPath(raw));
}

/**
 * {@link shownCommandArgument} of one word of a command, where the value of a
 * `--flag=value` word is rendered on its own, so only the value is quoted.
 */
export function shownCommandWord(raw: string): string {
  const [, flag = "", value = raw] = /^(--[a-z-]+=)(.*)$/s.exec(raw) ?? [];
  return `${flag}${shownCommandArgument(value)}`;
}

/**
 * {@link shownCommandArgument} with no length cut, so a long path pastes back
 * whole. On Windows it is not quoted: neither cmd.exe nor a drive path's
 * backslashes take POSIX quoting.
 */
export function wholeCommandArgument(raw: string): string {
  const shown = shownWholePath(raw);
  return process.platform === "win32" ? shown : posixShellWord(shown);
}

/**
 * ` --config-file=PATH` for a command line a message prints, where
 * `configPath` is not the default; empty where it is.
 */
export function configFileArgument(configPath: string): string {
  return configPath === DEFAULT_CONFIG_PATH
    ? ""
    : ` --config-file=${shownCommandArgument(configPath)}`;
}
