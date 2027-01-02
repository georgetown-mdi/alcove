---
title: "A Native Install Beside the Container"
---

# A native install of the CLI and console beside the container

_Status: open. This note designs a native installable Alcove, the full CLI and the console installed without a container, beside the container image, which stays the recommended default and is the one security teams can harden.
The project does not audit the native install, because it lacks the resources to do more.
It chooses a packaging route, names the platforms, lists what the container does that a native install must do itself, and splits the build into items.
The owner asked for the install and ruled its open decisions on 2026-12-21, the code-signing route excepted, which stays open under [The code-signing route](#the-code-signing-route).
The resolutions those rulings do not cover, and the build split, are agent-written and are proposals until the owner ratifies them.
Items 1 to 3 and 5 of [The build split](#the-build-split) are built: the launcher's dispatch and heap ceiling, built and smoke-tested on the Windows runner; the Windows tree, staged by the script that stages the image's `/app` and assembled with a `node.exe` from a release zip pinned by SHA-256 ([How the Windows tree is assembled](#how-the-windows-tree-is-assembled)); the MSI built from that tree and installed on the runner in both scopes ([How the MSI is built](#how-the-msi-is-built)); and the job that runs three two-party exchanges from the installed copy ([The CI job on the packaged artifact](#the-ci-job-on-the-packaged-artifact)), whose exchanges have been run on Linux and on the Windows runner. Of item 6, how the console starts and stops the CLI is built and has been run on the runner ([How the console starts the CLI child](#how-the-console-starts-the-cli-child)), and the rest of it is built: the credential folder ([The console's credential scratch folder](#the-consoles-credential-scratch-folder)), the signing key's place ([The signing identity's location](#the-signing-identitys-location)), and the working folder, the port, the record of consoles and the Start-menu entry ([The working folder](#the-working-folder)). Item 7, the Change folder control, is built, and its dialog has been seen on a Windows desktop. Items 4 and 11, the product wording and [the native page](../NATIVE_INSTALL.md), are done. Items 8 and 9 are built. Item 10, publishing the installer unsigned, is built and has not run on a release; signing is item 15. Items 12 and 14, the runs on a real Windows host, are done except for Windows on ARM and the narrower cases that [What a Windows 11 desktop showed](#what-a-windows-11-desktop-showed-measured) lists as not measured. Nothing else is.
See [docs/notes/README.md](README.md)._

## The request

Some agencies the project has worked with want an easier way to run Alcove than Docker.
The owner, 2026-12-21, verbatim: "We're willing to give up on hardening, but as caveat-emptor option. I personally wouldn't recommend new agencies use it, but some we've developed trust with are looking for an easier option. I think we would want to maximize convenience. It should go without saying that the container version will be the recommended, default option."

So the goals, in order:

- The container image stays the recommended default, and every install instruction says so first.
- The native install is for convenience: an installer that puts `alcove` on the PATH, and a double-click entry that starts the console and opens it in the browser.
- It gives up the container's hardening, and says plainly what it gives up.

## Labels in this note

- **Measured**: read from the repository at the commit this note landed on, from a CI run log, or from a dated run on a Windows computer.
- **Advisory**: from memory or reasoning, with no tool driven. The environment this note was written in has no network access beyond an allowlist, so no installer builder, signing tool or Windows host was driven when it was first written. Each advisory claim that decides the route has a probe item in [The build split](#the-build-split).

## What the image runs (measured)

The image is Node, one `/app` tree and a 25-line dispatch script.
Nothing in the tree is specific to Alpine Linux.

| What the image does | Where | Native equivalent |
| --- | --- | --- |
| Runs Node 26 (`node:26-alpine`, pinned by digest) | `Dockerfile` | A pinned official Node 26 runtime for the platform (`node.exe` on Windows) |
| Installs the production tree from the committed lockfile, dev and optional dependencies left out | `scripts/stage-runtime.mjs`, run by the `Dockerfile` | The same tree. It is JavaScript plus the PSI engine tarball, of whose prebuilds it keeps the Windows one |
| Ships the CLI bundle and the PSI worker file beside it | `scripts/stage-runtime.mjs`; `apps/cli/src/psiWorkerHost.ts` | The same files |
| Ships the console's client build and its server bundle, which serves the client from the folder beside it | `scripts/stage-runtime.mjs`; `apps/console/src/server/main.ts` | The same files |
| Dispatches in `docker-entrypoint.sh`: `serve` runs the console server, any other argument vector runs the CLI with `--expose-gc`, both under a heap ceiling set through `NODE_OPTIONS` | `docker-entrypoint.sh` | A launcher doing the same dispatch |
| Sets `VITE_DEPLOYMENT_PROFILE=console`, `HOST=0.0.0.0`, `JOB_CLI_BINARY` and `ALCOVE_SIGNING_DIR=/run/signing` | `Dockerfile` | On a native start the server sets the first itself, and it finds the CLI beside itself without the third; `HOST` stays unset, so the server binds `127.0.0.1` (`apps/console/src/server/start.ts`); `ALCOVE_SIGNING_DIR` stays unset ([The signing identity's location](#the-signing-identitys-location)) |
| Installs `samba-client` for `alcove doctor probe` | `Dockerfile`; `apps/cli/src/doctor/probe.ts` | None ([doctor probe](#doctor-probe-without-smbclient)) |
| Runs as an unprivileged user; `/app` is root-owned so the process cannot rewrite its own code; only `/work`, `/run/alcove` and the home folder `/home/node` are writable | `Dockerfile` | Program files are read-only only under a per-machine install ([measured](#what-a-windows-11-desktop-showed-measured)) |
| Sees only what is mounted | `docs/CONSOLE.md` | Sees everything the operator's account can |
| Runs in a network namespace the host can close (`--network none`) or allowlist | `docs/RUNNING_THE_CONTAINER.md`, Restricting the container's outbound network access | A firewall rule by program path, set by the host's administrator. It does not govern a network share ([measured](#what-a-windows-11-desktop-showed-measured)) |
| Has a `-fips` variant on a validated module | `Dockerfile.fips`; `docs/RELEASES.md` | None. The native install is a non-FIPS artifact and makes the default image's claim: it embeds no validated cryptographic module |
| Is signed with Cosign and has a build provenance attestation | `docs/VERIFYING_A_RELEASE.md` | A build provenance attestation on the release asset, as the hosted web manifest has, plus an Authenticode signature ([Signing, distribution and updates](#signing-distribution-and-updates)) |

The CLI bundle and the PSI worker file each hold the code of the workspace packages they use, so the tree has no copy of one and no link to one (measured on a staged runtime).
The links left in the production tree are npm's `.bin` links.
A Windows archive or installer does not keep them as links (advisory), so the packaging step copies their targets in place.

## What the engine ships per platform (measured)

The vendored engine tarball under `lib/` holds N-API prebuilds for:

- `win32-x64`
- `darwin-x64` and `darwin-arm64`
- `linux-x64` and `linux-arm64`, each in glibc and musl builds

It also holds WebAssembly builds for Node, the web and a worker, with the module embedded in the JavaScript.
There is no `win32-arm64` prebuild.
The MSI installs the Windows prebuild alone.

The MSI ships no Microsoft Visual C++ runtime file, and nothing in it needs one: `node.exe`, `alcove.exe` and, from engine version `2.0.6-alcove.7`, the addon each hold the runtime they use.
Earlier addons loaded `MSVCP140.dll`, `VCRUNTIME140.dll` and `VCRUNTIME140_1.dll`. On a Windows 11 desktop without those files, on 2026-12-26, the addon did not load and every exchange ran on WebAssembly.
The engine's build fails on an addon that names a runtime file ([THIRD_PARTY_CODE.md](../spec/THIRD_PARTY_CODE.md#the-vendored-openminedpsijs-addon)), and `native/windows/installer/load-engine.mjs` fails when the shipped `node.exe`, with the addon loaded, has taken one from the machine. `native_package.yaml` runs it on the tree and on the installed MSI.

The CLI loads the native addon where a prebuild resolves and falls back to WebAssembly where none does, and reports an addon that fails to load rather than dropping it (`apps/cli/src/psiBackend.ts`).
WebAssembly is "roughly an order of magnitude" slower ([THIRD_PARTY_CODE.md](../spec/THIRD_PARTY_CODE.md#the-vendored-openminedpsijs-addon)).

The Windows and macOS addons are built and load-tested by the engine's build workflow but not compared by its rebuild-from-source check; they rest on the provenance attestation alone ([THIRD_PARTY_CODE.md](../spec/THIRD_PARTY_CODE.md#the-vendored-openminedpsijs-addon)).
The default image ships the musl addon, which that check does compare.
A native Windows install therefore ships an addon with a weaker supply-chain check than the image's, and the native page says so.

## What already runs on Windows (measured)

- The nightly Platform Tests workflow runs the CLI's unit project on `windows-latest` (`.github/workflows/nightly_platform.yaml`). The run of 2026-12-21 passed.
- The CLI has Windows code: an owner-only writer and an over-permissive check through PowerShell and `icacls` (`packages/party-files/src/fileUtils.ts`), and a signing-identity default of `%LOCALAPPDATA%\alcove` (`packages/cli-contract/src/signingIdentityLocation.ts`).
- The web app renders a Task Scheduler line (`apps/web/src/psi/scheduleTemplates.ts`).

The CLI's integration, WebRTC and SFTP suites have never run on Windows.

## What a Windows 11 desktop showed (measured)

On 2026-12-26 the MSI was installed per machine on an x64 Windows 11 desktop, and used from an administrator's prompt, an ordinary account, and a second, low-privilege account made for the scheduled task.

- **Exchanges.** These completed: through a local shared folder, by hand and as a scheduled task; through an SMB share by its UNC path, where `doctor mount` passed too; over WebRTC with a partner on another computer, directly and through the relay, with no firewall prompt; and one run by the console.
- **The scheduled task.** The low-privilege account needed the right to log on as a batch job. Without it the task never started, with the last result `0x41303` and no error. It found `alcove` by the PATH.
- **The share's sign-in.** For an account with no sign-in to the share, `doctor mount` fails with `UNKNOWN`, a code that does not identify the cause.
- **Files.** An ordinary account cannot write to the installed program files. The low-privilege account could write to any folder under `C:\` whose access nobody had narrowed.
- **Application control.** `node.exe` has a valid signature; `alcove.exe` and the addon have none. AppLocker's default rules allow the two programs in the install folder, refuse them in a user's folder, and do not judge a `.node` file. Windows' example policy, `DefaultWindows`, in audit mode reported all three files as ones it would block. An enforced policy that denied the addon alone left exchanges working on WebAssembly.
- **The firewall.** Block rules for `node.exe` by program path limited its network to the hosts left out of them. They did not stop `doctor mount` on the share, since Windows itself talks to the file server.
- **Two accounts' consoles.** Each of two accounts on one desktop reached the other's console on loopback with no sign-in. Neither could read the other's per-user record.
- **A remembered folder on a disconnected drive.** The console used the default folder and said so, and used the remembered one at the first start after the drive was back. A start page already open when the drive was lost kept the list it had, while the job API answered that the folder was not readable. Refresh or a reload then shows "Could not read your working folder" (checked on Linux the same day, with the folder moved away). With a file server that did not answer it took 40 seconds to start, and the first start after the server answered again still did not find the folder.
- **Uninstalling** did not stop a console that was running.

On 2026-12-27 the MSI, with engine `2.0.6-alcove.7`, was installed per machine on two x64 computers on one local network, Windows 11 Pro and Windows Server 2025, neither with the Visual C++ runtime. The exchanges used small test files and 30 linkage keys. An SFTP exchange tried on 2026-12-26, through an SSH tunnel, had taken about 26 seconds a key against about 2 on a local folder, and was stopped at 10 minutes.

- **The engine.** The installed `node.exe` loaded the addon on both computers, and no runtime file was under the install folder. On Windows 11 the addon reproduced the known-answer vectors, and an exchange through a local folder ran on it, at 1.5 seconds a key (median) polling every 200 ms, 64 seconds in all.
- **SFTP.** Both parties ran on the Windows 11 computer, against the CLI's test SFTP server on the other, about 1 ms away. Polling every 200 ms a key took 2.0 seconds and the exchange 64; at the 5 second default, 30.1 seconds and 948. With delay added by a proxy, a key took 10.3 seconds at a round trip of about 54 ms and 24.9 at about 137 ms, and both runs were stopped before they finished. So a key takes about 150 to 170 round trips in series. That the tunnel's round trip explains 2026-12-26 is an inference: it was not recorded then.
- **A scheduled exchange through a network folder.** One party reached the share by its UNC path, and the other, on the computer holding it, by its local path, polling every 200 ms. `doctor mount` passed. The daily task made with [the CLI's command](../CLI.md#windows-task-scheduler), set to run whether or not the account is signed in, completed with `0x0` once the account had the batch-logon right. Without the right, `schtasks /Run` reported success, nothing ran, and the task kept its last run's time and `0x0`. A drive mapped with `/persistent:yes` was `Unavailable` at the account's next sign-in, and `doctor mount` on it failed with `ENOENT`. An administrator other than the task's maker was refused starting it; the cause was not looked into.
- **The console through a network folder.** A console run as the same account, with its working folder on the local drive, completed an exchange with the shared folder given by its UNC path, and one with a drive mapped in the console's own session. Both were driven through the job API, not the page.
- **The firewall.** Outbound connections were allowed by default on all three profiles. An allow rule for `node.exe` to the server's address and port did not stop it reaching another port. Three block rules by program path did: every other address, every other TCP port on the server, and UDP to the server ([the commands](../NATIVE_INSTALL.md#limit-what-alcove-can-reach-with-the-firewall)). Under them an SFTP exchange that named the server by host name completed, `node.exe` still reached the computer itself on loopback, and another program still reached the refused port.

Not measured:

- Windows on ARM;
- SFTP with OpenSSH or a commercial server, with a server that limits request rates, or with large files;
- the console's page for an exchange through a network folder, and a working folder on a network;
- the block rules with the console, with a relay, with a server with several or changing addresses, or where outbound connections are blocked by default, and whether their UDP and IPv6 blocks take effect.

## The packaging route

### Chosen: a pinned Node runtime and the image's tree, behind a signed launcher, in an installer

The install holds the image's `/app` tree, a pinned official Node runtime, and a small compiled `alcove.exe` launcher, delivered by an MSI installer.
The owner, 2026-12-21, took this route: "Ok, we can use your recommendation for now."

What the installer does:

- It installs per user by default, so no administrator is needed (advisory), and per machine when IT deploys it; one MSI offers both ([How the MSI is built](#how-the-msi-is-built)).
- It puts `alcove` on the PATH, so `alcove exchange` works in PowerShell and Command Prompt.
- It adds a Start-menu entry, "Alcove console", that starts the console on the remembered working folder and opens it in the default browser.
- It registers an uninstall entry. It changes nothing else on the system: no firewall rule, no service, no stored credential, no scheduled task.

What the launcher does, the native `docker-entrypoint.sh`:

- `alcove <args>` runs `<install>\node\node.exe --expose-gc <install>\app\apps\cli\dist\index.js <args>` with the image's heap ceiling in `NODE_OPTIONS`, and exits with its code.
- `alcove serve` runs the console server with `ALCOVE_NATIVE_LAUNCHER=1`. Its console window stays open while it runs, so the operator can see it is running and stop it. Where the start fails and the window opened for the launcher alone, as from the Start menu, the launcher keeps it open until Enter is pressed, so that the message can be read.
- `alcove --choose-folder <folder>` opens the folder dialog for the console's Change folder control ([The working folder](#the-working-folder)) and prints the path picked. The console alone runs it, so `alcove --help` does not list it.

What the console server does where that variable is set, and nowhere else (built, `apps/console/src/server/nativeStart.ts`; it is JavaScript, so Linux tests it):

- It chooses the working folder ([The working folder](#the-working-folder)) and sets the console profile.
- When port 3000 is in use it takes a free port. A port the operator set with `PORT` stays as set, and the server refuses to start when it is in use.
- It opens the browser at its address once it listens.
- It keeps a per-user record under the user's own `%LOCALAPPDATA%\alcove`: a file in `consoles` for each running console, with its folder and address, and `last-folder.json`, with the one remembered working folder. Each console writes only its own file, so two that start at once cannot undo each other's. A file of it that cannot be read or written does not stop the console or hide the others; the window names it.

The install layout, relative to the folder holding `alcove.exe`, which the launcher finds from its own path:

- `alcove.exe`, the launcher. Its folder is the one on the PATH.
- `node\node.exe`, the pinned runtime. It sits in a folder of its own so the PATH entry does not put Alcove's `node.exe` ahead of one the user installed.
- `app\`, the image's `/app` tree: `app\apps\cli\dist\index.js` for the CLI and `app\apps\console\dist\console-server\main.mjs` for the console server.

How the built launcher (item 1, `native/windows/launcher/alcove.c`) runs Node.js:

- It passes every argument on unchanged, quoting each by the rules the Microsoft C runtime splits a command line by, through the wide-character interfaces so a non-ASCII path or argument survives.
- It prepends the heap ceiling to any `NODE_OPTIONS` the caller set, as `docker-entrypoint.sh` does. A CLI unit test holds the two ceilings equal.
- It ignores Ctrl+C and Ctrl+Break, which reach Node.js through the shared console, and waits for Node.js to exit. It also waits when the console window closes, until Node.js exits or Windows ends the launcher ([measured on the runner](#how-the-console-starts-the-cli-child)).
- It puts Node.js in a job that ends it when the launcher ends, so a launcher ended from outside, by Task Scheduler for one, leaves no Node.js running.
- When it cannot start Node.js it names the path it tried and exits 70, as for any failure to find the install folder. The remedy follows the system error: reinstall Alcove when `node.exe` is missing or not an executable, ask the computer's administrator to allow that `node.exe` when access, an application-control policy or security software refused it, and run the command again, then reinstall, for any other error. It exits 64 for arguments too long for a Windows command line and 69, with a message to run the command again, when it is out of memory or cannot set `NODE_OPTIONS`, the codes `docs/WHEN_A_RUN_FAILS.md`, Exit codes, gives to invalid input and to availability failures.

How a start uses the record, as the owner chose on 2026-12-21 ("1"):

- A start on a folder with a running console opens that console in the browser.
- A start on another folder starts a second console on a free port.
- Change folder moves the running console to the new folder.
- A start never opens a console its record does not name, since on a shared host another user's console can listen on the same loopback ([The console's loopback API](#the-consoles-loopback-api-on-a-multi-user-windows-host)). A record can outlive its console, so a recorded console is opened only where what answers at its address states the id the record holds ([SERVER_JOB_API.md](../spec/SERVER_JOB_API.md#a-start-on-the-native-windows-install)).

All of it is built. Two starts on one folder at the same moment, before either listens, start two consoles.

The launcher is compiled, not a script:

- A `.cmd` file cannot hold an Authenticode signature and a `.ps1` file runs under the machine's script policy (advisory); application control in a managed shop may block either.
- The engine under `engine/` is already C++, so a launcher of about 200 lines in C adds no language to the repository. It is built on a `windows-latest` runner. Building it there is a probe in the first item.

Why this route:

- Every code path runs as it runs in the image: the console's respawn of the CLI with `process.execPath`, the worker file beside the bundle, and prebuild resolution relative to the installed package.
- Node's own `node.exe` keeps its upstream signature ([measured](#what-a-windows-11-desktop-showed-measured)), so only the launcher, the MSI and possibly the addon need ours.
- An MSI is the form winget, Intune and Group Policy deploy (advisory), which suits a shop whose IT installs software for its staff.

### How the Windows tree is assembled

The runtime is defined once, in `scripts/stage-runtime.mjs`, and each platform runs that definition on its own OS. The script holds the production install's inputs and arguments and the list of built files the runtime runs, as data. Given a checkout holding the builds and an output folder:

- It runs the production install in a scratch folder holding only the install's inputs, under the root `.npmrc`'s install-script policy.
- It copies the built files and the install's `node_modules` into the output folder, at the paths they have in the checkout. It leaves out npm's links to the CLI's workspace and to those its bundle inlines, and fails if `node_modules` lacks a package the bundle loads at run time.
- It keeps each other link in `node_modules` as written where links are relative symlinks. On Windows each link becomes a copy of its target's files instead. A link whose target the runtime does not hold fails the run.

The `Dockerfile` and `Dockerfile.fips` builder stages run it into `/runtime`, and their runtime stages copy that folder to `/app`. `scripts/dockerfile-freeze.test.mjs` holds the builder's install inputs equal to the script's, and `image_smoke.yaml` compares each built image's `/app` with the layout committed under `.github/image-app-layout/`.

`scripts/assemble-native-windows-tree.mjs` (item 2) runs it on the Windows runner into the tree's `app` folder, with the `node.exe` and npm of the verified Node.js zip the tree ships, removes the engine's prebuilds for other platforms, and adds the `NOTICE` files the images copy beside `/app`, `node.exe` and `alcove.exe`. The root `package.json` disallows ssh2's install script, so neither the tree nor the image holds ssh2's optional native add-on, and the job's smoke step and `image_smoke.yaml` fail when either does.

How `node.exe` is pinned:

- The image's tag names only the major, `node:26-alpine`, and its digest pins a Linux build. The Windows runtime is pinned on its own: an exact Node 26 release and the SHA-256 of that release's `win-x64` zip, both in `native/windows/node-runtime.json`.
- The release is the one `Dockerfile.fips` pins, and `scripts/native-node-runtime-pin.test.mjs` fails when the two differ. Which 26.x release the default image's digest holds was not read for this note, so the two can differ by patch release.
- The hash was taken from the release's `SHASUMS256.txt` on nodejs.org and matched against a download. The script downloads the zip from nodejs.org and refuses any other hash before writing or extracting it, and a unit test drives that refusal with a fake download.
- From the verified zip the script takes `node.exe` and the release's `LICENSE` into the tree's `node` folder, with Windows' own `tar.exe`.
- The version and the hash move together, by hand.

`native_package.yaml` builds the CLI and console bundles on Linux, as the `Dockerfile` does, since the console's build scripts set a variable in a form npm's Windows script shell does not run. The job "Assemble the native Windows tree and build its MSI" then builds `alcove.exe`, assembles the tree in a folder whose name holds a space, runs `alcove.exe --help`, loads the engine addon with the shipped `node.exe` and checks that no Visual C++ runtime file was loaded, builds the MSI, and uploads it as the artifact `alcove-windows-x64.msi`. No CLI command loads the addon without a partner, so the job loads it directly.

What the image has that the tree leaves out:

- `docker-entrypoint.sh`, whose dispatch `alcove.exe` does.
- `samba-client` and the rest of the Alpine userland ([doctor probe](#doctor-probe-without-smbclient)).
- The image's environment settings and its writable folders `/work` and `/run/alcove`, which the console items take over ([What the native install must do itself](#what-the-native-install-must-do-itself)).

The tree ships the image's `NOTICE` files unchanged, the OS-package lists among them, though they describe the images' Linux packages rather than anything in the tree.
`NOTICE` also credits the Microsoft code the linker puts into `alcove.exe` and the addon, and says that whoever passes them on must keep to Microsoft's terms, which linking the runtime does not remove. Part of that code is under the Windows SDK's terms and part under Visual Studio's.
In the project's own release, the notice is in `NOTICE`, which the installer carries, and on the install page, and the installer asks for no click. The owner chose this on 2026-12-27 from three options, after Python's example. It is the project's choice, not a legal conclusion.
The Windows SDK's terms also ask for the project's own copyright notice on its programs: `alcove.exe` and, from engine version `2.0.6-alcove.8`, the addon each show it in their version resource (`native/windows/launcher/alcove.rc` and `engine/private_set_intersection/napi/psi_native.rc`).
`native/windows/installer/smoke.ps1` fails on an install where either does not.

### How the MSI is built

`scripts/build-native-windows-msi.mjs` (item 5) builds the MSI on the Windows runner from the assembled tree, every file of it, with the definition `native/windows/installer/alcove.wxs`.

What the MSI does:

- **Scope.** `msiexec /i alcove-windows-x64.msi`, or a double click, installs for the current user into `%LOCALAPPDATA%\Programs\Alcove`. `msiexec /i alcove-windows-x64.msi ALLUSERS=1`, from an elevated prompt, installs for every user into `%ProgramFiles%\Alcove`. The MSI has no dialog that offers the choice: a double click shows Windows' own progress window. `/qn` makes either install silent.
- **PATH.** It adds the install folder to the end of the user's PATH or the machine's, by the scope. A terminal opened afterwards finds `alcove`.
- **Start menu.** It adds the entry "Alcove console", to the user's Start menu or to every user's, by the scope. The entry runs `alcove serve` in the install folder, which starts the console on the remembered working folder.
- **Uninstall.** It removes the files it installed, their folders, its PATH entry and its Start-menu entry. A file a person added to the install folder stays, and so does the folder then. It leaves `%LOCALAPPDATA%\alcove`, which holds the account's signing key, and every working folder.
- **Upgrade.** A newer MSI removes the earlier version in the same transaction, so a failed upgrade puts the earlier version back (advisory). An older MSI is refused with a message to uninstall the newer version first.
- **The version** is the CLI's without its prerelease suffix, which Windows Installer has no field for. Two MSIs that differ only in the suffix therefore have equal versions, and either replaces the other.
- **The launcher's version** is the MSI's: `build.ps1` asks `build-native-windows-msi.mjs` for it. Two such MSIs therefore hold launchers of equal version and different bytes, and Windows Installer by default leaves an installed file of equal version in place. The new launcher is still expected to be installed, because the earlier product is removed before any file is copied (advisory). The job's upgrade fails if the earlier launcher stays or none is left.

Windows Installer looks for an earlier version only in the scope it is installing for (advisory). A user who changes from one scope to the other uninstalls the first install, or has both.

How the builder is pinned:

- It is the WiX Toolset 5.0.2, by its exact version and the SHA-256 of its command-line tools' installer, in `native/windows/installer/wix-toolset.json`. The hash is the one the release's own metadata file states, matched against a download on 2026-12-24.
- The script checks the hash, then unpacks the tools into a scratch folder with `msiexec /a`, which installs nothing on the runner.
- WiX 5 is under the Microsoft Reciprocal License with no fee. From version 6 the project asks a maintenance fee of users who generate revenue with it, so the pin stays on 5 ([DEPENDENCY_PINS.md](../spec/DEPENDENCY_PINS.md#every-pins-update-route)). WiX 5.0.2 is the last release of version 5, from October 2024.

The probe, WiX on the runner: it works. On 2026-12-24 the pinned tools unpacked on `windows-latest` and built the MSI, 44 MB. Under the runner's elevated account, the per-user install landed in `%LOCALAPPDATA%\Programs\Alcove` with its uninstall entry under `HKEY_LOCAL_MACHINE`, and its uninstall left no folder, `PATH` entry or uninstall entry. On 2026-12-25, on Windows 11, a per-user install from an account that is not an administrator put its uninstall entry there too. The per-machine install in Program Files ran `alcove --help` and uninstalled cleanly. The job also upgrades over an earlier version and installs from an account that is not an administrator, and both work ([The CI job on the packaged artifact](#the-ci-job-on-the-packaged-artifact)).

The uninstall entry's place does not show the scope, so the job reads it from the product registration, which does.

Windows Installer does not take a path longer than 260 characters (advisory). The longest path in the production install's `node_modules` is 102 characters below the install folder, measured on Linux on 2026-12-24.

### Set aside

- **Bundled Node plus the app tree as a bare zip.** It is the chosen route without the installer. The CI job tested it until the MSI was built, but users get the installer: a zip puts nothing on the PATH and adds no Start-menu entry, so it falls short of the convenience target.
- **A Node single-executable application.** The CLI's Rollup build keeps the third-party dependencies external, apart from `INLINED_PACKAGES` (`scripts/lib/cliBundle.mjs`), so the addon's prebuilds resolve relative to the installed package (`apps/cli/rollup.config.mjs`). A single executable would still need the `.node` addon, the worker file and the console's client files on disk, so it becomes a folder anyway. In it, `process.execPath` is the application itself (advisory), so the console's `spawn(process.execPath, ["--expose-gc", <cli>, ...])` (`apps/console/src/jobs/cliDriver.ts`) needs rework. Injecting the application into `node.exe` voids Node's signature, so the whole runtime must be re-signed. Whether the current single-executable configuration accepts `execArgv` and an ESM entry is unverified. It costs more than the chosen route and gives nothing a user sees.
- **`npm install -g`.** `apps/cli` is `"private": true` and depends on `file:` packages (`apps/cli/package.json`), which would all have to be published. The console is not part of `apps/cli`, so the install would have no console. The user needs Node 26 already, and their install runs ssh2's install script under their own npm policy, not the repository's `allowScripts` ([THIRD_PARTY_CODE.md](../spec/THIRD_PARTY_CODE.md#the-install-script-policy-allowscripts)). It suits developers; an agency that finds running a container inconvenient finds installing and maintaining Node no easier.
- **Electron or Tauri.** A window gives nothing over the default browser at `127.0.0.1`. Electron's `process.execPath` starts Electron again, and the console's child environment forwards only nine variables (`sanitizedChildEnv`, `apps/console/src/jobs/cliDriver.ts`), so `ELECTRON_RUN_AS_NODE` would not reach the child. Tauri still needs a Node sidecar for the console server, which is the chosen route plus a window and a Rust toolchain. Either adds a browser engine to sign, update and support.
- **MSIX.** An app execution alias would give the double-click entry and the command in one package, with clean removal and updates through an `.appinstaller` file (advisory). At full trust it is no sandbox, so it adds packaging over an MSI without adding protection. AppContainer would restore a folder boundary but collides with CLI path arguments, SMB shares and the console's loopback server (advisory). An MSIX must be signed before it installs at all, and Store distribution needs a Partner Center account (advisory). It remains a possible later wrapper over the same tree if an agency's IT asks for MSIX.
- **A WSL distribution built from the image.** It keeps the Linux artifact and a boundary close to the container's: `/etc/wsl.conf` can turn off automount and interop and mount one folder (advisory). It is the least convenient route: it needs WSL2 enabled, which policy or VDI without nested virtualization often prevents, an administrator for the first install, and `wsl -d Alcove -- alcove ...` for every command (advisory). It is not offered ([Platforms and their order](#platforms-and-their-order)).

## Platforms and their order

The owner accepted this order on 2026-12-21 ("That sounds fine"):

1. **Windows x64, now.** The agencies asking run Windows. The `win32-x64` prebuild exists and the CLI's unit suite runs nightly there.
2. **Windows on ARM, tested, not built.** There is no `win32-arm64` prebuild. The x64 install may run under the system's x64 emulation and load the x64 addon (advisory); an arm64 runtime would run PSI in WebAssembly, roughly ten times slower. The release ships x64 only, item 12 tests it under emulation on a real host, and the native page states the result.
3. **macOS (arm64 and x64), when a Mac user without Docker asks.** The prebuilds exist and the CLI's unit suite runs nightly on macOS. A macOS install needs a Developer ID signature and Apple notarization of the runtime, the launcher and the addon (advisory), which needs an Apple Developer account. The console would also need the CLI's macOS extended-ACL strip (`stripExtendedAcls`, `packages/party-files/src/fileUtils.ts`) for anything it writes.
4. **No Linux build.** A Linux user already runs the container natively, so a native build adds little convenience.
5. **No WSL distribution** ([Set aside](#set-aside)).

## What the native install must do itself

Each place the container does work for the console or CLI, with its resolution.

### The console's credential scratch folder

- **Today (measured).** A pasted SFTP secret is written under `/run/alcove/sftp-credentials` (`apps/console/src/jobs/sftpScratch.ts`), relocatable with `JOB_SFTP_CREDENTIAL_DIR` ([SERVER_JOB_CONNECTIONS.md](../spec/SERVER_JOB_CONNECTIONS.md)). In the container, owner-only access is the modes `0700` and `0600`. On Windows a mode does not narrow the access list (advisory).
- **The folder (built).** On Windows the default is `%LOCALAPPDATA%\alcove\sftp-credentials`, outside any synced folder and outside the working folder ([The working folder](#the-working-folder) states what that rules out). The server works the path out itself, from the function that places the signing key (`windowsAccountFolder`, `packages/cli-contract/src/signingIdentityLocation.ts`), so the launcher sets nothing. `JOB_SFTP_CREDENTIAL_DIR` still overrides it.
- **The writer (built).** The console writes the secret in its own process with the CLI's owner-only writer, which sets a restricted access list on Windows (`writeFileOwnerOnly`, `packages/party-files/src/fileUtils.ts`). That writer is in a package the CLI and the console share, so there is one writer of secrets. A CLI command that takes the secret on standard input was set aside: it would add a command and a child process to run the same function.
- **Several consoles (built).** Each console of an account keeps its credentials in a subfolder of its own. A start and a stop remove each credential no `alcove.yaml` names, and nothing of another running console's, so one an `alcove.yaml` names is still there for a scheduled run ([SERVER_JOB_CONNECTIONS.md](../spec/SERVER_JOB_CONNECTIONS.md#keeping-a-pasted-credential)).
- **Run files (built).** The files the console writes for a run (`workdir.ts`), the `alcove.yaml` it writes for an invitation, and the invitation text and the pasted terms update it hands to the CLI are written the same way.
- **Not narrowed.** A folder keeps the access list it inherits; only the files are narrowed.

### How the console starts the CLI child

- **The spawn (measured on Linux).** The console runs `spawn(process.execPath, ["--expose-gc", ...argv])` with stdio `["ignore", "ignore", "pipe", "pipe"]`, reading the CLI's event stream on file descriptor 3, under a child environment of nine forwarded variables (`apps/console/src/jobs/cliDriver.ts`). Under the chosen route `process.execPath` is the bundled `node.exe`, and the server finds the CLI beside itself in the installed tree, so neither changes on Windows.
- **The child environment (built).** On Windows the console also forwards `LOCALAPPDATA`, `SYSTEMROOT`, `TEMP`, `TMP`, and `USERPROFILE`. The spec says what each is for ([SERVER_JOB_SUBPROCESS.md](../spec/SERVER_JOB_SUBPROCESS.md#shared-spawn-discipline)).
- **Stopping a run (built).** On Windows the console stops a CLI child by closing its standard input, which the CLI acts on as on Ctrl+C, only where the console set `ALCOVE_STOP_ON_STDIN_END` for it ([SERVER_JOB_SUBPROCESS.md](../spec/SERVER_JOB_SUBPROCESS.md#cancellation-escalation)). The abrupt kill follows after the same time limits. Three alternatives were set aside: a flag, which every subcommand would have to take and list in its help; Node's own message channel, whose close would stop the CLI under any Node program that starts it with one; and acting on every ended standard input, which is normal for a pipe or a scheduled task.
- **Stopping the server (built).** Node raises `SIGHUP` when the console window closes, so on Windows the server shuts down on that too. Each child is started with `windowsHide`, meant to give it a console of its own, so that Ctrl+C and the close reach the server alone. Windows ends the server within seconds of the close, so a run whose clean-up takes longer is cut off. Ctrl+Break still ends the server at once.
- **Measured on the runner, on 2026-12-24.** `scripts/packaged-console-smoke.mjs`, run in the job below on the installed copy, and on Linux against a staged runtime, where the console sends signals:
  - The event stream arrives on descriptor 3 through a Windows pipe.
  - A cancelled run removes its file from the shared folder, exits 130, and is reported as cancelled.
  - Ctrl+C stops the server with exit code 0, once its run has removed its file.
  - Node adds to a Windows child no variable beyond those the spec lists.
  - Closing the window stops the server, once its run has removed its file. The runner opened the console in Windows Terminal, whose window the script closed; a plain console window was not tried. In all runs so far the clean-up took under 2 seconds; one that takes longer than Windows allows was not tried.

### The working folder

- **Today.** The console works on one mounted working folder (`JOB_DATA_ROOT`), with optional separate input and shared-folder mounts ([CONSOLE.md](../CONSOLE.md)).
- **The constraint (measured).** At start the console refuses a credential scratch folder nested in the working folder in either direction ([SERVER_JOB_CONNECTIONS.md](../spec/SERVER_JOB_CONNECTIONS.md), Boot sweep and containment assertion). Every per-user location on Windows, `%LOCALAPPDATA%` and `%TEMP%` among them, is under `%USERPROFILE%` by default (advisory). So the working folder cannot be `%USERPROFILE%`, a drive root, or any other folder that contains `%LOCALAPPDATA%\alcove\sftp-credentials`.

The owner, 2026-12-21: "Presumably, a native app won't be locked into pre-set paths and will support changing them. We can start with a reasonable default and resume to wherever it was last used?"
So:

All of it is built. On 2026-12-25 the folder dialog opened in front of Microsoft Edge on a Windows 11 desktop, and the folder picked in it became the working folder.

- **The default.** The first start opens `%USERPROFILE%\Alcove`, created if missing. It does not contain `%LOCALAPPDATA%`, and `%LOCALAPPDATA%` does not contain it, so the console starts there. It is not under `Documents`, which many managed Windows hosts redirect to OneDrive (advisory).
- **The remembered folder.** The console remembers the one folder used last in its per-user record, and the Start-menu entry reopens it. It is one folder, not a list: the console works on one exchange at a time. A remembered folder that is gone, or on a disconnected drive, falls back to the default for that start and stays remembered. The console window and the page say so.
- **Change folder.** A control on the console's start page moves the console to another folder, which becomes the remembered one: its server restarts the job API there and keeps its address ([SERVER_JOB_API.md](../spec/SERVER_JOB_API.md#changing-the-working-folder)). A browser page cannot hand the server a folder's path, so the launcher opens the real Windows folder dialog on the desktop; a box to paste a path is the fallback. The Windows console test checks that the dialog does not open behind the browser window.
- **From a terminal.** `alcove serve` uses the current folder, except that from the home folder, a drive root, or a folder at or under the install folder or `%SystemRoot%` it uses the remembered folder. A terminal opens in `%USERPROFILE%` by default, and an administrator's in `%SystemRoot%\System32` (advisory); the Start-menu entry starts in the install folder. A `JOB_DATA_ROOT` the operator set is used in place of either.
- **A home folder chosen by hand** is refused by the server's existing start-up rule. Its message says plainly that Alcove keeps its own credential folder inside that folder, and to pick or make a folder for the exchange.
- **Input and shared folders.** A shared folder or input file is a path in the configuration, which the CLI reads directly. The decided console design leaves open how the container's fixed mount paths cover a separate input folder and split shared folders ([console-cli-view.md](console-cli-view.md#4-the-container-as-the-runtime)). A native install has no mounts, so that question does not arise for it: `alcove check` gives its verdict on any path.
- **The console's shared folder (built).** For a shared-folder exchange the console sets up, the shared folder is the working folder unless `JOB_RENDEZVOUS_DIR` names another. It is set in the environment before `alcove serve` starts, and the console reads it at its start.

### The signing identity's location

- **In the container (measured).** The image sets `ALCOVE_SIGNING_DIR=/run/signing`. With a folder mounted there the console's key is in it, and with none it is in the working folder, as for the CLI ([console-signing-identity-custody.md](console-signing-identity-custody.md)).
- **Resolution (built).** The owner chose on 2026-12-21 ("B") that the native console keeps the key in `%LOCALAPPDATA%\alcove`, the native CLI's own Windows default (`packages/cli-contract/src/signingIdentityLocation.ts`): one key per Windows account, which the operator can still point elsewhere.
  - Switching folders never makes a new key: every working folder signs with the account's one key.
  - The default key is never in a roaming or synced folder. `AppData\Local` is not copied to a roaming profile server (advisory), and it is outside `Documents` and any OneDrive redirection.
  - The launcher leaves `ALCOVE_SIGNING_DIR` unset, so the console and the CLI used alone, from a terminal or Task Scheduler, find the same key.
  - While the account's folder holds no key and the working folder holds `.alcove-signing-identity.json`, the console uses that file where it is ([SERVER_JOB_HANDOFF.md](../spec/SERVER_JOB_HANDOFF.md#where-the-identity-is-the-consoles-option)).
- **The container console** finds its key by the same rule, the CLI's, which gives the working folder where nothing is mounted at `/run/signing` ([console-signing-identity-custody.md](console-signing-identity-custody.md#amended-the-command-lines-rule-and-a-warning-in-place-of-the-refusal)). The console's page names the folder and file the key is in where that is not the working folder, and the native page states the difference in a sentence.

### Hand-off and graduation lines

- **Today.** On a native install the schedule step shows the `alcove` command and one Task Scheduler line for the working folder ([The lines on a native install](../spec/SERVER_JOB_HANDOFF.md#the-lines-on-a-native-install)). The container's step shows `docker run` lines naming the image registry and digest (`apps/console/src/jobs/consoleImage.ts`).
- **Commands and messages (built).** On a native install, the commands for a signing key and for applying a partner's changed terms are one PowerShell line each for the installed `alcove` (`apps/web/src/psi/oneOffCommand.ts`). The messages about a shared folder, a credential file and the signing folder name a folder and the setting that takes it, where the container's name a mount.
- **Failure remedies (built).** The remedies for a failed run have one wording for both installs, with the container's step qualified, as in "in a container, pull the latest image" (`apps/web/src/console/consoleFailureCause.ts`, `apps/web/src/psi/managed/managedFailureCopy.ts`). So the missing-folder remedy for a run of the operator's own file says "Create the folder (in a container, mount it)".
- **Resolution.** On a native install, graduation is the same command in the same folder: `alcove exchange ...`, and a Task Scheduler line that runs it with the working folder as its start folder. No container path is translated to a host path. A scheduled task should name a shared folder by UNC path, since mapped drives are not present for it (advisory). Remedy copy that names a mount names the folder instead.
- The console learns it is native from the variable the launcher sets, `ALCOVE_NATIVE_LAUNCHER`, and only then reports its working folder. The page picks the lines by that report.
- The CLI's own messages already qualify their Docker advice ("with docker, add -it", `apps/cli/src/failureRemedy.ts`), so they read correctly natively.

### The console's loopback API on a multi-user Windows host

- **Today (measured).** The job API has no authentication and must be reachable only from the operator's own machine ([CONSOLE.md](../CONSOLE.md#reachable-only-where-you-publish-it)). It refuses a request whose `Host` header is not a loopback name, which stops DNS rebinding ([SERVER_JOB_API.md](../spec/SERVER_JOB_API.md)).
- **What changes natively.** On a Remote Desktop host or shared VDI, every signed-in user shares the loopback interface, so another user can reach the console, which runs with the operator's file access ([measured](#what-a-windows-11-desktop-showed-measured) with two accounts on one desktop). In the container, Docker Desktop is rarely present on such hosts (advisory).
- **Resolution.** No token, as in the container. The owner, 2026-12-21, on a per-start token: "That sounds over built and unasked for". The native page says plainly that on a shared Remote Desktop or virtual-desktop machine, other signed-in users can reach the console, so it is for a machine only the operator uses.

### `doctor probe` without smbclient

- **Today (measured).** `doctor probe` checks a shared folder over SMB with `smbclient` from the image and nothing mounted; its first check is that `smbclient` is available (`apps/cli/src/doctor/probe.ts`). `doctor mount` runs the rendezvous operations over a path with Node's file system calls (`apps/cli/src/doctor/mount.ts`).
- **Resolution.** On Windows the system reaches the share itself, so `doctor mount` on the UNC path is the native check. `doctor probe` keeps its `smbclient` check, and on a native install its message names `doctor mount`. Both `doctor mount` and a shared-folder exchange work over the Windows redirector ([measured](#what-a-windows-11-desktop-showed-measured)).

## The documentation posture

### Container first, everywhere

Every install instruction names the container image first, as the recommended default.
The native install appears after it, for a Windows computer with no container engine, with a link to its page.
That covers the README, [RUNNING_THE_CONTAINER.md](../RUNNING_THE_CONTAINER.md), [CLI.md](../CLI.md) and [CONSOLE.md](../CONSOLE.md).

### The native page

The overview page, [NATIVE_INSTALL.md](../NATIVE_INSTALL.md), says that the project does not audit the native install, for lack of resources, and that a security team should harden the container image instead.
While the installer is unsigned it calls it a preview and says that Windows will warn.
It states plainly what the native install gives up:

- **Confinement to mounted folders.** The CLI and the console can read and write everything the operator's account can.
- **The network namespace.** There is no `--network none` and no allowlist of the container's own; outbound access is whatever the host allows.
- **Read-only program files.** A per-user install puts Alcove's code where the operator's account can change it.
- **A machine of its own.** On a shared Remote Desktop or virtual-desktop machine, other signed-in users can reach the console, so it is for a machine only the operator uses.
- **The `-fips` variant.** The native install embeds no validated cryptographic module, as the default image does not.
- **`doctor probe` and the image's supply-chain checks.** It ships the Windows addon, which the engine's rebuild check does not compare. How a user checks the installer itself is in [VERIFYING_A_RELEASE.md](../VERIFYING_A_RELEASE.md#windows-installer).

It also states that the native console keeps the signing key in `%LOCALAPPDATA%\alcove` where the container console keeps it in the working folder, that a key already in the working folder is used while the account's folder has none, and that Windows on ARM is untested, until item 12 tests it.

The page takes an optional hardening recipe once all of it has been measured on a real Windows host:

- install per machine, so program files are read-only to the operator;
- run the console and the scheduled task as a dedicated low-privilege account;
- grant that account NTFS access to the one working folder and the shared folder, and narrow the access of any other folder it must not reach;
- add Windows Defender Firewall outbound block rules by program path for the installed `node.exe`, covering every address and port but the SFTP server's. An allow rule restricts nothing while the default outbound action is Allow. Such rules do not govern a shared folder.

Measured in part ([What a Windows 11 desktop showed](#what-a-windows-11-desktop-showed-measured)):

- The install and the dedicated account were measured with a shared folder on the same computer and with a network folder.
- The grant does not limit the account by itself: it could still write to folders under `C:\` whose access nobody had narrowed.
- The block rules were measured with one SFTP server. The relay, IPv6 and UDP were not.

The page gives the block rules, for an SFTP server, and not the rest of the recipe.

### Existing docs that change

- [COMPLIANCE_CRYPTOGRAPHY.md](../COMPLIANCE_CRYPTOGRAPHY.md): the plan table's "A native Windows artifact" row and the FIPS answers say that the native install has no validated module. The row's FIPS deferral and its triggers are unchanged. SI-7 and Release integrity in [COMPLIANCE_CONTROLS.md](../COMPLIANCE_CONTROLS.md), and the inventory's "Release signatures and build provenance" row, name the installer's build provenance attestation and say that it has no signature; item 15 changes that when it signs.
- [RELEASES.md](../RELEASES.md): the artifact table and the jobs that make the installer.
- [VERIFYING_A_RELEASE.md](../VERIFYING_A_RELEASE.md): how to verify it.
- [SECURITY_DESIGN.md](../SECURITY_DESIGN.md): the console's trust boundary on a native install, including that other users of a shared host can reach it.
- [THIRD_PARTY_CODE.md](../spec/THIRD_PARTY_CODE.md) and [DEPENDENCY_PINS.md](../spec/DEPENDENCY_PINS.md): the shipped Windows addon and the pinned Node runtime.
- [DESIGN.md](../DESIGN.md), Architecture, and the opening of [CONSOLE.md](../CONSOLE.md), which call the CLI containerized.
- `CHANGELOG.md`: an entry under Unreleased, as a new capability ([CONTRIBUTING.md](../../CONTRIBUTING.md#changelog)). It calls the installer a preview, as do the pointers to the page.

### The product wording

The owner, 2026-12-21, on whom the install is for: "It's not to agencies that can't run the container. It's more that they find it inconvenient to do so."
He ratified the wording below ("Sounds good."), and item 4 applied it.
The first quote's clause on the native install was changed later, at his request: it says that the install is not audited, for lack of resources, and does not suggest that it is hazardous.

`CLAUDE.md`, Applications, the CLI bullet, from "**Command line application** (`apps/cli`, containerized): conducts ..." to:

> **Command line application** (`apps/cli`): conducts SFTP, synced-folder (filedrop), and WebRTC exchanges. It ships as a container image, the recommended default and the one security teams can harden, and as a native install for agencies that find containers inconvenient, which gives up the container's confinement and is unaudited for lack of resources (`docs/NATIVE_INSTALL.md`).

`CLAUDE.md`, Applications, the console bullet:

- "a local, single-owner PROTOTYPING GUI for the containerized CLI" becomes "a local, single-owner PROTOTYPING GUI for the CLI, in the container or the native install";
- "It operates on one mounted working directory" becomes "It operates on one working directory: a mount in the container, or the folder the operator picks in the native install";
- "the plain CLI plus cron/scheduler" is unchanged.

What the console drives, in place of "The console drives the process in the container, which is the thing that can be locked down":

> The console drives the CLI process: in the container by default, which is the thing that can be locked down, or in the native install, where the operator's account is the only bound and the documentation says so.

### How the double-click entry differs from the host launchers

The host launchers, `Start-Alcove.ps1` and `start-alcove.sh`, have been removed.
The owner, 2026-12-19, verbatim: "I guess what I don't understand is why we bridged the gap from helping users run in the recommended way (docker invocations where they can see what is happening and know how their data will be accessed), to just running it for them." and "Just running random powershell or command scripts will likely be treated with justified skepticism."

The native entry is not a launcher revived:

- The launchers were scripts downloaded beside the image that ran Docker on the user's behalf: they chose mounts, prompted for share passwords and made network-share volumes.
- The native entry is part of the Alcove program, installed by a signed installer that the agency's IT reviews and approves as it does any software.
- It starts only Alcove's own console, in a window the operator sees, and changes nothing else on the system: no volume, firewall rule, stored credential or scheduled task.
- The trust question becomes the ordinary one for installed software, whether to trust this signed program, rather than what a script will do.

## Signing, distribution and updates

### Steps that need an owner account or a host

- **Code signing.** An Authenticode identity for the launcher and the MSI, by a route not yet chosen ([The code-signing route](#the-code-signing-route)). Its credential becomes a release secret, or a federated identity the release workflow assumes. A new certificate builds SmartScreen reputation over time, so early downloads may warn (advisory).
- **The addon's signature.** Whether the packaging job also signs the shipped `.node` addon, which changes its bytes from the attested tarball's, is not decided. How application control treats the unsigned addon is [measured](#what-a-windows-11-desktop-showed-measured). The first signed release (item 15) ships it as attested.
- **winget.** A pull request to the winget package repository per release, from an account the owner holds (advisory).
- **MSIX or the Microsoft Store.** Not in this plan. It needs a Partner Center account if taken later.
- **Apple notarization.** Only once macOS is taken up: an Apple Developer account and notarization per release.
- **A real Windows host.** For what [the desktop runs](#what-a-windows-11-desktop-showed-measured) did not measure. `windows-latest` cannot stand in for these.

### How a user verifies and updates

- **Verify.** The release attaches the MSI with a build provenance attestation, which a user checks with the command in [VERIFYING_A_RELEASE.md](../VERIFYING_A_RELEASE.md#windows-installer). Once item 15 is built it also has an Authenticode signature, which Windows shows in the installer's prompt and `Get-AuthenticodeSignature` prints.
- **Update.** There is no `docker pull` of a signed digest. A user or their IT runs `winget upgrade` or installs the newer MSI over the old one. The install does not update itself.

## The CI job on the packaged artifact

A workflow of its own, `native_package.yaml`, with a job named "Packaged exchange (Windows)", on `windows-latest`.
It covers all three channels the CLI conducts, as the owner chose on 2026-12-21 ("Option 1"), as far as a runner can stand in.
It:

- installs the MSI silently for the current user, finds `alcove` by the PATH entry the MSI wrote, and runs `alcove check` for each party of each exchange;
- loads the engine addon with the installed `node.exe`, and checks that no Visual C++ runtime file was loaded, since an exchange falls back to WebAssembly without the addon;
- checks that the installed addon, run by the installed `node.exe`, reproduces the committed known-answer vectors (`packages/testkit/vectors/verify-native-wire-vectors.mjs`);
- runs a two-party shared-folder exchange between two installed `alcove` processes on `test_data/`;
- runs a two-party SFTP exchange between two installed `alcove` processes through an SFTP server the job starts on the runner, the in-process one the CLI's integration tests use (`apps/cli/test/sftpServer/inProcessServer.ts`);
- runs a two-party WebRTC exchange between two installed `alcove` processes through a coordination server it starts from `packages/peerjs-broker`, with no relay;
- uninstalls the MSI, and fails when the install folder, the PATH entry, the Start-menu entry, the product registration or the uninstall entry is left;
- installs it per machine, runs `alcove --help` and uninstalls it, with the same checks;
- starts `alcove serve` with its folders set through the `JOB_` variables, runs one party of a shared-folder exchange through the job API, cancels it, and stops the server with a run waiting, by Ctrl+C and by closing its window ([How the console starts the CLI child](#how-the-console-starts-the-cli-child) says what that measured). It also pastes an SFTP password, and checks its file's access list and when it is removed. It has the console make its signing key, and checks that the key is in the account's folder and readable by that account alone, and that a key left in the working folder is used where it is while the account's folder has none. It has the console create an invitation in a folder that passes read access on, and checks that the `alcove.yaml` and the key file are that account's alone;
- starts `alcove serve` with no folder or port set: with port 3000 taken, a second time on the same folder, on another folder, from the home folder, the install folder and `System32` with the remembered folder there, and from the home folder with it gone. A stand-in for the browser records the address (`native/windows/launcher/record-browser.mjs`), so the runner does not show that a browser opens;
- completes a shared-folder exchange between a console-started run and a terminal `alcove`: the terminal party invites, and the console accepts the pasted invitation and runs the exchange through the job API. Both results are compared with the same ten records as below;
- moves the console to another folder by a pasted path, through the request the page's paste box makes. It checks that the console works in the new folder, that a path that is not a full one, one with no folder, and one that holds the console's credential folder are refused with the folder unchanged, and that the next start uses the new folder;
- runs the two lines the console shows on Windows for making a signing key and for applying a partner's changed terms, in Windows PowerShell and in PowerShell 7 (`scripts/packaged-console-lines-smoke.mjs`). It takes each line from the page's code, with a space in the secrets folder's path, the key's file name, the signer's name and the working folder's path. It checks that `alcove` reads the key back with that name and the fingerprint the line printed, and that the terms' line changed `alcove.yaml`;
- runs `alcove signing fingerprint` and `alcove doctor probe`, and checks that they start Windows' own programs by their full paths (`native/windows/installer/program-paths-smoke.ps1`);
- installs the MSI as a new local account without administrator rights, runs `alcove --version` as it, and uninstalls it;
- installs the MSI over an earlier version and uninstalls it.

All of it is built, and has run on the Windows runner.
`native/windows/installer/smoke.ps1` does each install and uninstall with its checks, under a time limit, and prints the lines of the `msiexec` log that name the cause when one fails.

The install without administrator rights, `native/windows/installer/standard-account-smoke.ps1`:

- The runner's own account is an administrator, so the script makes a local account in the Users group, with a password it generates and does not print, and starts itself again as that account.
- That process fails when its token names the Administrators group, or when its integrity level is not medium, which an elevated process's is not.
- Beside the checks `smoke.ps1` makes, nothing may be in `%ProgramFiles%\Alcove` or on the machine's PATH.
- The runner is Windows Server, which may refuse a standard account's install where the `DisableMSI` policy is not set (advisory). On 2026-12-25 the runner had it not set. The script prints the policy and sets it to 0, which allows the install, as desktop Windows does. The check therefore does not show what a server with the policy unset does.
- A failure names its part: making the account, starting a process as it, the install, `alcove --version`, or the uninstall.

The install over an earlier version, `native/windows/installer/upgrade-smoke.ps1`:

- The earlier version is the installed MSI's own files, with version 0.0.1 in the CLI's manifest, bytes added to the end of `alcove.exe`, which leave its file version as it was, and one file more, built into an MSI of version 0.0.1 without compression, which saves time. It therefore has the same `node.exe` and packages as the current one, and does not show an upgrade between two releases that differ in them.
- `alcove --version` prints 0.0.1 before the upgrade and the current version after it, and Apps has one entry, with the current version.
- The upgraded install has the same list of files as a clean one and the same `alcove.exe`, byte for byte, which has the MSI's version. PATH has the folder once.
- A file in `%LOCALAPPDATA%\alcove` and one in a working folder are unchanged after the upgrade and after the uninstall.

`scripts/packaged-exchange-smoke.mjs` drives the three exchanges. In each, one party invites and the other accepts, each fills in its connection, and the matched rows in both result files are compared with the ten records the two `test_data/` files share.
The parties run in folders outside the checkout, and the SFTP and coordination servers run from the checkout, on loopback.

What has been measured, on 2026-12-24, in the dev container (Linux) on a runtime `scripts/stage-runtime.mjs` staged outside the checkout:

- All three exchanges complete with the ten expected pairs in both results, on `test_data/` as committed and with the CRLF line endings Git for Windows gives it. The two runs took 44 and 58 seconds for the shared folder, 47 and 48 for SFTP, and 14 each for WebRTC.
- The two WebRTC parties connect on one machine without a relay or a STUN server.

On 2026-12-25, for the exchange between the console and a terminal `alcove` and for the folder change:

- In the same container, on a runtime staged the same way, the exchange completes with the ten expected pairs in both results, in 60 seconds, and the folder change passes in 1 second. The console ran with `ALCOVE_NATIVE_LAUNCHER` set, as the launcher sets it.
- On GitHub's `windows-latest` runner, from the per-user install, the exchange completes with the same pairs in 48 seconds and the folder change passes in 2 seconds.

The same day, on the same runner, for the installer:

- The install without administrator rights ran as an account at medium integrity. It installed, printed the version and uninstalled, in 60 seconds with the making of the account.
- The install over version 0.0.1 left one entry in Apps, the current version running, 3,698 files as in a clean install, and the user's files unchanged, and the uninstall left them unchanged too. It took 90 seconds, and building the earlier version took 11.
- The whole job took about 9 minutes.

On 2026-12-24, on GitHub's `windows-latest` runner, from the per-user install, with `alcove` found by `PATH`:

- All three exchanges complete with the ten expected pairs in both results. The shared folder took 45 seconds, SFTP 45, and WebRTC 18, and the whole job took about 4 minutes.
- The two WebRTC parties connect on the runner without a relay.

A runner does not show whether a desktop asks about the firewall. The servers listen on loopback only, but each WebRTC party opens UDP ports on the machine's own addresses, for which a Windows 11 desktop showed no firewall prompt ([measured](#what-a-windows-11-desktop-showed-measured)).

What a runner cannot stand in for goes to the real-host items: an SFTP server off the machine, WebRTC through the host's own network and the relay, and the folder dialog, which needs a desktop and a browser window (advisory).

When it runs, as the owner chose on 2026-12-21 ("Releases shouldn't contain issues that would prevent the installer from working, but we don't need to test the thing all the time."):

- It gates attaching the installer to a release: the release calls the whole workflow on the tag's commit, and attaches the MSI only when its SHA-256 is the one the job reports ([RELEASES.md](../RELEASES.md#the-windows-installer)). It does not gate the container images.
- It runs nightly, and on pull requests that change the packaging (the launcher, the installer definition, the packaging workflow and its scripts), not on other pull requests. A pull request that changes only the dependencies the tree installs runs the assembly job without the exchanges.
- The nightly run tests `main`, since the workflow also has a pull-request trigger and `scripts/check-checkout-ref-override.mjs` lets no such workflow check out another branch. A manual dispatch on `staging` tests `staging`.
- It is not a required check on pull requests into `staging`, in line with the nightly Windows leg, which is not a required check (the header of `.github/workflows/nightly_platform.yaml`).

## Sequencing

- There is no CLI-only native release. The owner, 2026-12-21: "it's not really worth much to potential users unless it has parity since they've been suffering through Docker". The installer is published only once the console runs natively.
- The CLI items come first in the build order, since the console items wait on the console's rebuild as a view over the CLI ([console-cli-view.md](console-cli-view.md)). That rebuild shrinks the console code to port: it removes the folder substitution, path conversion and console-side reads that assume mounts. The native console items wait on its steps 1 and 2.
- Publication, meaning release attachment and the native install page, depends on the console items. Signing follows it, and winget follows signing.

## The build split

Sizes are estimates of changed lines.

| # | Item | Size | Depends on |
| --- | --- | --- | --- |
| 1 | Build the native launcher: `alcove.exe` in C, the entrypoint's dispatch and heap ceiling, built on `windows-latest`, with a test holding its heap ceiling equal to the image's. Probe: building it on the runner. Built: the source, its build script and its smoke test are in `native/windows/launcher/`, and `native_launcher.yaml` builds it with the runner's Visual Studio C compiler and runs the smoke test against the runner's own `node.exe` and stub bundles, on pull requests that change the launcher or the workflow. Ctrl+C is not driven on the runner | 300-500 | none |
| 2 | Assemble the native Windows tree: the image's production tree with its links copied, the pinned `node.exe` by SHA-256, the launcher, as a zip workflow artifact. Built: `scripts/assemble-native-windows-tree.mjs` assembles it around the runtime `scripts/stage-runtime.mjs` stages, the script the image's builder stages run, and the job "Assemble the native Windows tree and build its MSI" in `native_package.yaml` runs `alcove.exe --help` and loads the engine addon from it, on pull requests that change the packaging or what the staging reads. `node.exe` and its license come from the release zip pinned by its exact version and SHA-256 in `native/windows/node-runtime.json` ([How the Windows tree is assembled](#how-the-windows-tree-is-assembled)) | 300-600 | 1 |
| 3 | Add the packaged-exchange job: install the zip, `alcove check`, and two-party shared-folder, SFTP and WebRTC exchanges from the installed copy, with the SFTP server and coordination server the job needs; nightly and on packaging changes. Built: the job "Packaged exchange (Windows)" in `native_package.yaml`, which installs the artifact and runs `scripts/packaged-exchange-smoke.mjs` on the installed `alcove`. Measured on Linux and on the Windows runner ([The CI job on the packaged artifact](#the-ci-job-on-the-packaged-artifact)) | 500-900 | 2 |
| 4 | Apply the ratified product wording, and point `doctor probe` at `doctor mount` on a native install. Built | 150-250 | none |
| 5 | Build the MSI: per-user default with per-machine option, PATH entry, uninstall; the job installs the MSI silently. Probe: WiX on the runner. Built: `native/windows/installer/` holds the definition, the WiX pin and the install test, `scripts/build-native-windows-msi.mjs` builds the MSI, and "Packaged exchange (Windows)" installs it in both scopes ([How the MSI is built](#how-the-msi-is-built)). The probe: WiX builds the MSI on the runner, and it installs and uninstalls there in both scopes | 400-700 | 2, 3 |
| 6 | Run the console natively, part 1: secrets written with a restricted access list in a folder of the account's own, the Windows child environment, a stop request the CLI acts on, the signing key in `%LOCALAPPDATA%\alcove`; in the launcher, the default and remembered working folder with its fallback, the terminal's home-folder and drive-root rule, port handling and the per-user console record; the server's plain refusal of a home folder; the "Alcove console" Start-menu entry in the MSI. Built: the child environment and the stop request, with the server's shutdown on a closed window ([How the console starts the CLI child](#how-the-console-starts-the-cli-child)), the secrets ([The console's credential scratch folder](#the-consoles-credential-scratch-folder)), the signing key in `%LOCALAPPDATA%\alcove` ([The signing identity's location](#the-signing-identitys-location)), the working folder, the port, the browser and the record, in the console server rather than the launcher ([The packaging route](#the-packaging-route), [The working folder](#the-working-folder)), and the Start-menu entry ([How the MSI is built](#how-the-msi-is-built)) | 600-1000 | console-cli-view steps 1-2, 1, 5 |
| 7 | Run the console natively, part 2: the Change folder control, the launcher's Windows folder dialog, the paste-a-path fallback, and the restart that moves the running console. Built, and the dialog seen on a Windows desktop on 2026-12-25 | 300-500 | 6 |
| 8 | Run the console natively, part 3: native hand-off and graduation lines (`alcove exchange` and Task Scheduler), remedy copy naming folders, not mounts. Built: the receipts card's commands for the key in the account's folder, and its remedies; the schedule step's command and Task Scheduler line; the command for applying a partner's changed terms; the messages about a shared folder, a credential file and the signing folder. The failure remedies have one wording for both installs, with the container's step qualified | 400-800 | 6 |
| 9 | Add the console to the packaged-exchange job: `alcove serve`, the job API, one console-started exchange, a second console, Change folder by pasted path. Built, in `scripts/packaged-console-smoke.mjs`; what it covers and its timings are in [The CI job on the packaged artifact](#the-ci-job-on-the-packaged-artifact). Installing over an earlier version and without administrator rights, in `native/windows/installer/`, are built and have run on Windows | 300-500 | 3, 7 |
| 10 | Publish: the release attaches the MSI, unsigned and called a preview, with an attestation, gated on the packaged-exchange job. Built: three jobs in `release.yaml` ([RELEASES.md](../RELEASES.md#the-windows-installer)). No release has run them yet | 300-600 | 5, 8, 9 |
| 11 | Write the native install page and change the existing docs ([The documentation posture](#the-documentation-posture)), with the changelog entry. Built. What the page says about updating by winget is added with item 13 | 400-800 | 10 |
| 12 | Measure the CLI install on a real Windows host: the hardening recipe's install and account steps for a scheduled `alcove exchange`, SMB through the redirector with `doctor mount`, application control on the addon, the x64 install on Windows on ARM, an SFTP exchange with a server off the machine and a WebRTC exchange through the host's network and the relay; record the results and correct the native page. Measured on 2026-12-26 and 2026-12-27, and the page corrected, except for Windows on ARM ([What a Windows 11 desktop showed](#what-a-windows-11-desktop-showed-measured)) | 200-400 | 10, 11 |
| 13 | Submit to winget per release, as a release-checklist step. Put off by the owner on 2026-12-27 until the installer is signed | 150-300 | 15, owner's account |
| 14 | Measure the console on a real Windows host: the console under the hardening recipe, the multi-user loopback check, the per-user console record, and a remembered folder on a disconnected drive; record the results and correct the native page. Measured on 2026-12-26 and 2026-12-27, and the page corrected, except for the console under the recipe's firewall rules ([What a Windows 11 desktop showed](#what-a-windows-11-desktop-showed-measured)) | 150-300 | 7, 12 |
| 15 | Sign: choose the code-signing route, and put an Authenticode signature on the launcher and the MSI | 150-300 | 10, owner's signing arrangement |

Items 1 to 5 build and test the CLI install, and items 6 to 9 add the console.
Items 10, 11 and 13 publish it, after the console items; items 12 and 14 measure it on a real host.
Item 15 signs it. The owner ruled on 2026-12-25 that 0.9.0 does not wait for a signature and 1.0.0 does.
A macOS build, if taken, is a separate split after item 14.

## The code-signing route

This is the one decision still open.
The owner, 2026-12-21: "Don't pick now." The choice waits on the owner's arrangement for the project, and item 15 makes it when it starts.
The routes, none picked, and no university IT account assumed:

- **Microsoft's Trusted Signing,** possibly as an individual developer (advisory).
- **A code-signing certificate held in a certificate authority's cloud key service.**
- **A certificate on a hardware token.** Each signed release then needs the machine the token is in.

## Limits

No signing tool or Node single-executable build was driven for this note. What was run on GitHub's Windows runner or a Windows desktop is dated where it is stated.
Every advisory claim above is a reasoned expectation; the probes are in items 1, 3, 5, 9, 12 and 14.
