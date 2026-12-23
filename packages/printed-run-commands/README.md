# @alcove/printed-run-commands

The command lines Alcove shows an operator to copy and run: what the console's copy names, and what the recurring-exchange export and the console's hand-off schedule.

Each module is imported by its own name; the package has no index.

| Module | What it holds |
| --- | --- |
| `dockerRunCommand` | the `docker run` and `podman run` argv over the operator's folder, and the line for each shell |
| `commandLineQuoting` | an argv joined for a POSIX shell, cmd.exe and PowerShell |
| `containerAccount` | the account options each container engine takes |
| `alcoveImage` | the image registries and references |
| `handoffBindPaths` | the paths a hand-off's command mounts, and their placeholders |
| `connectionPathFields` | the connection fields whose values name a file or folder |

A caller passes the image: `buildImageReference` takes the build's version, which the package does not read for itself.

The package ships TypeScript source with no build step of its own.
It reads `@alcove/core` from core's `dist/`, so build core (`npm run build -w packages/core`) before testing it.

## Tests

```sh
npm test -w packages/printed-run-commands
```
