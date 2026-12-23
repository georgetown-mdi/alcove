/**
 * A command's argv written as one line for the shell the operator pastes it
 * into: a POSIX shell, cmd.exe, or PowerShell.
 */

/**
 * Join a command's argv tokens into one copy-pasteable line, single-quoting any
 * token with a space or a shell metacharacter so a value like a
 * multi-word `--identity=` label survives the copy intact. A token with no such
 * character is emitted bare. The tokens are server-composed and secret-free (the
 * connection URL, portable flags, and placeholders), so this is display shaping,
 * not a security boundary. A token `verbatim` accepts is emitted as it stands,
 * for a value the shell is meant to expand. A token `alwaysQuote` accepts is
 * double-quoted whatever it holds: a token holding a placeholder the operator
 * replaces with a path, which stays one argument with a space or a single
 * quote in it.
 */
export function shellJoinCommand(
  argv: ReadonlyArray<string>,
  verbatim: (token: string) => boolean = () => false,
  alwaysQuote: (token: string) => boolean = () => false,
): string {
  return argv
    .map((token) => {
      if (verbatim(token)) return token;
      if (alwaysQuote(token)) return shellDoubleQuoteToken(token);
      return shellQuoteToken(token);
    })
    .join(" ");
}

const SHELL_SAFE_TOKEN = /^[A-Za-z0-9_@%+=:,./-]+$/;

function shellQuoteToken(token: string): string {
  if (token.length > 0 && SHELL_SAFE_TOKEN.test(token)) return token;
  return `'${token.replace(/'/g, "'\\''")}'`;
}

/** The characters a POSIX shell still reads inside double quotes. */
const SHELL_DOUBLE_QUOTE_SPECIAL = /["$`\\]/g;

function shellDoubleQuoteToken(token: string): string {
  return `"${token.replace(SHELL_DOUBLE_QUOTE_SPECIAL, "\\$&")}"`;
}

/**
 * Join a command's argv tokens into one line quoted for cmd.exe, for the
 * Windows Task Scheduler action, which runs under `cmd /c`. cmd.exe does not
 * honor the POSIX single quotes {@link shellJoinCommand} emits, so a token with
 * a space or a cmd metacharacter is wrapped in double quotes (any internal `"`
 * doubled, and the backslashes before a quote doubled, so the program reading
 * the line under the Microsoft argument rules keeps each backslash) and a
 * token with none is emitted bare, unless `alwaysQuote` holds for it: a token
 * holding a placeholder the operator replaces with a path that may contain a
 * space. Display shaping for the same server-composed, secret-free tokens, not
 * a security boundary.
 */
export function windowsJoinCommand(
  argv: ReadonlyArray<string>,
  alwaysQuote: (token: string) => boolean = () => false,
): string {
  return argv
    .map((token) => windowsQuoteToken(token, alwaysQuote(token)))
    .join(" ");
}

const CMD_NEEDS_QUOTING = /[\s"&|<>^()%!]/;

function windowsQuoteToken(token: string, alwaysQuote: boolean): string {
  if (!alwaysQuote && token.length > 0 && !CMD_NEEDS_QUOTING.test(token))
    return token;
  const escaped = token.replace(/(\\*)"/g, '$1$1""').replace(/(\\+)$/, "$1$1");
  return `"${escaped}"`;
}

/** `text` as a PowerShell double-quoted string: each double quote doubled,
 * and a backtick before each character that would end or expand it, the
 * typographic double quotes PowerShell also reads as quotes included. */
export function powerShellString(text: string): string {
  const escaped = text.replace(/["\u201C\u201D\u201E`$]/g, (character) =>
    character === '"' ? '""' : `\`${character}`,
  );
  return `"${escaped}"`;
}

/** A word left bare in a PowerShell line: it starts with a letter, `_`, `/`
 * or a `.` followed by one of those, so it cannot start a number, an operator, a splat or a comment, and
 * holds none of the characters PowerShell expands or ends a word at. */
const POWERSHELL_BARE_WORD = /^(?:[A-Za-z_/]|\.[A-Za-z_/])[\w./:=@-]*$/;

/** An option left bare in a PowerShell line: only letters, digits and hyphens
 * after its dashes, since PowerShell parses a dash-led word as a parameter. */
const POWERSHELL_BARE_OPTION = /^--?[A-Za-z][A-Za-z0-9-]*$/;

/**
 * Join a command's argv tokens into one line for PowerShell, for the one-off
 * Windows command. A token that is not a bare word or option is a PowerShell
 * double-quoted string ({@link powerShellString}),
 * so a `;`, `$`, `$(...)` or backtick in it reaches the program as text, and so
 * is a token `alwaysQuote` accepts: one holding a placeholder the operator
 * replaces with a path that may contain a space. Windows PowerShell 5.1 does
 * not pass a `"` inside an argument to a program intact.
 */
export function powerShellJoinCommand(
  argv: ReadonlyArray<string>,
  alwaysQuote: (token: string) => boolean = () => false,
): string {
  return argv
    .map((token) =>
      !alwaysQuote(token) &&
      (POWERSHELL_BARE_WORD.test(token) || POWERSHELL_BARE_OPTION.test(token))
        ? token
        : powerShellString(powerShellNativeArgument(token)),
    )
    .join(" ");
}

/** `token` with the backslashes ending it doubled where it holds whitespace:
 * Windows PowerShell 5.1 passes such an argument to a program inside double
 * quotes without escaping them, and a backslash before the closing quote
 * would escape it. */
function powerShellNativeArgument(token: string): string {
  return /\s/.test(token) ? token.replace(/(\\+)$/, "$1$1") : token;
}
