# @alcove/core

The shared Alcove library consumed by the CLI and web apps. It is a workspace-internal package; the apps are its only consumers.

The package ships TypeScript source with no build step of its own: each entry in its `exports` names a file under `src/`.

## Running tests

```sh
npm run -w packages/core test
```
