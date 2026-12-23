# @alcove/untrusted-text

Showing, logging and parsing text that another party or an operator wrote: display escaping, redaction of private keys, the logger that applies it, and the JSON parse that bounds a body's structure first.

`src/testing/` holds the log capture several workspaces' tests use.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/untrusted-text/sanitizeForDisplay`). It never imports `@alcove/core`.

## Tests

```sh
npm test -w packages/untrusted-text
```
