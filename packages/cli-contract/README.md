# @alcove/cli-contract

The `alcove` CLI's machine interface, declared once for the CLI that emits it and the processes that read it:
the fd-3 event schema, the warning sources, the CLI's named exit codes, and the `cause` field of the `error` event.
[docs/spec/CLI_EVENTS.md](../../docs/spec/CLI_EVENTS.md) specifies the stream; [docs/CLI.md](../../docs/CLI.md#exit-codes) lists every exit code.

The exit codes are declared once, as named constants and as `EXIT_CODE_TABLE`, every code with its name in the order [docs/CLI.md](../../docs/CLI.md#exit-codes) lists them.
That table is the exit-code reference: it states what each code means and what a supervisor does with it, and a test holds it to `EXIT_CODE_TABLE` row for row.

The `cause` field is built from one row per kind of core's failure-cause catalog (`FAILURE_CAUSE_STREAM_FIELDS`).
The kinds the stream states are that record's keys, and a cause whose kind has no row is dropped rather than built.

The `@alcove/cli-contract/config-paths` subpath is the rule for a local path written in an exchange configuration file, which the CLI applies when it reads the file and the console when it checks the same paths: a relative path is joined to the folder holding the file as text, and each `..` is left for the system to resolve.
Whether a path a command saves into the file lies inside that folder is decided by where the system finds the file, links followed, not by the text.
Inside, the path is saved relative to the folder: as typed where the command runs in that folder, otherwise the operator's text below the folder, any `..` kept.
A saved path inside that goes above the folder and back in, such as `../cfg/id.json` for a folder `cfg`, is flagged from its text alone, so the command can warn that it is not found once the folder is renamed or mounted under another name.
Outside, a relative path is saved as the working directory and the path joined as text, and an absolute or `~/` path as typed; nothing is collapsed.
To keep a saved path relative, keep its file inside the configuration's folder or write the path in the file.
It uses Node's `path` and `fs`, so it is kept out of the main entry, which a browser bundle imports.

The `@alcove/cli-contract/signing-identity-location` subpath is the rule for where this party's signing identity is: `--identity-file`, then `signing.identity_file`, then the default folder, then a file beside the configuration.
The default folder is `ALCOVE_SIGNING_DIR` where the image sets it, counted only where that folder exists; otherwise `$XDG_CONFIG_HOME/alcove` or `~/.config/alcove`, and `%LOCALAPPDATA%\alcove` on Windows.
A named path is returned whether or not a file is there, so it is never replaced by a default one.
It is Node-only for the same reason.

This is a workspace-internal package.
It imports `@alcove/core` and nothing from an application.

## Building

The package compiles to `dist/` with `tsc`, which reads core's types, so build core first.
The CLI reads the package from `dist/`, so build it before the CLI:

```sh
npm run build -w packages/core
npm run build -w packages/cli-contract
```

## Running tests

```sh
npm test -w packages/cli-contract
```

The suite imports `src/`, so it needs no build of this package.
