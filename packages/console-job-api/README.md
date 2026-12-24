# @alcove/console-job-api

The console server's HTTP contract: what its job API takes and answers, declared once for the server that validates it and the browser client that reads it.
The API itself is specified in [SERVER_JOB_API.md](../../docs/spec/SERVER_JOB_API.md), its hand-off and signing identity in [SERVER_JOB_HANDOFF.md](../../docs/spec/SERVER_JOB_HANDOFF.md), its connections in [SERVER_JOB_CONNECTIONS.md](../../docs/spec/SERVER_JOB_CONNECTIONS.md), and its request schemas in [SERVER_JOB_CONFIGURATION.md](../../docs/spec/SERVER_JOB_CONFIGURATION.md).

Each module is imported by its own name, such as `@alcove/console-job-api/intentSchemas`; the package has no index.
`intentSchemas` holds the job-create intent, and each of the other modules holds one response shape, refusal token list or file name set.

No module imports a Node built-in or React: the browser bundle loads them all.
`apps/web/test/unit/consoleJobApiBrowserSafe.test.ts` follows every import and refuses a server-only one.

The package ships TypeScript source with no build step of its own.

## Tests

```sh
npm test -w packages/console-job-api
```
