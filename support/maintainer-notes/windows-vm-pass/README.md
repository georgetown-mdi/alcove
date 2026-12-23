# Windows VM pass

`Invoke-VmPass.ps1` runs the laps, and its header comment lists them;
`VmPass.Tests.ps1` is its smoke suite.

- **One folder for each pass.** A pass writes its scripts, stop files, `result.md`
  and `laps.jsonl` under a new folder of its own, `C:\alcove-vm\<date>-<slug>`, so
  nothing an earlier pass left is read or appended to. Its last step copies the
  result out and removes that folder by its literal path.
- **Paths in the Bash tool.** The VM session's Bash tool is Git Bash, which
  strips the backslashes from an unquoted Windows path. Write the path with
  forward slashes (`C:/alcove-vm/scripts/run-lap.ps1`), or run the command from a
  script file.
