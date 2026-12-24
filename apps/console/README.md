# alcove-console

The console's server: a local, single-owner graphical interface for the Alcove command line, serving one person on their own machine.
It serves the console's page and its job API, and does its work by running `alcove` as a child process in the folder it is given, except that it edits settings in `alcove.yaml` itself, through `@alcove/party-files`.
What it is for and how to run it: [docs/CONSOLE.md](../../docs/CONSOLE.md).
Its HTTP contract: [docs/spec/SERVER_JOB_API.md](../../docs/spec/SERVER_JOB_API.md), [docs/spec/SERVER_JOB_HANDOFF.md](../../docs/spec/SERVER_JOB_HANDOFF.md), [docs/spec/SERVER_JOB_CONNECTIONS.md](../../docs/spec/SERVER_JOB_CONNECTIONS.md), and [docs/spec/SERVER_JOB_CONFIGURATION.md](../../docs/spec/SERVER_JOB_CONFIGURATION.md).

## Source layout

| Path | Alias | What it holds |
| --- | --- | --- |
| `src/server/` | | The Node server: its start and shutdown, the job API's routes, and the page's files |
| `src/jobs/` | `@jobs` | What the routes call: the runs, the CLI children they start, and the working folder |
| `test/` | | The suites ([docs/TESTING.md](../../docs/TESTING.md#the-console-servers-tests)) |

The page's source is in [`apps/web`](../web/README.md), under `src/console/` and the screens it shares with the web application.

## What it may import

The packages `package.json` declares, Node's own modules, and its own files.
The rule in `eslint.declared-imports.mjs`, at the repository root, refuses anything else, another app's source above all, and `scripts/eslint-declared-imports.test.mjs` tests it.
Two places reach into `apps/web`: `src/server/dev.ts`, which starts the page's development build by path, and the tests in `test/serverAndPage/`, which check the server and the page together.

## Development

From the repository root:

```sh
npm run dev:console
```

This rebuilds the CLI on every change to it or to a package it holds, and serves the page through Vite.

## Build

```sh
npm run build:console -w apps/web             # the page, into apps/console/dist/console/
npm run build:console-server -w apps/console  # the server, into apps/console/dist/console-server/
```

The server's build holds every package it uses, so it runs with no `node_modules`.
Run the two builds before `node apps/console/dist/console-server/main.mjs`, with the settings [docs/CONSOLE.md](../../docs/CONSOLE.md) lists.

## Tests

```sh
npm run test:unit -w apps/console
npm run test:interop -w apps/console   # runs the built CLI: npm run build -w apps/cli first
```
