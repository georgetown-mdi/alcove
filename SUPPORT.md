---
title: "Getting Support"
---

# Getting support

Alcove is open-source software maintained on a best-effort basis. This page describes where to direct different kinds of questions.

## I think I found a security vulnerability

Do not open a public issue. Follow the private reporting process in [SECURITY.md](SECURITY.md).

## I cannot use GitHub

Where this page says to open a GitHub issue, you can instead email the maintainer at [vincent.dorie@georgetown.edu](mailto:vincent.dorie@georgetown.edu) to ask a question or to report a problem using Alcove. For a problem, include the details listed under the next heading, with any sensitive values redacted. Maintainers respond on a best-effort basis.

For a security vulnerability, follow [SECURITY.md](SECURITY.md) instead, which says what to do if you cannot use GitHub.

## I found a bug or have a feature request

Open a [GitHub issue](https://github.com/georgetown-mdi/alcove/issues). Please include:

- The Alcove version: the Docker image tag or the output of `alcove --version`, or for the hosted web application the version or commit shown in the page footer
- The transport channel (`webrtc`, `sftp`, or `filedrop`)
- The operating system and version
- A minimal reproducing case, if possible
- Relevant log output, with any sensitive values redacted

## I need help running an exchange

Start with the guides, which go step by step: [Choose a guide](site/guides/index.md) for your app and whether you invite or were invited.

For more detail:

- [docs/WEB_APP.md](docs/WEB_APP.md) for the web app, and [docs/MANAGED_EXCHANGE.md](docs/MANAGED_EXCHANGE.md) for its recurring exchanges
- [docs/CONSOLE.md](docs/CONSOLE.md) for the console
- [docs/CLI.md](docs/CLI.md) for command-line usage and configuration files
- [docs/WHEN_A_RUN_FAILS.md](docs/WHEN_A_RUN_FAILS.md) for exit codes and recovery procedures
- [docs/EXCHANGE_REFERENCE.md](docs/EXCHANGE_REFERENCE.md) for the full configuration file reference
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for operating supporting services
- [README.md](README.md) for the Docker quickstart

If your question is not answered there, open a [GitHub issue](https://github.com/georgetown-mdi/alcove/issues) and tag it with `question`. We do not yet operate a separate discussion forum or mailing list.

## I am evaluating Alcove for my agency

Compliance and security reviewers should start with [docs/COMPLIANCE.md](docs/COMPLIANCE.md) and [docs/SECURITY_DESIGN.md](docs/SECURITY_DESIGN.md). The [role-based reading guide](docs/README.md#role-based-reading-guide) points each reviewer audience to the most relevant documents.

For evaluation questions that the documentation does not answer, open a GitHub issue with "evaluation" in its title. Maintainers will respond on a best-effort basis.

There is no commercial support or paid-engagement option at this time.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, code conventions, and the pull request process.

## Response expectations

Alcove is maintained by a small team. Bug reports and security reports are prioritized over feature requests and evaluation questions. There is no service-level agreement; the timelines in [SECURITY.md](SECURITY.md) apply only to security reports.
