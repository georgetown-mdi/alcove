# @alcove/console-job-api

The console server's HTTP contract: what its job API takes and answers, declared once for the server that validates it and the browser client that reads it.
The API itself is specified in [SERVER_JOB_API.md](../../docs/spec/SERVER_JOB_API.md).

Each module is imported by its own name, such as `@alcove/console-job-api/intentSchemas`; the package has no index.
`intentSchemas` holds the job-create intent, and each of the other modules holds one response shape, refusal token list or file name set.

No module imports a Node built-in or React: the browser bundle loads them all.
`apps/web/test/unit/consoleJobApiBrowserSafe.test.ts` follows every import and refuses a server-only one.

The package ships TypeScript source with no build step of its own.
It reads `@alcove/core` and `@alcove/cli-contract` from their `dist/`, so build both before testing it.

## Tests

```sh
npm test -w packages/console-job-api
```
