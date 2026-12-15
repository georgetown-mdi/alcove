# @alcove/cli-contract

The `alcove` CLI's machine interface, declared once for the CLI that emits it and the processes that read it:
the fd-3 event schema, the warning sources, the CLI's named exit codes, and the `cause` field of the `error` event.
[docs/spec/CLI_EVENTS.md](../../docs/spec/CLI_EVENTS.md) specifies the stream; [docs/CLI.md](../../docs/CLI.md#exit-codes) lists every exit code.

The exit codes are declared once, as named constants and as `EXIT_CODE_TABLE`, every code with its name in the order [docs/CLI.md](../../docs/CLI.md#exit-codes) lists them.
That table is the exit-code reference: it states what each code means and what a supervisor does with it, and a test holds it to `EXIT_CODE_TABLE` row for row.

The `cause` field is built from one row per kind of core's failure-cause catalog (`FAILURE_CAUSE_STREAM_FIELDS`).
The kinds the stream states are that record's keys, and a cause whose kind has no row is dropped rather than built.

The `@alcove/cli-contract/config-paths` subpath is the rule for a local path written in an exchange configuration file, which the CLI applies when it reads the file and the console when it checks the same paths: a relative path is joined to the folder holding the file as text, and each `..` is left for the system to resolve.
A path a command saves into the file is kept as typed where the command runs in that folder, and otherwise saved relative to the folder where it lies inside it with no `..`, else as the working directory and the path joined as text; nothing is resolved.
To keep a saved path relative, run the command from the configuration's folder or write the path in the file.
It uses Node's `path` and `fs`, so it is kept out of the main entry, which a browser bundle imports.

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
