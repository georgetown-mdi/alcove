# Find the people you both serve. Keep the rest of your records to yourself.

Alcove lets two organizations find the people they both serve without exchanging client lists.
They then share only the information they agreed to share about those people, enough to coordinate services or confirm eligibility for benefits.

[Watch the demo](https://www.youtube.com/watch?v=7uokunQiRC4) [See the slides](https://docs.google.com/presentation/d/11ra7-5wmhmWmJweHmouziXftdwXC2Sq1lvOD7lpbeRE/edit) [Choose a guide](guides/index.md)

## In use in California

Alcove is deployed in California through a [community of practice](https://www.homebaseccc.org/resource/health-and-homelessness-community-of-practice) that spans ten homeless Continuums of Care and their Medicaid managed care plan partners.
It grew out of that work, with guidance from Homebase and Connecting for Better Health.
Read [about the project and the team](about.md).

## What each team gets

Two groups usually decide whether a data exchange goes ahead.

### Legal and privacy teams

**Much less information is shared, and your organization keeps control of it.**

- You find the people you both serve without handing over your client list.
  The records that did not match are not sent.
- The identifiers used for matching are compared in encrypted form and are not sent.
- For the people in both files, each organization receives only the columns the other agreed in advance to share.
- Each organization runs Alcove itself.
  Neither Alcove's creators nor any outside service holds the data.

Alcove does not replace the legal conversation or the data sharing agreement.
It gives your lawyers a much narrower one to have.
Start with [shared responsibility](../docs/SHARED_RESPONSIBILITY.md) and the [compliance guide](../docs/COMPLIANCE.md).

### Implementation teams

**It costs nothing, needs no integration work, and has passed security review.**

- It works with the CSV files you already have.
- It runs in a browser, or installed on your own machine.
  There is no data migration and no systems integration.
- It is free and open source, under the [Apache License 2.0](../LICENSE.md).
- It has passed security reviews at health plans and county agencies.

To see it run, [watch the demo](https://www.youtube.com/watch?v=7uokunQiRC4) of the browser and installed versions, or try the [web app](https://psi.data-bridge.org/) with its sample files.

## How it works

1. The two organizations agree on what to match on and which columns each will share.
2. Each loads its own file into Alcove, on its own machine or in its own browser.
3. Alcove compares the two files in encrypted form, using a cryptographic protocol called private set intersection.
4. Each organization receives the agreed columns for the people in both files, and nothing about anyone else.

Each organization learns how many records the other holds.
The [slides](https://docs.google.com/presentation/d/11ra7-5wmhmWmJweHmouziXftdwXC2Sq1lvOD7lpbeRE/edit) explain the technology, and the [documentation](../docs/README.md) has the design, security, and compliance documents.

## Three ways to use it

You and your partner do not have to choose the same one.
To start, [choose a guide](guides/index.md).

### In your browser

Nothing to install.
Your file is read and matched inside the browser and never uploaded to our servers.

[Web app guides](guides/web-invite.md)

### On your own machine

A guided screen sets up and runs one exchange, so you can try one with test data first.

[Console guides](guides/console-start.md)

### From the command line

For IT teams fitting recurring exchanges into a data pipeline.

[Command line guides](guides/cli-install.md)

## Open source, from Georgetown

Alcove is free, open-source software built at Georgetown University's Massive Data Institute.
Read [who it is for](who-it-is-for.md), [about the team](about.md), and [how to get in touch](contact.md).
