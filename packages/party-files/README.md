# @alcove/party-files

The files one party keeps on its own machine, as the CLI and the console server both read and write them:

- its configuration, `alcove.yaml`, edited in place so the lines an edit does not change keep their bytes (`configInPlaceEdit`, `configDocument`, `configFilePaths`), this party's own settings in it (`ownSettings`, `settingsEdit`), and the file read as a run reads it, with every setting `alcove config show` and the console list and no credential's value (`configAsWritten`, `configSettings`)
- its signing identity: where the file is, reading and writing it, and what replacing it means for a partner (`signingIdentityLocation`, `signingIdentityFile`, `identityReplacement`, `signingIdentityDivergence`)
- the owner-only and atomic writes both use (`fileUtils`), and the full paths both start Windows' own programs by (`windowsPrograms`)

A refusal or warning whose wording depends on the program making the edit takes it from `EditWords` (`editWords`), whose default is `alcove config set`'s.
`EditWords` also says how a warning shows a path or a name: escaped for the CLI's log, and unescaped for the console, whose screen escapes the whole warning.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/party-files/ownSettings`). It reads and writes files, so only Node code imports it.

## Tests

```sh
npm test -w packages/party-files
```

The tests of the owner-only writers, the configuration paths and the signing identity file are in the CLI's unit suite (`apps/cli/test/unit`), which also runs nightly on macOS and Windows.
