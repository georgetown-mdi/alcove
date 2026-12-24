# @alcove/document-schema

What every document Alcove reads and writes needs, whichever document it is: Zod schemas with bounds on length and count, the fold of snake_case keys to camelCase, format versions and the steps between them, canonical JSON for hashing, and YAML parsing and editing that never repeats a file's content in an error (`sensitiveFile`). It uses `@alcove/crypto-primitives`, `@alcove/errors` and `@alcove/untrusted-text`.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/document-schema/canonical`). It never imports `@alcove/core`.

## Tests

```sh
npm test -w packages/document-schema
```
