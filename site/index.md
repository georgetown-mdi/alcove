# Find the people you have in common. Share data about only them.

Alcove encrypts your data before it leaves your machine and looks for matches using data that remains encrypted.
Nothing is revealed about people who are not matched.
Because Alcove works directly between two partners there is no need for a third party to see your data in any form.

[Watch the demo](https://www.youtube.com/watch?v=7uokunQiRC4) [See the slides](https://docs.google.com/presentation/d/11ra7-5wmhmWmJweHmouziXftdwXC2Sq1lvOD7lpbeRE/edit) [Get started](guides/index.md)

## In use in California

Alcove is deployed in California through a [community of practice](https://www.homebaseccc.org/resource/health-and-homelessness-community-of-practice) that spans ten homeless Continuums of Care, the regional bodies that coordinate homeless services, and their Medicaid managed care plan partners.
It is built by [a team](about.md) at Georgetown University's Massive Data Institute.

## How it works

1. You and your partner organization agree on what to match on, such as names, date of birth, and SSN, and on which columns each of you will share.
2. One of you creates an invitation with those terms, and the other accepts it.
3. Each of you loads your own file into Alcove, and you run the exchange at the same time.
4. Alcove compares the two files in encrypted form, using a cryptographic protocol called private set intersection.
5. Each of you receives your own matching records, with the columns your partner agreed to share.
   Each of you also learns how many records the other's file has, and nothing else about anyone who is not in both files.

If you only need to know how many people you have in common, you can agree on a count instead, with no names.

## Three ways to use it

You and your partner do not have to choose the same one.

### In your browser

Nothing to install.
Your CSV file, up to 200 MB, is read and matched inside the browser and never uploaded to Alcove's servers.

[Web app guides](guides/web-invite.md)

### On your own machine

A guided screen, installed with Docker, for setting up and trying one exchange before it moves to the command line.

[Console guides](guides/console-start.md)

### From the command line

For IT teams fitting recurring exchanges into a data pipeline.

[Command line guides](guides/cli-install.md)

## For your legal and IT reviewers

### Legal and privacy

**You share only what you agreed to, about only the people you both serve.**

- You find the people you both serve without handing over your client list.
  Records that did not match are not sent.
- Names, dates of birth, and the other identifiers used for matching stay on your machine unless you agree to send them.
  Only encrypted keys built from them are compared.
- For the people in both files, each organization receives only the columns the other agreed to share.
- Each organization runs Alcove itself.
  Neither Alcove's creators nor any outside service holds the data.

Alcove does not replace the legal conversation or the data sharing agreement.
It gives your lawyers a much narrower one to have.
Start with [shared responsibility](../docs/SHARED_RESPONSIBILITY.md) and the [compliance guide](../docs/COMPLIANCE.md).

### IT and implementation

**It works with what you already have.**

- It reads the CSV files you already export.
  There is no data migration and no systems integration.
- It runs in a browser, or installed on your own machine.
- It is free, under the [Apache License 2.0](../LICENSE.md).
- It has passed security reviews at health plans and county agencies.

Try the [web app](https://psi.data-bridge.org/) with its sample files, or read the [design and security documents](../docs/README.md).
