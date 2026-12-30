# Development container

A plain Node 26 container in which an agent (or a developer) can run the whole
Alcove workflow -- build, unit tests, lint, typecheck, the web dev server, and
both SFTP integration backends -- with no Docker inside it. It runs as the
non-root `node` user behind an egress firewall, so Claude can run prompt-free
with its writes confined to the container.

There are two configurations. This document describes the default one
throughout; the [infrastructure profile](#infrastructure-profile) at the end is
the same container plus the tooling and the wider hostname allowlist that AWS,
Cloudflare, Let's Encrypt, and remote-host work need. Everything below applies
to both unless it says otherwise.

## What is inside

- **Node 26** (`node:26-bookworm`), matching the shipped runtime and CI.
- **OpenSSH server and client** plus the baked-in `/run/sshd` directory, so the
  native `sshd` SFTP test backend (`ALCOVE_SFTP_BACKEND=native`) spawns without
  root. The in-process backend (the default) needs nothing extra. The hardened
  native profiles (`ALCOVE_SFTP_NATIVE_PROFILE`) run too, except `chroot`, which
  needs a root `sshd` the unprivileged container does not provide -- its runner
  skips cleanly (exit 0) here rather than failing.
- **git**, the **GitHub CLI**, and the build toolchain for native npm modules.
- **The Chromium build the web app's browser suites launch**, with the shared
  libraries it needs, baked into the image at `/ms-playwright`
  (`PLAYWRIGHT_BROWSERS_PATH`) from the playwright version `package-lock.json`
  pins. See [Playwright and the baked browser](#playwright-and-the-baked-browser).
- **The PSI engine's build toolchain**: CMake, bazelisk (installed as `bazel`), a
  Java runtime, clang-format 20, and the emsdk toolchain archive, so `engine/`
  builds and tests in the container. See
  [Building the engine](#building-the-engine).
- An **egress firewall** (`init-firewall.sh`) and a loopback CONNECT proxy
  (`init-egress-proxy.sh`), both applied on start; every `ssh` connection goes
  through the proxy.
- A **per-container SSH key for the lab hosts**
  ([Lab hosts over SSH](#lab-hosts-over-ssh)).

## Security model

Four layers, so prompt-free operation inside is safe:

1. **The container is the wall.** The only host filesystem a session can reach is
   the bind-mounted workspace (read-write), plus the named `node_modules`,
   Claude-config, and lab-key volumes; everything else it writes lives in the
   ephemeral container layer and is discarded on rebuild (the named volumes
   persist). This
   boundary -- not the deny-list below -- is what actually confines writes and
   secret reads.
2. **Egress firewall** (`init-firewall.sh`, run via passwordless sudo on start):
   default-deny outbound (IPv4 and IPv6, failing closed if it cannot build the
   full ruleset), allowing only the hosts a real `npm ci` trace showed (the npm
   registry and `nodejs.org`), GitHub (its published IP ranges, plus the
   `productionresultssa*.blob.core.windows.net` storage shards -- resolved by
   enumeration at start, since GitHub publishes no ranges for them -- that the
   API redirects Actions log bodies and run artifacts to), the Anthropic API and
   login, and the VS Code extension CDN. Telemetry and updater hosts are absent:
   the container sets `DISABLE_TELEMETRY`, `DISABLE_ERROR_REPORTING` and
   `DISABLE_AUTOUPDATER`, so Claude makes no such calls. The broader
   `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` is not used because it also turns
   off [Remote Control](#remote-control-and-phone-notifications). The script is
   safe to re-run by hand: it flushes and rebuilds the ruleset from scratch each
   time, resetting the chain policies as it goes.
3. **A hostname-gated second lane** (`init-egress-proxy.sh`, run via the same
   sudo grant immediately after the firewall): a `tinyproxy` HTTP CONNECT proxy
   on `127.0.0.1:8888`, default-deny, admitting a destination by HOSTNAME and
   reaching it only on port 443 or 22. One `iptables` rule connects it to the
   firewall -- TCP egress to those two ports is accepted for packets owned by
   the `tinyproxy` uid, ahead of the IP-allowlist match and the catch-all
   REJECT -- so nothing else in the container gains an inch. It fails closed:
   an unparseable pattern, a proxy that will not start, or a probe that does not
   answer as expected removes both the proxy and the rule and exits non-zero,
   leaving egress exactly what `init-firewall.sh` left it.

   The default profile's allowlist is `.devcontainer/egress-allowlist`: the
   GitHub names (`github.com`, `api.github.com`, `codeload.github.com`,
   `*.githubusercontent.com`), two Playwright hosts, `cdn.playwright.dev` and
   `playwright.download.prss.microsoft.com`, and the two hosts Bazel fetches
   the engine's build from ([Building the engine](#building-the-engine)). The
   Playwright hosts are kept for
   Playwright's own version and metadata requests
   (`npx playwright install --dry-run`, the CLI's update check). They are
   admitted by name rather than by address because both are Azure Front Door
   names that answer a different edge per lookup, so an address resolved once
   at container start misses on most later requests. The browser download
   itself redirects to `storage.googleapis.com`, which neither lane admits, so
   the image bakes the browser
   ([Playwright and the baked browser](#playwright-and-the-baked-browser)).

   Both profiles send every `ssh` connection through the lane, by an
   `ssh_config` drop-in (`.devcontainer/ssh_config`, `ProxyCommand nc -X
   connect`), because `ssh` opens a socket the firewall would otherwise
   reject; `localhost` and the Docker host are exempt. That is why the
   default list names GitHub: `ssh git@github.com` works through the lane. The
   start-up check fails if the lane refuses GitHub on port 22, and warns
   without failing if GitHub's `sshd` does not answer. A push does not use it:
   git in the container reaches GitHub over HTTPS ([Using it](#using-it)). Both
   profiles set the
   proxy variables globally and exempt the hosts the IP allowlist admits
   through `NO_PROXY`, so those go direct as before and only a destination
   neither lane admitted before takes the proxy
   ([The two lanes](#the-two-lanes-and-which-one-a-request-takes)). The
   [infrastructure profile](#infrastructure-profile) runs the same lane with a
   much wider allowlist.
4. **Command deny-list and a protected-branch push hook** (`.claude/settings.json`,
   checked in): guardrails that hold even with prompts disabled. Through Claude's
   Read/Edit/Write tools the deny-list blocks reads and writes of SSH private keys
   (`~/.ssh`, and the lab key at `/home/node/.ssh` whatever `HOME` is) and `.env`
   files and writes to `/etc`; a checked-in `PreToolUse` hook
   (`.claude/hooks/block-protected-push.mjs`) blocks a direct `git push` to
   `staging` or `main`. Both deny rules and PreToolUse hooks are enforced in every
   permission mode, including bypass. These are a floor against the common paths,
   not an airtight wall: an arbitrary shell command (`cp`, `tar`, a script) can
   still touch the denied files, and the push hook is best-effort -- it catches a
   direct or accidental push but is bypassable by shell indirection (`sh -c`,
   `eval`, a subshell, `git -c`), so it is fast local feedback, not a security
   boundary. The authoritative wall for `staging`/`main` is GitHub branch
   protection (server-side, no bypass actors); layer 1 -- the container boundary --
   is the real protection for the filesystem. Note this file is checked in, so the
   same rules also apply to Claude sessions run against this repo *on the host*,
   where there is no container wall behind them. It also carries an allow-list --
   which spares a session prompts it would otherwise answer by hand, and never
   overrides a deny -- and the command-sandbox rules that go with it.

`post-create.sh` applies `claude-settings.json`, the tracked template beside it,
to the container's *user* settings: `permissions.defaultMode: bypassPermissions`
so sessions inside start prompt-free, the session model (`opus`) and its
per-model effort, the editor and TUI preferences, phone notifications over Remote
Control ([below](#remote-control-and-phone-notifications)), the statusline command
pointing at `/workspace/.claude/statusline.mjs` on the bind-mounted workspace,
and `cleanupPeriodDays: 60`, which keeps session transcripts past Claude Code's
30-day default so a retro that runs late still has its window. None of this
touches the host's own Claude configuration. The auto-compact window in effect
is the `autoCompactWindow` in `.claude/settings.json`, not a template setting.
The template holds defaults, merged in by `scripts/merge-claude-settings.mjs`: a
setting changed inside the container (`/model`, `/effort`, `/config`) persists
when the container is re-created against the same
`~/.claude` volume, and a setting never changed follows the template. The
template as last applied is stored on the volume as
`.settings-template-applied.json`, which is how the two are told apart. A
volume with no such file (an older volume, or one where it was deleted) gets
the template written whole once. A setting kept from the container is named in
the post-create log (`post-create: kept container settings: model`); to return
one to the template default, set it back to the template value. Four keys are
the exception: `permissions`, `hooks`, `disableAllHooks` and `env` are reset to
the template on every create, whatever the container held, and a key the
template lacks is removed. The post-create log names each one it reset
(`post-create: reset container settings to the template: permissions`). A
lasting change to these four goes through a pull request to
`claude-settings.json`. The
`modelSettings` entry is keyed by a model id, so it stops applying when the
`opus` alias moves to a newer model. An unparsable settings file is renamed
aside with a `.unreadable` suffix and replaced by the template. The volume is
per-`${devcontainerId}`. `post-create.sh` also pre-seeds Claude Code's interactive
first-run state -- the onboarding and per-workspace trust prompts, which are
session state and are filled in rather than replaced -- and sets the VS Code
extension's own bypass mode in `devcontainer.json` (the extension does not honor
the CLI's `defaultMode`), so interactive sessions, terminal or extension, start
prompt-free as well. Headless `claude -p` skips these gates either way.

### What it does not protect against

Accepted residuals -- the same posture as the reference Claude Code container. The
firewall and container boundary are guardrails against reaching arbitrary hosts or
the host filesystem, not an airtight seal:

- **Allowlisted hosts are reachable by name on shared infrastructure.** The
  firewall matches destination IPs, so a host sharing a CDN edge with an
  allowlisted name (the npm registry and `nodejs.org` sit on Cloudflare; GitHub
  Pages/`raw`/the API are allowlisted wholesale) can be reached by sending a
  different SNI/Host to that IP. GitHub in particular is a usable exfiltration
  channel via `git`/`gh` whenever a token is present.
- **Actions log storage widens that to shared Azure clusters.** The
  `productionresultssa*` addresses are storage-cluster VIPs rather than addresses
  of GitHub's own, and many shards share one, so unrelated storage accounts --
  including ones an attacker creates -- sit on the same IPs and become reachable
  by the same different-Host trick. Same class as the GitHub channel above, and
  accepted for the same reason: reading a failed job's log is worth it.
- **The Playwright hosts are reachable off the proxy lane as well.**
  `cdn.playwright.dev` and `playwright.download.prss.microsoft.com` have no
  ipset entry of their own, but they are Azure Front Door names, and an edge
  address either of them answers with can also be one that
  `update.code.visualstudio.com` or `marketplace.visualstudio.com` resolved to
  at start -- and those addresses are in the ipset. A direct connection to a
  Playwright host therefore succeeds some of the time. That is the shared-CDN
  bullet above rather than anything the lane does; what the lane buys is
  requests to them that work on every lookup instead of the lucky ones.
- **A provided token grants real GitHub write access.** When `GH_TOKEN` is set in
  `.env` (see Prerequisites), the container can push feature branches and open
  PRs. The push hook refuses `staging`/`main` and branch protection rejects them
  server-side, but any other branch is writable, and -- as the bullet above notes --
  `git`/`gh` over an allowlisted GitHub IP is then a usable exfiltration channel.
  Scope the token narrowly (a fine-grained PAT limited to this repo, contents +
  pull-requests write) so a leak cannot reach other repos. With no token, push/PR
  are unauthenticated and fail.
- **Several channels reach the host, and the container's boundary does not
  close them.** VS Code forwards the host's `ssh-agent` into a container it
  attaches to (`SSH_AUTH_SOCK` names a socket under `/tmp`), so a key in that
  agent is usable from inside. It also installs a git credential helper in
  the container's git config that answers from the host's stored git
  credentials, and Dev Containers relays Docker registry credentials from the
  host. Keep keys and credentials you would not hand a session out of the
  host's agent and credential stores before attaching.
- **A `/login` credential is broader than the setup token.** It is stored in the
  `~/.claude` volume, where anything running in the container can read it, and it
  is not limited to inference as `CLAUDE_CODE_OAUTH_TOKEN` is. With Remote Control
  connected, anyone signed in to that Claude account can also steer a session that
  runs without permission prompts. Log out of a container you are retiring
  (`/logout`), and end a lost device's access from the Claude account settings.
- **The push hook is not a security boundary.** It blocks direct or accidental
  pushes to `staging`/`main`, but a wrapped command (`sh -c`, `eval`, a subshell,
  `git -c remote.origin.push=...`) bypasses it, and it does not gate `gh` API
  writes (`gh pr merge`, `gh api`) at all. GitHub branch protection enforces
  `staging`/`main` server-side across every path -- that is the wall; the hook is
  fast local feedback for an unattended agent, nothing more.
- **DNS egress is permitted** to the container's resolver -- a low-bandwidth
  exfiltration channel an IP allowlist cannot close.
- **A write into the workspace is a write to the host repo.** The workspace bind is
  read-write, so a planted `.git/hooks/*` or edited file persists on the host and
  can run there later. Treat what runs inside as you would any code in the repo.

Closing the bullets above that turn on a shared address -- the CDN edges, the
Actions storage clusters, the Playwright hosts -- would need every destination
admitted by name. The proxy lane does admit by hostname, so a host sharing a CDN
edge with a name on ITS allowlist is not reachable through it by sending a
different SNI. It narrows none of those bullets: the IP allowlist is unchanged,
and every host that allowlist admits is still reached directly and by address.
The [infrastructure profile](#infrastructure-profile) below widens the lane's
allowlist considerably and carries residuals of its own, listed with it.

### Lab hosts over SSH

A container can hold a standing SSH identity for the owner's lab: a Linux
benchmark box, two Windows test VMs, and the Proxmox host that starts and stops
them. Their names and addresses are in `.env`, never in this repository.

The identity:

- Ed25519, no passphrase, made by `post-create.sh` when a container is first
  created, at `/home/node/.ssh/alcove-lab_ed25519`.
- Kept in the container's own volume, `alcove-lab-ssh-${devcontainerId}`,
  mounted at `/home/node/.ssh`, and never copied out. Each volume has its own
  key, so the default and infrastructure profiles of one folder hold two.
  `.claude/settings.json` denies Claude's Read and Edit tools on the directory;
  as with `.env`, a shell command still reads it.
- The Linux box: account `alcove-agent`, passwordless sudo.
- Each Windows VM: account `alcove-agent`, in Administrators. Its key is in that
  account's own `authorized_keys`, never the shared
  `administrators_authorized_keys`, which authorizes as any administrator.
- The Proxmox host: root, under a forced command that answers only `start`,
  `stop` and `status` for those three guests, with `restrict` (no shell, no
  forwarding). One group runs at a time: the Linux box, or the two VMs.
- No expiry: the access is standing. To rotate, delete the key from the volume,
  rebuild, and replace the container's line on the list.

`.devcontainer/ssh_config` offers this key, and only this key, to every
`*.internal` host, as `alcove-agent` unless another user is named. A host's
key is recorded on first contact; a rebuilt guest is refused until
`ssh-keygen -R <name>.internal`.

Granting, once per container:

1. On the host, `ssh-add -l` lists no key that a lab host trusts (below).
2. On macOS, Docker Desktop is allowed under System Settings > Privacy &
   Security > Local Network. Without it, Docker refuses every connection to a
   lab address, and the proxy answers `500 Unable to connect`.
3. `.env` names each host under `.internal` with its address:
   `ALCOVE_EGRESS_EXTRA_HOSTS=<name>.internal=<address>,...`. The container
   pins each name to its address, since the lab's names do not resolve through
   DNS, and the settings above apply only to `*.internal`.
4. Copy the container's key line from its creation log, or with
   `docker exec <container> cat /home/node/.ssh/alcove-lab_ed25519.pub`, onto
   the lab's list, which lives with the lab's configuration outside this
   repository, and run that list's push command.

Lab SSH is never a route around the egress allowlist: do not use any lab host
to reach what the allowlist refuses. The Linux bench box is for timing runs
only; the Windows test VMs and the Proxmox host have their own uses (Windows
testing; starting and stopping the guests).

The procedure touches the lab hosts only: no hosted instance, the relay, the
SFTP demo host, or any AWS- or Cloudflare-hosted machine.

Using it: `cat /etc/alcove-egress-proxy/filter` lists the names.

```sh
ssh root@<proxmox>.internal status bench   # or: status win
ssh root@<proxmox>.internal start bench    # or: start win
ssh <name>.internal                         # as alcove-agent
ssh root@<proxmox>.internal stop bench
```

The Windows `stop win` waits up to 30 minutes per VM and never forces; run it
in the background with a `timeout`. The Windows VMs' login shell is
PowerShell: join commands with `;`.

Revoking: delete the container's line from the list (every line, to revoke all
containers) and run the push command. A retry then fails with
`Permission denied (publickey)`. Retiring a container: delete its volumes and
its line.

What it does not protect against:

- A compromised session reaches each lab host with the identity's privileges:
  root on the Linux box, Administrator on the Windows VMs, and power over all
  three. What it leaves on a guest can outlast revocation: rebuild or roll back
  a guest you suspect.
- From a lab host it reaches what that host reaches -- the home network and the
  internet -- outside this container's egress controls.
- It holds no credential for a hosted instance, the relay, or the owner's
  accounts, with exceptions the owner controls: VS Code forwards the host's
  `ssh-agent` into a container it attaches to (`SSH_AUTH_SOCK` names a socket
  under `/tmp`), so any key in that agent that a lab host trusts is usable from
  the container. Keep such keys out of the agent. The Security model lists the other
  channels to the host in its [What it does not protect
  against](#what-it-does-not-protect-against) section.
- Each listed host is reachable on ports 22 and 443. The Proxmox host's `sshd`
  is a login target for any other credential; it accepts keys only.
- In either profile, anything running as `node` can re-run the proxy script
  through `sudo` with its own `ALCOVE_EGRESS_EXTRA_HOSTS`, admitting any name
  and pinning it in `/etc/hosts`. The list is operator convenience, not a
  boundary.
- A Windows VM that is off when a line is removed drops the key when it next
  starts, within about 25 seconds of starting.

## Prerequisites

- Docker on the host (Docker Desktop on macOS).
- Git identity: set it once in the checkout's own git config, on the host or
  inside (`git config --local user.name/.email`), if you need to commit.
  `.git/config` is in the bind-mounted workspace, so the setting outlasts a rebuild
  and applies in every worktree. The host `~/.gitconfig` does not reach the
  container: VS Code's Dev Containers extension skips its copy when the container
  already has a `~/.gitconfig`, and `post-create.sh` writes one first. An identity
  set with `--global` inside the container is lost at the next rebuild. Run the
  command yourself rather than asking a session to: agents are blocked from setting
  a git identity, so that a commit's author is always the one git resolves from
  config.
- Push/PR credentials (optional): to let a session push and open PRs from inside,
  copy `.env.example` to `.env` at the repository root and set `GH_TOKEN` to a
  GitHub PAT. The container loads `.env` via docker `--env-file` (`devcontainer.json`
  `runArgs`) and `post-create.sh` runs `gh auth setup-git`, so `git push` and
  `gh pr create` authenticate with no prompt. A checkout's `.git/config` can
  carry an SSH `pushurl`, and a container is not meant to hold a GitHub SSH key,
  so `post-create.sh` also has git reach `git@github.com:` and
  `ssh://git@github.com/` URLs over HTTPS. It writes those rewrites to the
  container's `~/.gitconfig`, not to `.git/config`, which the host shares. Use a
  fine-grained PAT
  scoped to this repo (contents + pull-requests write); add the organization
  Projects (read and write) permission as well if the session uses the
  `.claude/scripts` board tooling, since those hit the org's GitHub Projects
  v2 API, which the repository contents/pull-requests scopes do not cover.
  `.env` is gitignored.
  `--env-file` is **literal**: write `GH_TOKEN=<value>` unquoted, with no `export`,
  and with no inline `# comment` -- quotes, an `export` prefix, and a trailing
  comment all become part of the token value (a corrupted token then fails only
  later, at push time). `GITHUB_TOKEN` is accepted as an alternative name. With no
  `.env` (an empty one is created automatically so the container always starts),
  push/PR stay unauthenticated.
- Claude credentials: run `/login` once in each container. The login is kept in
  that container's own `~/.claude` volume (per-`${devcontainerId}`), so it survives
  a rebuild. When the browser cannot return to the container after sign-in, paste
  the code it shows into the terminal. This is the login
  [Remote Control](#remote-control-and-phone-notifications) needs.
- Claude setup token (optional, instead of `/login`, and without Remote Control):
  to share one login across several containers, run `claude setup-token` on the host and add
  the resulting `CLAUDE_CODE_OAUTH_TOKEN=<token>` to `.env` at the repository root
  -- the same gitignored file and `--env-file` path as `GH_TOKEN` above, with the
  same literal rules (unquoted, no `export`, no inline `# comment`). Claude then
  authenticates with no per-container login. The token is inference-scoped and
  draws on your Claude subscription (Pro/Max/Team/Enterprise) rather than per-token
  API billing. Set only this credential, not `ANTHROPIC_API_KEY`: Claude Code's
  auth precedence lets an API key silently override an OAuth token when both are
  present, so setting both invites a surprise-billing footgun. The token also takes
  precedence over a saved `/login`, so remove it from `.env` and re-create the
  container to go back to one. No firewall change is needed:
  the token authenticates against `api.anthropic.com`, already on the egress
  allowlist (`init-firewall.sh`). It is readable by anything running inside the
  container -- the same posture as `GH_TOKEN` -- so use a dedicated token and
  rotate or revoke it through your Claude account if it may be exposed.
- Lab hosts (optional): set `ALCOVE_EGRESS_EXTRA_HOSTS=<name>.internal=<address>,...`
  in `.env`, under the same literal rules (unquoted, no `export`, no inline
  `# comment`), and grant the container's key:
  [Lab hosts over SSH](#lab-hosts-over-ssh).

## Using it

Open the repository in an editor with dev-container support and reopen in the
container, or use the `devcontainer` CLI. On first creation `post-create.sh` runs
`npm ci` into an isolated `node_modules` volume (kept separate from the
bind-mounted host tree so Linux-built native modules do not collide with the
host's macOS build), and checks that the image holds the Chromium build the
installed playwright expects (a stale image is reported under a banner, and
creation still completes). This runs *before* the egress
firewall and the proxy lane (both start steps), so the initial install has full
network access; they constrain subsequent sessions.

Inside the container:

```sh
npm run test                       # unit tests (library, cli, web)
npm run lint
npm run typecheck
npm run test:integration -w apps/cli                          # in-process SFTP
ALCOVE_SFTP_BACKEND=native npm run test:integration -w apps/cli   # native sshd
npm run test:integration:webrtc -w apps/cli                   # loopback WebRTC transport
npm run dev                        # web dev server on localhost:3000, with the signaling broker
```

With a `GH_TOKEN` set in `.env` (see Prerequisites) a session can push feature
branches and open PRs from inside; pushes to `staging`/`main` are refused by the
push hook and by GitHub branch protection. A push goes over HTTPS, also where
the checkout's `origin` push URL is SSH:

```sh
git -C <tree> push origin <branch>:<branch>
```

With no token, push/PR are unauthenticated and fail.

### Remote Control and phone notifications

Type `/remote-control` in a session to connect it to Claude Code's
[Remote Control](https://code.claude.com/docs/en/remote-control). It can then be
followed and steered from claude.ai/code or the Claude phone app, and can send
notifications to the phone. The settings template leaves Remote Control off at
startup (`remoteControlAtStartup`) and turns on both notification settings, which
take effect while it is connected: `agentPushNotifEnabled` (a notification the
session decides to send) and `inputNeededNotifEnabled` (a permission prompt or
question is waiting). When an orchestration session sends one is set in
`.claude/commands/orchestrate.md`, Pings.

Setup, once per container:

1. Remove `CLAUDE_CODE_OAUTH_TOKEN` from `.env` and re-create the container. A setup
   token cannot open a Remote Control session.
2. Run `/login` in the container and sign in to the Claude account the phone app uses.
3. Restart `claude`, type `/remote-control`, then check in `/config` that **Push when Claude decides** and
   **Push when actions required** are on. The second follows a value saved to the
   Claude account: if it already shows on and nothing arrives, turn it off and on.

Limits:

- A notification is skipped while you are typing in the session's terminal, and it
  is not sent again later.
- Remote Control needs Claude Code 2.1.283 or later while `DISABLE_TELEMETRY` is set,
  and is unavailable with that variable when the account requires Trusted Devices.
  The image caches the Claude Code install and the updater is off, so an older image
  keeps its version: check `claude --version`, and if it is older, run Dev Containers:
  Rebuild Container Without Cache.
- To connect every session in a container at startup, turn on **Enable Remote Control
  for all sessions** in its `/config`; the choice persists across re-creation.

## Playwright and the baked browser

The image build installs Chromium, its headless shell and FFmpeg with
`npx playwright-core@<version> install --with-deps chromium`, where `<version>`
is the playwright-core version `package-lock.json` pins, read by
`scripts/check-playwright-browser.mjs --pinned-version` in a build stage of its
own. That is why both profiles build from the repository root rather than from
`.devcontainer/`. The browsers land in `/ms-playwright`, owned by root and
readable by everyone, and `PLAYWRIGHT_BROWSERS_PATH` points the suites there.
Nothing in the running container downloads a browser.

**Frictions:**

- **A playwright bump that moves the Chromium revision needs an image rebuild**
  (Dev Containers: Rebuild Container). Until then `post-create.sh` and the
  check below name the missing build, and the browser suites fail with
  Playwright's "Executable doesn't exist" error, whose advice to run
  `npx playwright install` does not work here: the firewall refuses the
  download and `/ms-playwright` is not writable. A merged playwright bump
  reaches every developer's container this way at once.
- **Any change to the pinned version re-downloads the browser on the next
  rebuild**, even one that leaves the Chromium revision where it was, since the
  version is what the image layer is keyed on.
- **The image is about 680 MB larger** on linux-arm64: Chromium 401 MB, the
  headless shell 276 MB, FFmpeg 4 MB, not counting the shared libraries, which
  the image installs either way.
- **The build context is the repository root**, so the root `.dockerignore`,
  written for the product image, also applies to this build.

To check the installed build against the lockfile's playwright:

```sh
node scripts/check-playwright-browser.mjs   # one line; exit 1 names the missing build
npx playwright --version                    # the playwright the lockfile installed
npx playwright install --dry-run chromium   # the build revisions it expects, and where
ls /ms-playwright                           # the build revisions the image holds
```

`post-create.sh` runs the first command last. A container created from a stale
image prints that one line under a "REBUILD THE DEV CONTAINER" banner, and the
browser suites report the stale image again when they run. Creation still
completes, so the egress firewall and proxy still start.

## Building the engine

`engine/`, the PSI engine, builds and tests in the container: the C++ core
tests, the clang-format lint, and the JavaScript package on both backends, with
the commands `.github/workflows/psi_engine.yaml` runs
([`CONTRIBUTING.md`](../CONTRIBUTING.md#building)). Two kinds of thing make that
work, because apt runs over plain HTTP and neither egress lane admits port 80,
so nothing can be installed in a started container.

CI builds and tests the engine with CMake, and builds the tarball it releases with
Bazel, so the container carries both.

**In the image**:

- **CMake** (`cmake`), whatever version Debian bookworm carries (3.25.1), which is
  the oldest `engine/CMakeLists.txt` accepts.
- **bazelisk 1.28.1**, installed as `bazel` and as `bazelisk` in
  `/usr/local/bin`, from the GitHub release, its sha256 pinned in the
  Dockerfile. It runs the Bazel release `engine/.bazelversion` names.
  `engine/package.json` also installs its own bazelisk, which `npm run clean`
  calls.
- **A Java runtime** (`default-jre-headless`): the WebAssembly link runs the
  closure compiler's Java build on linux-arm64.
- **clang-format 20**, the major CI's lint runs. Debian bookworm carries only 14,
  which formats differently, so it comes from the `llvm-toolchain-bookworm-20`
  branch of `apt.llvm.org`, whose archive key the build checks against a pinned
  fingerprint. The package version within the major is whatever the branch
  serves. Run it as `clang-format-20`.
- **The emsdk toolchain archive** (4.0.10), the one tarball the WebAssembly
  build fetches, downloaded at image build time with its sha256 pinned in the
  Dockerfile and placed in `/usr/local/share/alcove-bazel-distdir`. The system
  rc `/etc/bazel.bazelrc` (`.devcontainer/bazel.bazelrc`) names that directory
  as Bazel's `--distdir`, which Bazel reads ahead of `engine/.bazelrc`, so CI
  and the engine's files are unchanged. Bazel takes the archive by the URL's
  file name and checks it against the sha256 the emsdk module declares, so the
  build fetches nothing for it. The CMake build finds the same archive through a
  link in `/usr/local/share/alcove-engine-tools`, the folder `ENGINE_TOOLS` names:
  `engine/tools/fetch-toolchain.sh` checks the archive against its own pinned
  sha256 and unpacks it there on the first WebAssembly build.

**On the egress lane.** Bazel fetches module metadata, its own release, source
archives and the emsdk toolchain. GitHub, the npm registry and `nodejs.org`
answer on the IP allowlist, direct. The CMake build fetches its sources from GitHub
and the npm registry alone. `ziglang.org`, which `fetch-toolchain.sh zig` downloads
from, is not admitted, so the Linux prebuilds' compiler is CI's. For Bazel, two
hosts need the proxy lane, and are on
`.devcontainer/egress-allowlist`:

| Host | What Bazel fetches from it |
| --- | --- |
| `bcr.bazel.build` | The Bazel Central Registry's module metadata |
| `releases.bazel.build` | The Bazel release bazelisk runs |

The emsdk toolchain's address is `storage.googleapis.com/webassembly/...`, and
that host is not admitted, directly or through the lane. The lane admits a
destination by the hostname of the tunnel a client asks for, and inside the
tunnel a client can name any bucket, so any Cloud Storage name admits every
bucket. The image bakes the archive instead, as it does the Playwright browser.

**How Bazel and bazelisk reach the lane.** Both profiles set `HTTPS_PROXY` and
its siblings in `containerEnv`, with `NO_PROXY` naming every host the IP
allowlist admits ([The two lanes](#the-two-lanes-and-which-one-a-request-takes)).
The variables are the choice because they reach every client in one place: the
bazelisk the npm scripts spawn from `node_modules/.bin` (a wrapper on `PATH`
would not stand ahead of it), the Bazel it starts, and `git` and `npm`, which
keep going direct to the hosts on `NO_PROXY`. Bazel's own settings would reach
only Bazel.

Frictions:

- **The first build is long and large.** On linux-arm64 in a container capped at
  four CPUs and 10 GB, with `--jobs=4`, the cold C++ tests took about 5 minutes,
  the WebAssembly build 10, and the native addon 5 with Bazel. An earlier
  measurement of the same build put peak memory at 3.6 to 5.2 GB. With CMake at
  four jobs, the native addon and the C++ tests took about 2 minutes and the
  first WebAssembly build, which unpacks Emscripten and builds its system
  libraries, 6 and a half.
- **Bazel's caches live in the container's own layer** (`~/.cache`), so a
  rebuilt container fetches and compiles again.
- **`engine/node_modules` is in the bind-mounted workspace**, so an `npm ci`
  there writes Linux-built modules into the host's tree. Only the repository
  root's `node_modules` has a volume.
- **A pull request that moves the engine's emsdk version needs an image
  rebuild.** The baked archive serves one emsdk version, so the Dockerfile's
  `EMSDK_VERSION`, `EMSDK_COMMIT`, `EMSDK_RELEASE_HASH` and two sha256 values move
  in the same pull request, from that version's entry in `bazel/revisions.bzl` at
  the emsdk commit `engine/MODULE.bazel` pins, as do the values in
  `engine/tools/fetch-toolchain.sh`. `scripts/emsdk-pin.test.mjs` fails until they
  agree. Until the container is rebuilt, a
  WebAssembly build fails at the firewall when it tries to fetch the new
  archive from `storage.googleapis.com`.
- **A WebAssembly or native build that fetches a new host fails** at the lane's
  403 until the host is on the allowlist and the image is rebuilt, the same as
  any other host.

## Infrastructure profile

A second configuration, `.devcontainer/infra/devcontainer.json`, for the work
the default profile cannot do at all: AWS, Cloudflare, Let's Encrypt, a remote
Docker daemon over SSH, and the standards and literature sites. Today that work
is handed to the host, where there is no container wall at all -- this profile
is the alternative to that.

It is the same image, the same egress firewall, and the same proxy lane, with
the same mounts plus one, and it adds:

- **The AWS CLI v2**, at a pinned version, from the official installer archive.
  The two architecture digests in the Dockerfile were taken from archives whose
  detached signatures verified against the AWS CLI Team key
  `FB5D B77F D5C1 18B8 0511  ADA8 A631 0ACC 4672 475C`; the build re-checks the
  digest. AWS publishes no checksum file, so re-verify a version bump the same
  way rather than pasting a digest from the download. A bump arrives as a
  Dependabot pull request moving the `aws-cli` stage of
  `scripts/tool-versions/Dockerfile`, which fails `scripts/tool-versions.test.mjs`
  until the same pull request sets `AWSCLI_VERSION`. The two digests move by
  hand in that pull request, each re-verified as above.
- **The Docker CLIENT only** (`docker-ce-cli`, from Docker's signed apt
  repository), for `docker -H ssh://user@host` against a remote daemon.
- **A much wider allowlist on the proxy lane** the default profile already
  runs.

### Choosing it

The Dev Containers specification reads any `.devcontainer/<name>/devcontainer.json`
as a configuration of its own, so VS Code's "Reopen in Container" offers a
picker once there is more than one: choose `<folder>-infra`. With the bare
`devcontainer` CLI, name it:

```sh
devcontainer up --workspace-folder . --config .devcontainer/infra/devcontainer.json
```

Nothing about the default profile changes by adding it; a session that never
picks it sees the container it saw before.

### Why a second lane rather than a wider allowlist

`init-firewall.sh` matches destination IPs, and an IP allowlist cannot express
AWS: EC2 in us-west-2 alone publishes 169 prefixes, all shared-tenant, so
admitting them admits every other AWS customer's instance. A hostname allowlist
can: `ec2.us-west-2.amazonaws.com` is one name, and
`ec2-1-2-3-4.us-west-2.compute.amazonaws.com` is a different one.

So the firewall is left exactly as it is, and the proxy is added beside it -- in
both profiles, for the same reason the default profile's Playwright hosts take
it: a name is the thing being admitted, and the address behind it need not hold
still. The `iptables` rule joining the two is described in layer 3 of the
[security model](#security-model) above.

### The two lanes, and which one a request takes

Both profiles set `HTTP_PROXY` and `HTTPS_PROXY` (and the lowercase pair) to the
lane, and `NO_PROXY` names loopback and the hosts the IP allowlist already
admits (`github.com` and its subdomains, `*.githubusercontent.com`,
`registry.npmjs.org`, `nodejs.org`, `api.anthropic.com`, `claude.ai`,
`console.anthropic.com`, `platform.claude.com`). Those go direct; only a NEW destination takes the
proxy. The default profile also lists `.visualstudio.com` and
`.blob.core.windows.net`, the editor's hosts and the Actions log storage the
firewall admits by address, so a session reading a failed job's log keeps going
direct. Each host is listed in both the
bare (`github.com`) and the dotted (`.github.com`) form, because the clients in
the image resolve `NO_PROXY` in three separate implementations -- libcurl (curl,
and git over HTTPS), Go (gh), and Python (the aws CLI) -- and carrying both
forms means none of them depends on a spelling it may not honor.

`post-create.sh` clears the proxy variables for its own run: creation happens
before either lane exists, so an install that went looking for the proxy would
find a closed port.

SSH takes the proxy for every destination but `localhost` and the Docker host, whatever `NO_PROXY`
says, by the `ssh_config` drop-in both profiles install (layer 3 of the
[security model](#security-model)).

### The allowlist

`.devcontainer/infra/egress-allowlist`, one pattern per line with the reason for
each group, appended at build time to `.devcontainer/egress-allowlist` -- the
list every profile's lane starts from. Both are baked into the image, the way
`init-firewall.sh` is, rather than read from the bind-mounted workspace -- so
adding a host is a repository change and a rebuild, not an edit a running
session can make.

Matching is `fnmatch`, so a pattern without `*` matches that host and nothing
else (`example.com` does not admit `notexample.com`). A `*` is accepted only
inside a pattern's first label; `*`, `*.com`, and anything carrying a character
a hostname cannot hold are rejected, and a rejected pattern refuses the whole
start rather than being skipped.

For a host that should not be a repository change -- a zone name, a particular
instance address -- set `ALCOVE_EGRESS_EXTRA_HOSTS` in `.env` to a
comma-separated list. An entry `name=address`, with an IPv4 address, also pins
the name to that address in `/etc/hosts`, for a host the container's DNS does
not resolve; a pinned name takes no `*`. Every entry without a `*` is probed at
start with a CONNECT to its port 22, and the start fails if the proxy refuses
it, so a typo is loud rather than silent. A host that is off, or has no SSH
listener, passes.

### Credentials

Put AWS credentials in the repository-root `.env`, the same gitignored file and
`--env-file` path as `GH_TOKEN`, under the same **literal** rules -- unquoted, no
`export`, no inline `# comment`:

```
AWS_ACCESS_KEY_ID=<access key id>
AWS_SECRET_ACCESS_KEY=<secret access key>
AWS_DEFAULT_REGION=us-west-2
```

Two things follow from that, both the same posture as `GH_TOKEN` and
`CLAUDE_CODE_OAUTH_TOKEN`. The credentials are readable by anything running in
the container, so use a dedicated IAM principal scoped to what the work needs
and rotate it if it may be exposed. And the host's own `~/.aws` is deliberately
NOT mounted: an environment credential is the one the container was given, while
a mounted profile directory is whatever the owner's default profile happens to
be, which is usually far more than the task.

An SSH private key for a remote host goes in `.devcontainer/infra/local/`, bind
mounted read-only at `/home/node/infra-local`. The directory is gitignored, and
`.claude/settings.json` denies Claude's Read and Edit tools on it -- a floor
against the common path, not a wall, exactly as the `.env` deny rules are: an
arbitrary shell command still reads it. The lab SSH key is separate: one per
container, in its own `~/.ssh` volume
([Lab hosts over SSH](#lab-hosts-over-ssh)).

### Deliberately absent

**The host's Docker socket.** Mounting it is the usual way to give a container
Docker, and it would delete the container boundary that is layer 1 of the
security model above: the socket is root on the host, so anything that can write
it can start a privileged container and read or write the whole host filesystem.
The client is installed without a daemon instead, for `docker -H
ssh://user@host` against a remote one. `/var/run/docker.sock` does not exist in
the image and nothing here creates it.

### What the second lane does not protect against

On top of the residuals listed for both profiles above:

- **A CONNECT tunnel carries anything.** The proxy sees the hostname and the
  port, then joins two sockets. It does not inspect what flows through, so an
  admitted host on 443 is a channel for whatever an agent wants to send it. The
  allowlist decides who can be talked to, never what is said. The width control
  is the firewall rule, which accepts the proxy uid's packets on ports 443 and
  22 and no others; `ConnectPort` is a second, weaker layer, since it governs
  CONNECT tunnels alone and the same proxy also forwards ordinary absolute-URI
  HTTP requests.
- **Two admitted namespaces are other people's.**
  `*.s3.us-west-2.amazonaws.com` is any account's bucket and
  `*.execute-api.us-west-2.amazonaws.com` is any account's API Gateway stage.
  They are admitted deliberately -- virtual-hosted-style S3 is how the aws CLI
  addresses a bucket -- and are a channel to storage and to an HTTP endpoint an
  adversary controls. `*.compute.amazonaws.com`, the same shape for EC2
  instances, is NOT admitted, and admitting it would give away the reason this
  profile exists. `fnmatch`'s `*` spans dots, so those two patterns also admit
  deeper labels within their own suffix (`a.b.c.s3.us-west-2.amazonaws.com`),
  which is the same shared namespace rather than a wider one.
- **DNS is still open**, exactly as in the default profile, and now resolves for
  the proxy as well.
- **`ALCOVE_EGRESS_EXTRA_HOSTS` is an environment variable**, so it is
  operator convenience rather than a boundary: anything running as `node` can
  re-run the proxy script with a widened list, including the address pins it
  writes into `/etc/hosts`. The container boundary is what
  confines a session; this lane, like the firewall, is a guardrail.
- **The proxy logs refusals, not traffic.** `/var/log/alcove-egress-proxy.log`
  is world-readable and records each filtered host at `Notice` level; a
  successful tunnel is not logged, so the file answers "what was refused", not
  "where did this container go".

### Verify it yourself

Inside the container, after start:

```sh
cat /etc/alcove-egress-proxy/filter    # the assembled allowlist
curl -x http://127.0.0.1:8888 -sS -o /dev/null -w '%{http_code}\n' \
  https://sts.us-west-2.amazonaws.com/                     # an HTTP status: reached
curl -x http://127.0.0.1:8888 https://example.com/         # 403 from the proxy
curl --noproxy '*' https://sts.us-west-2.amazonaws.com/    # refused by the firewall
curl -x http://127.0.0.1:8888 http://checkip.amazonaws.com/  # 500: port 80 is outside the lane
curl -x http://127.0.0.1:8888 \
  https://ec2-1-2-3-4.us-west-2.compute.amazonaws.com/     # 403: instances stay out
aws sts get-caller-identity                                # an answer from AWS
ssh -G git@github.com | grep -i proxycommand              # the drop-in in force
ssh -T git@github.com                                      # through the tunnel
docker --version && test ! -e /var/run/docker.sock         # client, no socket
tail /var/log/alcove-egress-proxy.log                     # what was refused
```

The chain itself is not on that list: reading it needs root, and the `node`
account's sudo grant covers the two init scripts and nothing else. So
`init-egress-proxy.sh` prints the resulting OUTPUT chain at the end of a
successful start -- in the container-creation log, and again on demand from
`sudo /usr/local/bin/init-egress-proxy.sh`.

Re-running that script is safe: it tears down the previous proxy, rule, and
address pins first, and if anything fails -- an unparseable pattern, a proxy
that will not start, a probe that does not answer as expected -- it removes
them again and exits
non-zero, leaving egress exactly what `init-firewall.sh` left it.
