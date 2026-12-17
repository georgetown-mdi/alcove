import {
  operatorSuppliedText,
  redactAndRenderOperatorSuppliedText,
} from "@alcove/core";

import { DEFAULT_CONFIG_PATH } from "../config";

/** An operator's own path, as a log or consent-surface line shows it. */
export function shownPath(filePath: string): string {
  return redactAndRenderOperatorSuppliedText(operatorSuppliedText(filePath));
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
 * ` --config-file PATH` for a command line a message prints, where
 * `configPath` is not the default; empty where it is.
 */
export function configFileArgument(configPath: string): string {
  return configPath === DEFAULT_CONFIG_PATH
    ? ""
    : ` --config-file ${shownCommandArgument(configPath)}`;
}
