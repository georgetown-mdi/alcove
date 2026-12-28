---
title: "The console as a view over the CLI"
---

# The console as a view over the CLI

_Status: decided on 2026-12-18, built: the console is a view over a JSON command line, built in the four steps under [Steps](#steps). Opening a configuration runs `alcove check`, and the console reads and edits `alcove.yaml` in its own process. The settings it lists and its edits go through the code the command line uses.
This note records why the console changes shape, the shape it takes, what it removes, and what the change costs.
The design was drafted by an agent; the decision is the owner's, quoted under [Decision](#decision).
See [docs/notes/README.md](README.md)._

## Decision

The owner took the design at the 2026-12-18 docket, verbatim: "Let's do that, and with that in mind for item one we can use whatever your recommendation might be."

The console's server runs `alcove` commands as children in the working folder and passes their JSON through, deciding nothing.
Its interface holds only the CLI's last answer.
CLAUDE.md, Applications, states the console in these terms.
The owner, 2026-11-30: "Part of the sales pitch is that the console is just a fancy skin over the CLI app."

The console edits and reads `alcove.yaml` itself, through the code the command line uses, and starts a command only for work that is more than reading or editing that file.
The owner, 2026-12-23: "There's a difference between having the CLI communicate with the partner and simply editing a text file."
And 2026-12-25: "Waaaait, didn't we agree that the console can edit the config? Wouldn't that imply it can read it too?"

The console is an application of its own: its server is [`apps/console`](../../apps/console/README.md), and its page is built from `apps/web`.

## Why

The console keeps its own model of the exchange beside the CLI's, and the two then have to agree.
That is the root of most console churn:

- a composed copy of an opened file
- folder substitution and path conversion
- console-side identity-file reads
- a pre-mint read of a kept `alcove.yaml`
- web-app features withheld piecemeal

Each is the console deciding something the CLI also decides, so a change to the CLI's behavior has to be repeated in the console.

## The shape

### 1. A small interface on the CLI

The CLI exposes an interface for the console, declared once in `@alcove/cli-contract` beside the event stream and usable by command-line users too:

- `alcove config show --json`: every setting, its value, its source (file, default, invitation), and any problem. It is for people and programs at the command line; the console takes the same answer from the function the command prints.
- `alcove check --json`: everything a run needs, checked against this file (files present, folders reachable inside the container, signing identity, the relay if asked), each problem with a cause and a remedy.
- The failure event of a run: what happened, as data where the cause has a name, and the CLI's own next step as text. The console words the next step for a cause where its operator takes a different one, and shows the CLI's steps about the network's proxy beneath it ([CLI_EVENTS.md](../spec/CLI_EVENTS.md#the-next-step)). The owner agreed on 2026-12-26 to state no remedy there as data.
- The action commands as they are (`invite`, `accept`, `exchange`, `verify`, `signing fingerprint`) and their event stream.

What each setting is (type, allowed values, help, whether it can be edited) comes from no command: it is one list in code both apps use, `@alcove/party-files/changeableSettings`.
`alcove config set` judges a name by it, and the console's server hands the page the part its cards do not edit.
The settings of an opened file the page says it has no control for are worked out from the same list, not from a copy of the file the console composes.

### 2. A server that decides nothing

The console server runs those commands as children in the working folder and passes their JSON through.
Reading and changing `alcove.yaml` are the exceptions: neither talks to a partner or checks a run.
The server reads the file with the code `alcove config show` reads it with, and edits it with the code `alcove config set` uses, with that command's checks, refusals and warnings (`@alcove/party-files`).

### 3. An interface that holds the last answer

The console interface holds only the CLI's last answer:

- Opening a folder reads `alcove.yaml` in the server's own process and runs `check`.
- An edit changes `alcove.yaml` in the server's own process, which then reads it again.
- Start runs `exchange` on the file as written, which is what a scheduled job runs.
- A graduation screen shows the command that runs the folder unattended.

It shares whole screens with the web application, not only components and wording.
The owner decided this on 2026-12-22, replacing this note's earlier plan of console flows of its own: the two apps are close in what they do, and they are meant to grow closer.
A screen differs between them only where there is a stated reason, and the app passes the difference in.
A shared screen holds none of the web application's exchange code: the console does its work by running the CLI.

### 4. The container as the runtime

Each optional folder the console uses has a fixed path in the container, set by the `docker run` line and by the lines the setup scripts print, and is used only where it is mounted. The working folder has no fixed path: `JOB_DATA_ROOT` names where it is mounted, and the console's printed commands use `/work`.

- the input folder at `/input`, read-only
- the shared folder, or the inbound one of a pair, at `/rendezvous`
- the outbound shared folder of a pair at `/rendezvous-out`
- the signing identity folder at `/run/signing`, which can be read-only once it holds the key

The owner chose this over keeping one mount or removing the separate and split folders.
The operator's file names these paths.
A file naming paths outside them gets `check`'s verdict, never a translation.
The paths are listed in [CONSOLE.md](../CONSOLE.md#running-the-container).

## What is removed

- The "Use the console's paths" conversion. Done.
- The run's own copy of the configuration and key file. Done: every exchange runs over the working folder's `alcove.yaml` and `.alcove.key`.
- Folder substitution. Done.
- Console reads of the signing-identity file. Done: `alcove signing fingerprint --json` states what the console shows of a key. Two reads stay, which keep a key from the partner and show nothing of it: `signingKeysInSharedFolders`, which looks for a key file in a shared folder, and `consoleOwnedCredentialField`, which tells whether a credential file is a signing key.
- The console's own rules for reading a kept `alcove.yaml` before a mint and after an acceptance. Done: both reads use the code `alcove config show` uses.
- Piecemeal withholding of web-app features. Done: what the console's page still leaves out are the run in the browser, with its connection, signing and resume settings, and the recurring exchanges, since the console's browser runs no exchange and stores none. Each app passes in what differs between the shared screens. The exceptions are a few checks for the console build that choose one sentence or value, as in `apps/web/src/exchange/Ledger.tsx`: these are kept, since passing each one in would take a property through several layers and change nothing a person sees.

Among the checks the console keeps are:

- Its refusal to save over an `alcove.yaml` changed on disk since it was opened: no command makes that check for it.
- Its check of the key file as a run starts and as the relay check is offered. Opening the folder asks `alcove check`, but the file can change after that, or the check can fail to run. The run itself names a key-file fault as its cause (`key-file-unusable`), and the page shows it, but over a named pipe neither `alcove exchange` nor `alcove relay check` ends, tried 2026-12-27. The relay check's page would say only that the command line refused the configuration, since the console drops the command's stderr, which states the fault. The check stays until both are gone ([the contract](../spec/SERVER_JOB_CONFIGURATION.md#the-key-file-beside-an-opened-configuration)).

## Steps

1. `alcove config show` and `alcove check`. This step stands alone: the CLI gains a check of a configuration, useful without the console. Whether the check is its own command or an `alcove doctor` subcommand on doctor's verdict contract ([CLI_DOCTOR.md](../spec/CLI_DOCTOR.md)) is settled when this step is built.
2. Give the console's open and review screens the answers they give, and delete the console's own checks one small pull request at a time. Done: the open and the review step show what `alcove check` found, and the key-file check stays ([What is removed](#what-is-removed)).
3. Draw the less-used settings forms from the shared list of settings, and keep the hand-built create and accept forms. Done: the review step of an opened configuration shows them under **Other settings in alcove.yaml** ([CONSOLE.md](../CONSOLE.md#opening-a-configuration-from-your-folder)).
4. Share whole screens between the web app and the console's page, which stays in `apps/web/src/console/`, with each app passing in what differs. Done, apart from the small checks named under [What is removed](#what-is-removed). Decided on 2026-12-26, replacing this note's earlier plan to move the page into `apps/console`. The owner left the choice to the maintainers' session and asked for reuse between the two apps.

## Costs

- A CLI start for each check of a configuration. Its time is not measured.
- Generated forms are plainer than hand-built ones.
- The work spans several pull requests and several open console items.
- Console tests shift toward contract tests on the CLI's JSON.
