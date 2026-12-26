# @alcove/failure-causes

What can fail in an exchange, by cause: the causes and the facts each one holds, the sentence that states it, marking an error with its cause and reading it back, and the remedies that are the same in every application. `checkProblem` words what `alcove check` finds, for the CLI's report and the console's page. An application's own remedies, which name its flags or controls, are in the application ([docs/notes/failure-cause-catalog.md](../../docs/notes/failure-cause-catalog.md)). It uses `@alcove/connection-settings` and `@alcove/errors`.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/failure-causes/failureCause`). It never imports `@alcove/core`. `src/testing/` holds test material more than one workspace's tests use.

## Tests

```sh
npm test -w packages/failure-causes
```
