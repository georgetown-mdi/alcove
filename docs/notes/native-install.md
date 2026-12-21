---
title: "A Native Install Beside the Container"
---

# A native install of the CLI and console beside the container

_Status: open. This note proposes a native installable Alcove, the full CLI and the console installed without a container, offered caveat emptor beside the container image, which stays the recommended default.
It chooses a packaging route, names the platforms, lists what the container does that a native install must do itself, and splits the build into items.
The owner asked for the install; the route, the resolutions and the split are agent-written and are proposals until the owner ratifies them.
The decisions only the owner can take are under [Open decisions](#open-decisions).
See [docs/notes/README.md](README.md)._

## The request

Some agencies the project has worked with want an easier way to run Alcove than Docker.
The owner, 2026-12-21, verbatim: "We're willing to give up on hardening, but as caveat-emptor option. I personally wouldn't recommend new agencies use it, but some we've developed trust with are looking for an easier option. I think we would want to maximize convenience. It should go without saying that the container version will be the recommended, default option."

So the goals, in order:

- The container image stays the recommended default, and every install instruction says so first.
- The native install is for convenience: an installer that puts `alcove` on the PATH, and a double-click entry that starts the console and opens it in the browser.
- It gives up the container's hardening, and says plainly what it gives up.

## Labels in this note

- **Measured**: read from the repository at the commit this note landed on, or from a CI run log.
- **Advisory**: from memory or reasoning, with no tool driven. The environment this note was written in has no network access beyond an allowlist, so no installer builder, signing tool or Windows host was driven for this note. Each advisory claim that decides the route has a probe item in [The build split](#the-build-split).

## What the image runs (measured)

The image is Node, one `/app` tree and a 25-line dispatch script.
Nothing in the tree is specific to Alpine Linux.

| What the image does | Where | Native equivalent |
| --- | --- | --- |
| Runs Node 26 (`node:26-alpine`, pinned by digest) | `Dockerfile` | A pinned official Node 26 runtime for the platform (`node.exe` on Windows) |
| Installs the production tree with `npm ci --omit=dev --omit=optional -w packages/core -w apps/cli` | `Dockerfile` | The same tree. It is JavaScript plus the PSI engine tarball, which holds every platform's prebuild |
| Ships the CLI bundle and the PSI worker file beside it | `Dockerfile`; `apps/cli/src/psiWorkerHost.ts` | The same files |
| Ships the console's client build and its server bundle, which serves the client from the folder beside it | `Dockerfile`; `apps/web/server/console/main.ts` | The same files |
| Dispatches in `docker-entrypoint.sh`: `serve` runs the console server, any other argument vector runs the CLI with `--expose-gc`, both under a heap ceiling set through `NODE_OPTIONS` | `docker-entrypoint.sh` | A launcher doing the same dispatch |
| Sets `VITE_DEPLOYMENT_PROFILE=console`, `HOST=0.0.0.0`, `JOB_CLI_BINARY` and `ALCOVE_SIGNING_DIR=/run/signing` | `Dockerfile` | The launcher sets the first and third; `HOST` stays unset, so the server binds `127.0.0.1` (`apps/web/server/console/start.ts`); `ALCOVE_SIGNING_DIR` stays unset ([The signing identity's location](#the-signing-identitys-location)) |
| Installs `samba-client` for `alcove doctor probe` | `Dockerfile`; `apps/cli/src/doctor/probe.ts` | None ([doctor probe](#doctor-probe-without-smbclient)) |
| Runs as an unprivileged user; `/app` is root-owned so the process cannot rewrite its own code; only `/work`, `/run/alcove` and the home folder `/home/node` are writable | `Dockerfile` | Program files are read-only only under a per-machine install (advisory) |
| Sees only what is mounted | `docs/CONSOLE.md` | Sees everything the operator's account can |
| Runs in a network namespace the host can close (`--network none`) or allowlist | `docs/DEPLOYMENT.md`, Restricting the container's outbound network access | A firewall rule by program path, set by the host's administrator (advisory) |
| Has a `-fips` variant on a validated module | `Dockerfile.fips`; `docs/RELEASES.md` | None. The native install is a non-FIPS artifact and makes the default image's claim: it embeds no validated cryptographic module |
| Is signed with Cosign and has a build provenance attestation | `docs/RELEASES.md`, Verifying a Release | A build provenance attestation on the release asset, as the hosted web manifest has, plus an Authenticode signature ([Signing, distribution and updates](#signing-distribution-and-updates)) |

The production tree links the workspace packages: `node_modules/@alcove/core` and `node_modules/@alcove/cli-contract` are symbolic links into `packages/` (measured in a workspace install).
A Windows archive or installer does not keep them as links (advisory), so the packaging step copies their targets in place.

## What the engine ships per platform (measured)

The vendored engine tarball under `lib/` holds N-API prebuilds for:

- `win32-x64`
- `darwin-x64` and `darwin-arm64`
- `linux-x64` and `linux-arm64`, each in glibc and musl builds

It also holds WebAssembly builds for Node, the web and a worker, with the module embedded in the JavaScript.
There is no `win32-arm64` prebuild.
The CLI loads the native addon where a prebuild resolves and falls back to WebAssembly where none does, and reports an addon that fails to load rather than dropping it (`apps/cli/src/psiBackend.ts`).
WebAssembly is "roughly an order of magnitude" slower ([THIRD_PARTY_CODE.md](../spec/THIRD_PARTY_CODE.md#the-vendored-openminedpsijs-addon)).

The Windows and macOS addons are built and load-tested by the engine's build workflow but not compared by its rebuild-from-source check; they rest on the provenance attestation alone ([THIRD_PARTY_CODE.md](../spec/THIRD_PARTY_CODE.md#the-vendored-openminedpsijs-addon)).
The default image ships the musl addon, which that check does compare.
A native Windows install therefore ships an addon with a weaker supply-chain check than the image's, and the native page says so.

## What already runs on Windows (measured)

- The nightly Platform Tests workflow runs the CLI's unit project on `windows-latest` (`.github/workflows/nightly_platform.yaml`). The run of 2026-12-21 passed.
- The CLI has Windows code: an owner-only writer and an over-permissive check through PowerShell and `icacls` (`apps/cli/src/fileUtils.ts`), and a signing-identity default of `%LOCALAPPDATA%\alcove` (`packages/cli-contract/src/signingIdentityLocation.ts`).
- The web app renders a Task Scheduler line (`apps/web/src/psi/managed/recurringHandoff.ts`).

Never run on Windows:

- the CLI's integration, WebRTC and SFTP suites;
- a two-party exchange between native Windows processes;
- a shared-folder exchange over an SMB share through the Windows redirector;
- the console server. `apps/web/src/jobs` and `apps/web/server` hold no `win32`, `icacls` or `process.platform` reference.

## The packaging route

### Chosen: a pinned Node runtime and the image's tree, behind a signed launcher, in an installer

The install holds the image's `/app` tree, a pinned official Node runtime, and a small compiled `alcove.exe` launcher, delivered by an MSI installer.

What the installer does:

- It installs per user by default, so no administrator is needed, and per machine when IT deploys it (advisory: one MSI can offer both).
- It puts `alcove` on the PATH, so `alcove exchange` works in PowerShell and Command Prompt.
- Once the console runs natively, it adds a Start-menu entry, "Alcove console", that starts the console and opens it in the default browser. The CLI-only install ships no console entry ([The build split](#the-build-split)).
- It registers an uninstall entry. It changes nothing else on the system: no firewall rule, no service, no stored credential, no scheduled task.

What the launcher does, the native `docker-entrypoint.sh`:

- `alcove <args>` runs `node.exe --expose-gc <install>\app\apps\cli\dist\index.js <args>` with the image's heap ceiling in `NODE_OPTIONS`, and exits with its code.
- `alcove serve` sets the console's variables (`VITE_DEPLOYMENT_PROFILE=console`, `JOB_CLI_BINARY`, `JOB_DATA_ROOT`, `JOB_SFTP_CREDENTIAL_DIR`), runs the console server, waits for it to listen, and opens the browser at its address. Its console window stays open while it runs, so the operator can see it is running and stop it.
- The Start-menu entry runs `alcove serve` on a default working folder; `alcove serve` from a terminal uses the current folder ([The working folder](#the-working-folder)).
- When port 3000 is in use it picks a free port (the server today refuses a port in use, `apps/web/server/console/start.ts`).
- It records each console it starts in a per-user record under the user's own `%LOCALAPPDATA%\alcove`: the folder, the port, and the per-start token if that [open decision](#open-decisions) is taken. When the record names a console still running on the folder, the launcher opens that one; otherwise it starts a new one. It never opens a console the record does not name, since on a shared host another user's console can listen on the same loopback ([The console's loopback API](#the-consoles-loopback-api-on-a-multi-user-windows-host)).

The launcher is compiled, not a script:

- A `.cmd` file cannot hold an Authenticode signature and a `.ps1` file runs under the machine's script policy (advisory); application control in a managed shop may block either.
- The engine under `engine/` is already C++, so a launcher of about 200 lines in C adds no language to the repository. It is built on a `windows-latest` runner. Building it there is a probe in the first item.

Why this route:

- Every code path runs as it runs in the image: the console's respawn of the CLI with `process.execPath`, the worker file beside the bundle, and prebuild resolution relative to the installed package.
- Node's own `node.exe` keeps its upstream signature (advisory), so only the launcher, the MSI and possibly the addon need ours.
- An MSI is the form winget, Intune and Group Policy deploy (advisory), which suits a shop whose IT installs software for its staff.

### Set aside

- **Bundled Node plus the app tree as a bare zip.** It is the chosen route without the installer. It is the first build step, because the CI job tests it, but users get the installer: a zip puts nothing on the PATH and adds no Start-menu entry, so it falls short of the convenience target.
- **A Node single-executable application.** The CLI's Rollup build keeps every dependency external so the addon's prebuilds resolve relative to the installed package (`apps/cli/rollup.config.ts`). A single executable would still need the `.node` addon, the worker file and the console's client files on disk, so it becomes a folder anyway. In it, `process.execPath` is the application itself (advisory), so the console's `spawn(process.execPath, ["--expose-gc", <cli>, ...])` (`apps/web/src/jobs/cliDriver.ts`) needs rework. Injecting the application into `node.exe` voids Node's signature, so the whole runtime must be re-signed. Whether the current single-executable configuration accepts `execArgv` and an ESM entry is unverified. It costs more than the chosen route and gives nothing a user sees.
- **`npm install -g`.** `apps/cli` is `"private": true` and depends on `file:` packages (`apps/cli/package.json`), which would all have to be published. The console is not part of `apps/cli`, so the install would have no console. The user needs Node 26 already, and their install runs ssh2's install script under their own npm policy, not the repository's `allowScripts` ([THIRD_PARTY_CODE.md](../spec/THIRD_PARTY_CODE.md#the-install-script-policy-allowscripts)). It suits developers, not a shop that finds Docker hard.
- **Electron or Tauri.** A window gives nothing over the default browser at `127.0.0.1`. Electron's `process.execPath` starts Electron again, and the console's child environment forwards only nine variables (`sanitizedChildEnv`, `apps/web/src/jobs/cliDriver.ts`), so `ELECTRON_RUN_AS_NODE` would not reach the child. Tauri still needs a Node sidecar for the console server, which is the chosen route plus a window and a Rust toolchain. Either adds a browser engine to sign, update and support.
- **MSIX.** An app execution alias would give the double-click entry and the command in one package, with clean removal and updates through an `.appinstaller` file (advisory). At full trust it is no sandbox, so it adds packaging over an MSI without adding protection. AppContainer would restore a folder boundary but collides with CLI path arguments, SMB shares and the console's loopback server (advisory). An MSIX must be signed before it installs at all, and Store distribution needs a Partner Center account (advisory). It stays a possible later wrapper over the same tree if an agency's IT asks for MSIX.
- **A WSL distribution built from the image.** It keeps the Linux artifact and a boundary close to the container's: `/etc/wsl.conf` can turn off automount and interop and mount one folder (advisory). It is the least convenient route: it needs WSL2 enabled, which policy or VDI without nested virtualization often prevents, an administrator for the first install, and `wsl -d Alcove -- alcove ...` for every command (advisory). Whether to offer it beside the native install is an [open decision](#open-decisions).

## Platforms and their order

1. **Windows x64.** The agencies asking run Windows. The `win32-x64` prebuild exists and the CLI's unit suite runs nightly there.
2. **Windows on ARM.** There is no `win32-arm64` prebuild. The x64 install may run under the system's x64 emulation and load the x64 addon (advisory, a probe in item 12); an arm64 runtime would run PSI in WebAssembly, roughly ten times slower. The first release ships x64 only and the native page states this limit.
3. **macOS (arm64 and x64).** The prebuilds exist and the CLI's unit suite runs nightly on macOS. A macOS install needs a Developer ID signature and Apple notarization of the runtime, the launcher and the addon (advisory), which needs an Apple Developer account. The console would also need the CLI's macOS extended-ACL strip (`stripExtendedAcls`, `apps/cli/src/fileUtils.ts`) for anything it writes. Scope is an [open decision](#open-decisions).
4. **Linux.** Not planned. A Linux user already runs the container natively, so a native build adds little convenience. The same tree with a Linux `node` would be cheap once Windows exists.

## What the native install must do itself

Each place the container does work for the console or CLI, with its resolution or the open decision it waits on.

### The console's credential scratch folder

- **Today (measured).** A pasted SFTP secret is written under `/run/alcove/sftp-credentials` (`apps/web/src/jobs/sftpScratch.ts`), relocatable with `JOB_SFTP_CREDENTIAL_DIR` ([SERVER_JOB_API.md](../spec/SERVER_JOB_API.md)). Owner-only access is `chmod` to `0700` and `0600` alone (`sftpScratch.ts`, `apps/web/src/jobs/workdir.ts`). On Windows `chmod` does not narrow the access list (advisory).
- **Resolution.** The launcher sets `JOB_SFTP_CREDENTIAL_DIR` to `%LOCALAPPDATA%\alcove\sftp-credentials`, outside any synced folder and outside the working folder ([The working folder](#the-working-folder) states what that rules out). The secret is written by the CLI, whose owner-only writer already sets a restricted access list on Windows (`writeFileOwnerOnly` and `restrictNewFileToOwnerOnWindows`, `apps/cli/src/fileUtils.ts`): a CLI command takes the secret on standard input and writes it. That keeps the console from doing the CLI's work, as the decided console design asks ([console-cli-view.md](console-cli-view.md)). The alternative, moving the writer into a package the console imports, keeps a second writer of secrets in console code.
- The same applies to the console's job workdirs (`workdir.ts`), which hold run files at `0600`.

### How the console starts the CLI child

- **Today (measured).** The console runs `spawn(process.execPath, ["--expose-gc", ...argv])` with stdio `["ignore", "ignore", "pipe", "pipe"]`, reading the CLI's event stream on file descriptor 3, under a child environment of nine forwarded variables (`apps/web/src/jobs/cliDriver.ts`).
- **Resolution.** Under the chosen route `process.execPath` is the bundled `node.exe` and `JOB_CLI_BINARY` names the installed CLI, so the spawn is unchanged.
- **What the Windows console leg must measure.** Three things are unmeasured on Windows:
  - **The child environment.** The forwarded list holds no Windows variable. The CLI reads `LOCALAPPDATA` for its signing folder (`signingIdentityLocation.ts`), and Windows programs commonly need `SYSTEMROOT`, `USERPROFILE`, `TEMP` and `TMP` (advisory). The list gains the Windows names the leg shows are needed.
  - **The event stream on descriptor 3** through a Windows pipe (advisory: Node supports extra stdio pipes there).
  - **Stopping a run.** The console's cancel sends `SIGINT`, then `SIGTERM`, then `SIGKILL` (`apps/web/server/console/routes/$jobId/cancel.ts`, `apps/web/src/jobs/capturedCliChild.ts`). On Windows, Node ends a child abruptly for any of them (advisory), so the CLI's interrupt cleanup would not run. The server's own shutdown listens for `SIGINT` and `SIGTERM` only (`apps/web/server/console/shutdown.ts`), and closing its window may deliver neither (advisory). The console item chooses a stop request the CLI can act on, such as closing its standard input, and the leg tests it.

### The working folder

- **Today.** The console works on one mounted working folder (`JOB_DATA_ROOT`), with optional separate input and shared-folder mounts ([CONSOLE.md](../CONSOLE.md)).
- **The constraint (measured).** At start the console refuses a credential scratch folder nested in the working folder in either direction ([SERVER_JOB_API.md](../spec/SERVER_JOB_API.md), Boot sweep and containment assertion). Every per-user location on Windows, `%LOCALAPPDATA%` and `%TEMP%` among them, is under `%USERPROFILE%` by default (advisory). So the working folder cannot be `%USERPROFILE%`, a drive root, or any other folder that contains `%LOCALAPPDATA%\alcove\sftp-credentials`. The working folder is a dedicated exchange folder, and the scratch stays under `%LOCALAPPDATA%`.
- **Resolution.** The Start-menu entry opens a default folder, `%USERPROFILE%\Alcove`, created on first start. It is a dedicated exchange folder: it does not contain `%LOCALAPPDATA%`, and `%LOCALAPPDATA%` does not contain it, so the console starts there. It is not under `Documents`, which many managed Windows hosts redirect to OneDrive (advisory), because the working folder holds the exchange's key file.
- **From a terminal.** `alcove serve` uses the current folder. A terminal opens in `%USERPROFILE%` by default (advisory), which contains the scratch, so `alcove serve` there, or in any folder that contains the scratch, is refused at start. The launcher checks this before it starts the server, and its message says the folder contains Alcove's own credential folder and names a dedicated folder to use instead, `%USERPROFILE%\Alcove` or a new folder for the exchange. The server's own boot refusal stays behind it.
- A shared folder or input file is a path in the configuration, which the CLI reads directly. The decided console design leaves open how the container's fixed mount paths cover a separate input folder and split shared folders ([console-cli-view.md](console-cli-view.md#4-the-container-as-the-runtime)). A native install has no mounts, so that question does not arise for it: `alcove check` gives its verdict on any path.

### The signing identity's location

- **Today (measured).** In the image `ALCOVE_SIGNING_DIR=/run/signing`. The console keeps the identity in the working folder unless the operator points it elsewhere ([console-signing-identity-custody.md](console-signing-identity-custody.md)).
- **Resolution.** A native console keeps the identity where the console puts it today. It composes an explicit `signing.identity_file` from `signingIdentityPath(dataRoot)` for every job (`apps/web/src/jobs/signingIdentity.ts`), so the key is in the working folder unless the operator points it elsewhere, and the custody note's ruling that this default stays applies unchanged ([console-signing-identity-custody.md](console-signing-identity-custody.md#why-the-default-location-stays)). The launcher leaves `ALCOVE_SIGNING_DIR` unset. The CLI used alone, from a terminal or Task Scheduler, uses its own default: `%LOCALAPPDATA%\alcove` on Windows, never the roaming profile (`packages/cli-contract/src/signingIdentityLocation.ts`).
- **What the native case raises.** On a host with a roaming profile, everything under `%USERPROFILE%` except `AppData\Local` is copied to the profile server (advisory), so the default working folder, and the key in it, roams where the CLI's own default does not. Whether that argues for a native console defaulting the identity to `%LOCALAPPDATA%\alcove` is an [open decision](#open-decisions).

### Hand-off and graduation lines

- **Today (measured).** The console prints `docker run` lines naming the image registry and digest (`apps/web/src/jobs/consoleImage.ts`), and launcher lines (`apps/web/src/jobs/launcherHandoff.ts`), which are being removed with the host launchers. Its remedy copy tells the operator to add mounts to `docker run` (for example in `apps/web/src/jobs/sftpServer.ts`).
- **Resolution.** On a native install, graduation is the same command in the same folder: `alcove exchange ...`, and a Task Scheduler line that runs it with the working folder as its start folder. No container path is translated to a host path. A scheduled task should name a shared folder by UNC path, since mapped drives are not present for it (advisory). Remedy copy that names a mount names the folder instead.
- The console learns it is native from the launcher, for example by a variable the launcher sets, and picks the lines by that.
- The CLI's own messages already qualify their Docker advice ("with docker, add -it", `apps/cli/src/failureRemedy.ts`), so they read correctly natively.

### The console's loopback API on a multi-user Windows host

- **Today (measured).** The job API has no authentication and must be reachable only from the operator's own machine ([CONSOLE.md](../CONSOLE.md#reachable-only-where-you-publish-it)). It refuses a request whose `Host` header is not a loopback name, which stops DNS rebinding ([SERVER_JOB_API.md](../spec/SERVER_JOB_API.md)).
- **What changes natively.** On a Remote Desktop host or shared VDI, every signed-in user shares the loopback interface (advisory). Another user could then drive the console, which runs with the operator's file access. In the container, Docker Desktop is rarely present on such hosts (advisory).
- **Open decision.** Whether the launcher opens the console with a per-start token. The recommendation is yes, natively: the launcher puts a random token in the URL it opens, and the server exchanges it for a same-site cookie and refuses requests without it. It protects the operator from other users of the host; it does not put a perimeter over the operator.

### `doctor probe` without smbclient

- **Today (measured).** `doctor probe` checks a shared folder over SMB with `smbclient` from the image and nothing mounted; its first check is that `smbclient` is available (`apps/cli/src/doctor/probe.ts`). `doctor mount` runs the rendezvous operations over a path with Node's file system calls (`apps/cli/src/doctor/mount.ts`).
- **Resolution.** On Windows the system reaches the share itself, so `doctor mount` on the UNC path is the native check. `doctor probe` keeps its `smbclient` check, and on a native install its message names `doctor mount`. Whether `doctor mount` and a shared-folder exchange behave correctly over the Windows redirector is unmeasured, and is a probe in item 12.

## The documentation posture

### Container first, everywhere

Every install instruction names the container image first, as the recommended default.
The native install appears after it, under a heading that says it is not recommended for new agencies, with a link to its page.
That covers the README, [DEPLOYMENT.md](../DEPLOYMENT.md), [CLI.md](../CLI.md), [CONSOLE.md](../CONSOLE.md) and the site's guides.

### The native page

A new overview page, `docs/NATIVE_INSTALL.md`, states plainly what the native install gives up:

- **Confinement to mounted folders.** The CLI and the console can read and write everything the operator's account can.
- **The network namespace.** There is no `--network none` and no allowlist of the container's own; outbound access is whatever the host allows.
- **Read-only program files.** A per-user install puts Alcove's code where the operator's account can change it.
- **The `-fips` variant.** The native install embeds no validated cryptographic module, as the default image does not.
- **`doctor probe` and the image's supply-chain checks.** It ships the Windows addon, which the engine's rebuild check does not compare, and is verified by attestation and Authenticode rather than Cosign.

It then gives an optional hardening recipe, which items 12 and 14 test on a real Windows host:

- install per machine, so program files are read-only to the operator;
- run the console and the scheduled task as a dedicated low-privilege account;
- grant that account NTFS access to the one working folder and the shared folder only;
- add a Windows Defender Firewall outbound rule by program path for the installed `node.exe`, allowing only the SFTP server, the shared folder's server or the relay the exchange needs.

### Existing docs that change

- [COMPLIANCE.md](../COMPLIANCE.md), the plan table's "A native Windows artifact" row: "Today a Windows host runs the container image, started by `Start-Alcove.ps1`" becomes a statement that a Windows host runs the container image, the recommended default, or the non-FIPS native install. The row's FIPS deferral and its triggers stand. The FIPS answers that name "the default container image and the browser application" add the native install, and SI-7 adds its signature and attestation.
- [RELEASES.md](../RELEASES.md): the artifact table, and verifying and updating the native install.
- [SECURITY_DESIGN.md](../SECURITY_DESIGN.md): the console's trust boundary on a native install, and the per-start token if taken.
- [THIRD_PARTY_CODE.md](../spec/THIRD_PARTY_CODE.md) and [DEPENDENCY_PINS.md](../spec/DEPENDENCY_PINS.md): the shipped Windows addon and the pinned Node runtime.
- [DESIGN.md](../DESIGN.md), Architecture, and the opening of [CONSOLE.md](../CONSOLE.md), which call the CLI containerized.
- `CHANGELOG.md` takes an entry when the installer first ships, as a new capability ([CONTRIBUTING.md](../../CONTRIBUTING.md#changelog)).

### Proposed product wording

These changes are proposed for the owner to ratify, not made here.

`CLAUDE.md`, Applications, the CLI bullet, from "**Command line application** (`apps/cli`, containerized): conducts ..." to:

> **Command line application** (`apps/cli`): conducts SFTP, synced-folder (filedrop), and WebRTC exchanges. It ships as a container image, the recommended default, and as a native install offered caveat emptor to agencies that cannot run a container, which gives up the container's confinement (`docs/notes/native-install.md`).

`CLAUDE.md`, Applications, the console bullet:

- "a local, single-owner PROTOTYPING GUI for the containerized CLI" becomes "a local, single-owner PROTOTYPING GUI for the CLI, in the container or the native install";
- "It operates on one mounted working directory" becomes "It operates on one working directory, a mount in the container or a folder the native install opens";
- "the plain CLI plus cron/scheduler" stands.

`.claude/product-principles.md`, "The console's browser does no exchange work", from "The console drives the process in the container, which is the thing that can be locked down" to:

> The console drives the CLI process: in the container by default, which is the thing that can be locked down, or in the native install, where the operator's account is the only bound and the documentation says so.

### How the double-click entry differs from the host launchers

The host launchers are being removed.
The owner, 2026-12-19, verbatim: "I guess what I don't understand is why we bridged the gap from helping users run in the recommended way (docker invocations where they can see what is happening and know how their data will be accessed), to just running it for them." and "Just running random powershell or command scripts will likely be treated with justified skepticism."

The native entry is not a launcher revived:

- The launchers were scripts downloaded beside the image that ran Docker on the user's behalf: they chose mounts, prompted for share passwords and made network-share volumes.
- The native entry is part of the Alcove program, installed by a signed installer that the agency's IT reviews and approves as it does any software.
- It starts only Alcove's own console, in a window the operator sees, and changes nothing else on the system: no volume, firewall rule, stored credential or scheduled task.
- The trust question becomes the ordinary one for installed software, whether to trust this signed program, rather than what a script will do.

## Signing, distribution and updates

### Steps that need an owner account or a host

- **Code signing.** An Authenticode identity for the launcher and the MSI: a cloud signing service such as Azure Trusted Signing, or an OV or EV certificate whose key is held in hardware or a cloud key service (advisory). Its credential becomes a release secret, or a federated identity the release workflow assumes. Which route the owner's accounts take is an [open decision](#open-decisions). A new certificate builds SmartScreen reputation over time, so early downloads may warn (advisory).
- **The addon's signature.** Whether the packaging job also signs the shipped `.node` addon, which changes its bytes from the attested tarball's, is decided once item 12 shows how application control treats an unsigned addon; the first signed release (item 6) ships it as attested.
- **winget.** A pull request to the winget package repository per release, from an account the owner holds (advisory).
- **MSIX or the Microsoft Store.** Not in this plan. It needs a Partner Center account if taken later.
- **Apple notarization.** Only if macOS is in scope: an Apple Developer account and notarization per release.
- **A real Windows host.** For the hardening recipe, a multi-user loopback check, SMB through the redirector, application control, and Windows on ARM. `windows-latest` cannot stand in for these.

### How a user verifies and updates

- **Verify.** The release attaches the MSI with a build provenance attestation, which a user checks with `gh attestation verify <file> --repo georgetown-mdi/alcove`, and its Authenticode signature, which Windows shows in the installer's prompt and `Get-AuthenticodeSignature` prints.
- **Update.** There is no `docker pull` of a signed digest. A user or their IT runs `winget upgrade` or installs the newer MSI over the old one. The install does not update itself.

## The CI job on the packaged artifact

A workflow of its own, `native_package.yaml`, with a job named "Packaged exchange (Windows)", on `windows-latest`:

- installs the built artifact (the zip first, the MSI once it exists) as a user would;
- runs a two-party shared-folder exchange between two `alcove` processes from the installed copy, on `test_data/`, and `alcove check`;
- once the console is native, starts `alcove serve`, drives the job API, and runs one exchange between a console-started CLI and a terminal `alcove`.

It runs nightly and on pull requests that change the packaging.
Recommended, pending the open decision below: it gates the native asset's publication in a release, so the release does not attach the MSI unless the job passed on the tag's commit.
It does not gate the container images, and it is not a required check on pull requests into `staging`, in line with the nightly Windows leg, which is not a required check (the header of `.github/workflows/nightly_platform.yaml`).
Whether it gates the release or only runs nightly is an [open decision](#open-decisions); the recommendation is that it gates.

## Sequencing

- The CLI-only native install needs nothing from the console's rebuild and comes first. A Windows user then runs `alcove` from a terminal and Task Scheduler.
- The console's rebuild as a view over the CLI ([console-cli-view.md](console-cli-view.md)) shrinks the console code to port: it removes the folder substitution, path conversion and console-side reads that assume mounts. The native console items wait on its steps 1 and 2, and the remedy wording on step 3.

## The build split

Sizes are estimates of changed lines.

| # | Item | Size | Depends on |
| --- | --- | --- | --- |
| 1 | Build the native launcher: `alcove.exe` in C, the entrypoint's dispatch and heap ceiling, built on `windows-latest`, with a test holding its heap ceiling equal to the image's. Probe: building it on the runner | 300-500 | none |
| 2 | Assemble the native Windows tree: the image's production tree with workspace links copied, the pinned `node.exe` by SHA-256, the launcher, as a zip workflow artifact | 300-600 | 1 |
| 3 | Add the packaged-exchange job: install the zip, two-party shared-folder exchange and `alcove check` from the installed copy; nightly and on packaging changes | 250-450 | 2 |
| 4 | Ratify the product wording and point `doctor probe` at `doctor mount` on a native install | 150-250 | owner's ratification |
| 5 | Build the MSI: per-user default with per-machine option, PATH entry, uninstall; the job installs the MSI silently. Probe: WiX on the runner | 400-700 | 2, 3 |
| 6 | Sign and publish: Authenticode on the launcher and MSI, the release attaches the MSI with an attestation, gated on the packaged-exchange job | 300-600 | 5, owner's signing account |
| 7 | Write the native install page and change the existing docs ([The documentation posture](#the-documentation-posture)), with the changelog entry | 400-800 | 6 |
| 8 | Run the console natively, part 1: secrets written by the CLI with a restricted access list, the Windows child environment, a stop request the CLI acts on; in the launcher, the default working folder, the refusal of a folder that contains the credential scratch, port handling and the per-user console record; the "Alcove console" Start-menu entry in the MSI | 500-900 | console-cli-view steps 1-2, 1, 5 |
| 9 | Run the console natively, part 2: native hand-off and graduation lines (`alcove exchange` and Task Scheduler), remedy copy naming folders, not mounts | 400-800 | 8, console-cli-view step 3 |
| 10 | Add the console to the packaged-exchange job: `alcove serve`, the job API, one console-started exchange | 300-500 | 3, 8 |
| 11 | Per-start console token, if the owner takes it | 200-400 | 8, owner's decision |
| 12 | Measure the CLI install on a real Windows host: the hardening recipe's install and account steps for a scheduled `alcove exchange`, SMB through the redirector with `doctor mount`, application control on the addon, Windows on ARM; record the results and correct the native page | 150-300 | 6, 7 |
| 13 | Submit to winget per release, as a release-checklist step | 150-300 | 6, owner's account |
| 14 | Measure the console on a real Windows host: the console under the hardening recipe, the multi-user loopback check, the per-user console record, and the token if taken; record the results and correct the native page | 100-250 | 9, 12 |

Items 1 to 7, 12 and 13 make the CLI-only install; items 8 to 11 and 14 add the console.
A macOS build, if taken, is a separate split after item 14.

## Open decisions

For the owner:

1. **The per-start console token** on a native install. Recommendation: yes ([The console's loopback API](#the-consoles-loopback-api-on-a-multi-user-windows-host)).
2. **A WSL distribution beside the native install.** Recommendation: not built now; revisit if an agency wants a container-like boundary without Docker Desktop.
3. **The code-signing route** the owner's accounts take: a cloud signing service, or a certificate in hardware or a cloud key service.
4. **macOS and Linux scope.** Recommendation: Windows x64 only now; macOS when a Mac user without Docker asks; Linux not planned.
5. **Whether the packaged-exchange job gates a release** or runs nightly only. Recommendation: it gates the native asset, not the images.
6. **The proposed product wording** in `CLAUDE.md` and `.claude/product-principles.md`.
7. **Where a native console keeps the signing identity.** The console keeps it in the working folder, a default [console-signing-identity-custody.md](console-signing-identity-custody.md#why-the-default-location-stays) rules should stay, and this note follows that ruling ([The signing identity's location](#the-signing-identitys-location)). A roaming profile copies the native default working folder off the machine, which the container's mount does not. Recommendation: keep the ruling, so the console behaves the same in both installs, and have the native page tell an operator on a roaming profile to point the identity at `%LOCALAPPDATA%\alcove`; revisit the ruling only if an agency's hosts roam profiles by default.

## Limits

No installer builder, signing tool, Windows host or Node single-executable build was driven for this note.
Every advisory claim above is a reasoned expectation; the probes are in items 1, 5, 10, 12 and 14.
