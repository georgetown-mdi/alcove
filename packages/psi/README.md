# @alcove/psi

The private set intersection protocol and its engine: the rounds and the two strategies, the messages of each, the worker boundary the engine runs behind, and the matches the rounds resolve to. The masking itself is `@openmined/psi.js`'s. The terms that choose a strategy are `@alcove/linkage-terms`'s, and running an exchange is `@alcove/core`'s. It uses `@alcove/connection`, `@alcove/errors`, `@alcove/failure-causes`, `@alcove/large-collections`, `@alcove/linkage-terms` and `@alcove/untrusted-text`.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/psi/participant`). It never imports `@alcove/core`. `src/testing/` holds test material more than one workspace's tests use.

## Tests

```sh
npm test -w packages/psi
```
