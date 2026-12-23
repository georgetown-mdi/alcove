# Windows VM pass

`Invoke-VmPass.ps1` runs the laps, and its header comment lists them;
`VmPass.Tests.ps1` is its smoke suite.

- **Start of a pass.** As soon as the clone is there, before the pass writes its
  scripts, run `Invoke-VmPass.ps1 -ClearEarlierPass C:\alcove-vm`. It removes the
  scripts, stop files, `result.md` and `laps.jsonl` an earlier pass left, and
  leaves the rest of the folder.
- **Paths in the Bash tool.** The VM session's Bash tool is Git Bash, which
  strips the backslashes from an unquoted Windows path. Write the path with
  forward slashes (`C:/alcove-vm/scripts/run-lap.ps1`), or run the command from a
  script file.
