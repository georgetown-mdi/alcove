---
title: "The Failure-Cause Catalog"
---

# A failure's cause sentence comes from one catalog; each app binds the remedy

_Status: decided and built, except the last stage, a type only the remedy maps can produce ([The stage not built](#the-stage-not-built)). The rule it serves is the failure-message bullet in [CONTRIBUTING.md](../../CONTRIBUTING.md#code-conventions). The code is current: this note gives the reasons and the decisions, and is not updated when a cause or a remedy is added or changed. The causes and their facts are in [CLI_EVENTS.md](../spec/CLI_EVENTS.md#the-failure-cause) and `packages/failure-causes/src/failureCause.ts`, and the remedies in the maps named below. See [docs/notes/README.md](README.md)._

A failure more than one app reports -- a partner that never arrived, a shared folder that is missing -- used to be worded at each raise site, with a flag name appended by whichever app had injected its guidance into the library. The same cause read differently in the CLI and the console, and a library message could name a flag the run did not take.

## Where the two sentences live

`@alcove/failure-causes` has the catalog: facts only, and one sentence per cause stating what happened, which names no flag, control or command. The cause is attached to an error as a tag, which leaves the error's class alone, so exit-code classification is unchanged.

Each app binds the remedy in a map keyed on every cause, so a cause the catalog adds fails to compile in an app until it has a remedy or is bound to none:

- The CLI: `apps/cli/src/failureRemedy.ts`, which names only the flag that applies to the run in hand.
- The console: `apps/web/src/console/consoleFailureCause.ts`, for a run its server conducted through the CLI. The CLI's terminal event states the cause as data ([CLI_EVENTS.md](../spec/CLI_EVENTS.md#the-failure-cause)), and the console shows the catalog's sentence with its own remedy.
- The public web app: `apps/web/src/exchange/webFailureRemedy.ts`, for the causes a browser exchange can meet. The rest of its failure copy does not draw on the catalog, its no-show wording among it.

Where no app has a flag or control that changes what the remedy asks, every app states one remedy and the catalog's package has it. An unreachable relay registrar is one such cause, since the registrar address is set in the configuration, and a partner that stopped responding during matching is another.

What `alcove check` finds before a run is a separate set of causes, worded in `packages/failure-causes/src/checkProblem.ts`, which the CLI's report and the console's page both read.

## One cause or two

What the operator is asked to do decides whether two failures are one cause:

- **A result that did not reach the program reading stdout** is one cause, whether a write failed or the reader stopped taking it: both ask the operator to fix the receiving command or write the result to a path.
- **A results file that could not be written** is a cause of its own, since the remedy for an undelivered result is about the program reading stdout.
- **A memory shortfall** is one cause for this party's own records and for a partner's message, since each states a need over what the process has, and a fact picks the step.
- **A folder missing on the SFTP server** is not the missing shared folder, whose remedies create or mount a folder on this computer.
- **An SFTP server that refuses connections for a time** is not a server that is not SSH, since the peer is an SSH server.
- **An SFTP sign-in that did not finish** is not a refused one, since the server did not say that it refused the credential.

A failed partner check is a cause although every app states its step elsewhere: it lets the console tell that check from every other security failure the CLI reports.

## What a cause leaves out

- **The ignored hello's file name**: a no-show that ignored an old partner hello states its age and the age limit, and the CLI's message names the file, so the event stream gains no free text.
- **What another machine said**: the bytes an SFTP server sent before it spoke SSH, a relay's stated time and a registrar's answer are text this side did not write. Where an app shows one, it is a part of that app's own message or a link of its cause chain, and no fact of the cause.
- **The configuration's path**, in a terms change that was not taken: the path is the operator's own text, shown as given in the terms display and the prompt above the failure, and a cause fact would be escaped where it is shown instead.
- **The allowed final characters of a shared secret**: no catalog sentence has brackets, and the key-file schema's own refusal still states them.

A damaged key file's step says to repair the file first, and to move it aside rather than remove it before a new invitation. The file may hold the only copy of the current secret, and the partner refuses an older one.

The public web app states a first-use SFTP host key that is not pinned or not trusted in sentences of its own, since its screens say "fingerprint" where the catalog says "host key".

## States no cause names

What an online `alcove invite` or `alcove accept` left when it ended is no cause, and neither is the line stating what a run left the two parties' key files holding. The CLI's remedy module states the step for both, for three reasons:

- The console runs no online invite or accept, so no second app reports what one left.
- The state comes with whatever failure ended the run, or with an interrupt that raises no error at all, and an error has one cause.
- It is no fact of an existing cause either: those state why a partner or a place could not be reached, not what a run left on disk.

These are no causes either:

- **A refusal of a file or document the operator supplied, raised as a validation issue before any run**, and the refusal of an input too large for the machine's memory by a command that runs no exchange: every app shows it as written.
- **A key the browser cannot sign in to an SFTP server with**: only the browser meets it.
- **A configuration file that cannot be edited** when the operator accepts changed terms at the prompt: the refusal is the configuration writer's own, which every command that edits the file shares, and no second app reports it, since only a run at a terminal asks.
- **A key file that could not be read back or written after a relay key registration**, and what a completed online setup says of a configuration it did not write: both are warnings after the run, and a `warning` event has no cause. A relay key registration that was not confirmed has one, `relay-key-not-registered`.
- **The console's lost event stream**: the page lost sight of a run that may still be going on, so it is no failure of the run.
- **A WebSocket relay address no socket can be opened to, and a relay proof this side cannot make** because of its clock or its relay key: each app words these where it raises them.

## Advice outside the remedy maps

The rule: the library states causes and facts, and each app writes a run-ending remedy by calling its one remedy function.

- **Configuration refusals keep their step in the library's message.** They are refusals of the operator's own input, which every app shows as written.
- **The key-file state line stays out of the `error` event.** Stating it inside the event's `message` would set `recoveryHint` on every failure it follows, a key-exchange failure among them, which by [The self-explaining marker](../spec/CLI_EVENTS.md#the-self-explaining-marker) has no marker.

### The stage not built

A type only the remedy maps can produce would stop advice from being written anywhere else. It is not built while sites still write their advice inline: every place that shows a remedy would need an exception until its sites move. It fits the last stage, once the maps hold every run-ending remedy.

## Formatting the facts

A wait is stated by `formatWaitDuration` in the largest whole unit that states it exactly, and every count goes through `formatCount` (`packages/failure-causes/src/formatCount.ts`), whose explicit locale keeps the digit separator ASCII for the CLI's console check. An OS error code goes in parentheses after the path or host it concerns. A fact the raise site cannot know -- a channel or a wait when the connection holds no configuration -- is left out of the sentence rather than guessed.
