---
title: "Changelog"
---

# Changelog

This changelog is a reader's summary of what Alcove does and how that changes per release: the major capabilities, breaking changes to them, and the headline security posture. It is not a log of every commit or every refinement (that is the git history). Each entry states the capability in a line or two and points to `docs/` for the full behavior and `docs/spec/` for wire-level detail. The format loosely follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); Alcove uses [semantic versioning](https://semver.org/).

## [Unreleased]

### Added

- The SFTP relay, which an SFTP server's operator runs so a browser can reach that server, is published as a container image at `docker.io/gumdi/alcove-sftp-relay` and `ghcr.io/georgetown-mdi/alcove-sftp-relay`, signed with Cosign and with build provenance attested. See `docs/DEPLOYMENT.md` and `docs/RELEASES.md`.
- The hosted web app runs an SFTP exchange in the browser, as either party, through an SFTP relay; the partner accepts in a browser or with the CLI, and `alcove invite --sftp-relay` names the relay for a browser partner. Such an invitation names the relay, which makes it version 2: 0.9.0-beta.1 and later read it, 0.1.0 refuses it, and a malformed relay address refuses the whole invitation, in the CLI as well. See `docs/WEB_APP.md` and `docs/spec/INVITATION_TOKEN.md`.
- A completed SFTP exchange in the web app saves as recurring and runs again, on a schedule too, signing in to the server with a key the browser makes and cannot export. Such an exchange backs up and restores, exports to the command line, and imports from a command-line configuration with its key file, asking for the SFTP relay and side; a restored or imported one gets a fresh key for the server's administrator to add. `alcove accept` writes an SFTP invitation's relay into the configuration as `sftp_relay`. See `docs/MANAGED_EXCHANGE.md`.
- The web app signs exchange receipts: both parties sign, with a signing identity the browser makes, keeps, or loads from a command line identity file, and the completion screen offers the receipt with both parties' fingerprints. A recurring exchange saved from a signed run signs each run, scheduled runs included, which file the receipt with their results, and its page turns signing on or off. See `docs/WEB_APP.md` and `docs/MANAGED_EXCHANGE.md`.
- `alcove config set` changes a party's own settings in an existing configuration in place, keeping the rest of the file and its comments, and `--terms-file` replaces whole terms blocks from a file; credentials, the shared secret, single terms settings, and folder paths stay hand edits. See `docs/CLI.md`.
- An invitation `alcove invite` makes from a configuration that signs states the inviter's signing fingerprint, and `alcove accept` pins it, so the acceptor's signed exchanges refuse any other signing identity from the inviter from the first run on. Such an invitation is version 3, which 0.9.0-beta.1 refuses. See `docs/CLI.md` and `docs/spec/INVITATION_TOKEN.md`.

### Security

- The key exchange adds the post-quantum ML-KEM-1024 beside P-256 ECDH where both parties' runtimes provide it, as the CLI and Chromium-based browsers do, so a recorded exchange stays confidential against someone who later breaks P-256 with a quantum computer, even if they hold the shared secret; any other pair, and the FIPS image, uses P-256 alone. See `docs/spec/KEY_EXCHANGE.md`.
- Signed receipts add a post-quantum ML-DSA-87 signature beside ECDSA P-256 where the signing runtime provides it, as the standard CLI image and Chromium-based browsers do; the FIPS image signs with ECDSA alone. `alcove fingerprint --upgrade`, the console, and the web app add the key to an existing signing identity, and a partner who pinned the old fingerprint accepts the new one on its next exchange. See `docs/CLI.md` and `docs/spec/SIGNED_RECEIPT.md`.

### Changed

- BREAKING: the hosted web app is at `https://psi.alcoveproject.org`, the demo site at `demo.alcoveproject.org`, and the guides and documentation at `alcoveproject.org`; each `data-bridge.org` name redirects to its counterpart. `alcove invite https://psi.data-bridge.org` stops, since the CLI does not follow the redirect: give it the new address. A browser keeps the web app's saved exchanges, signing identities, and installed app per address, so what was saved at the earlier address stays with it and, since it redirects, cannot be reached; a recurring exchange comes across only as a backup taken there before the redirect. An SFTP relay started with `--allowed-origin https://psi.data-bridge.org` refuses the hosted web app from its new address: add `--allowed-origin https://psi.alcoveproject.org`. See `docs/WEB_APP.md`.
- BREAKING: a relative path written in `alcove.yaml` -- an `@path` credential, `signing.identity_file`, or the Vault service account token -- resolves against the folder holding the file rather than the directory the CLI runs in; a path given on the command line still resolves against the working directory, and a `..` after `~/` is kept in either. Where the two rules name different files, the CLI reads the configuration's and warns, naming both; a command that saves a path saves it relative to the configuration's folder where its file lies inside it, judged by where the file is with links followed, and otherwise as an absolute path, with a warning that the configuration is not portable. See `docs/CLI.md`.
- BREAKING: with `--config-file` and no `--key-file`, every command reads and writes the `.alcove.key` beside that configuration file rather than the one in the working directory. A script that keeps its key file elsewhere stops with a missing-key error naming the path it tried: pass `--key-file` with the key's path, or move the key file beside the configuration. See `docs/CLI.md`.

## [0.9.0-beta.1] - 2026-11-11

### Added

- The CLI exchanges over SFTP, a shared folder (`filedrop`), or WebRTC: recurring exchanges from a saved configuration, or a one-off with no configuration from a `zero-setup` URL. Over WebRTC either party may be a browser. See `docs/CLI.md` and `docs/COMMUNICATION.md`.
- The web app runs invitation-based exchanges between two browsers: one side creates a single-use invitation link, and the partner opens it to review the terms and consent. See `docs/WEB_APP.md`.
- The web app saves a completed exchange as recurring and runs it again with the same partner without a new invitation, on a schedule when installed as an app. A recurring exchange exports to a credential file for backup or another device, or to the command line with the cron or Task Scheduler lines to run it there. See `docs/MANAGED_EXCHANGE.md`.
- The console, a browser interface to the CLI in the container image, lets an operator author and run one exchange without writing a configuration. It has no authentication, so publish it only on the host's loopback address, where only the operator's own machine reaches it. Launchers for Windows, macOS, and Linux, attached to each release, start it. See `docs/CONSOLE.md`.
- WebRTC exchanges connect on networks that block direct paths: the hosted web app offers the project's TURN relay, whose operator, the project, then learns both parties' addresses, and a CLI or browser exchange falls back to a WebSocket relay that forwards its encrypted messages unread. See `PRIVACY.md` and `docs/COMMUNICATION.md`.
- Each party writes a local exchange record of what it disclosed, for a HIPAA or FERPA accounting of disclosures, and a CLI exchange with a signing identity also writes a receipt both parties sign with ECDSA over P-256. `alcove verify-receipt` and the web app's "Verify a receipt" page check either. See `docs/spec/EXCHANGE_RECORD.md`.
- Matching options: the built-in rules come in highest precision and broader matching, which a quick exchange, `alcove init`, and the web app start with; a key can match on several values per record (`split_on`) or on approximate variants (`generate_fuzzy_comparisons`, `swap`); and `deduplicate: true` lets several of a party's records link to one partner record. See `docs/EXCHANGE_REFERENCE.md`.
- The `single-pass` linkage strategy runs every agreed key in one PSI exchange for a high-latency channel, a consented disclosure tradeoff against the default per-key `cascade`. See `docs/EXCHANGE_REFERENCE.md`.
- Count-only (`psi-c`) exchanges, intended only for research, show both parties only the number of records in common. See `docs/EXCHANGE_REFERENCE.md`.
- Linkage values are standardized before matching: each semantic type has a default pipeline, used when an exchange authors no `standardization` block, and every transform regular expression is evaluated under one RE2 dialect on both parties. Release 0.1.0 had neither, so no default pipeline or pattern meaning changed from it. See `docs/spec/DEFAULT_STANDARDIZATION.md` and `docs/spec/PROTOCOL.md`.
- The container image is published in a default and a FIPS variant (`X.Y.Z-fips`, with the CMVP-validated OpenSSL FIPS provider for Amazon Linux 2023), at `docker.io/gumdi/alcove` and `ghcr.io/georgetown-mdi/alcove`, signed with Cosign and with build provenance attested. Each release also attaches a signed manifest of the hosted web app's files. See `docs/RELEASES.md` and `docs/COMPLIANCE.md`.
- Two builds use the highest protocol version both support, and refuse with the cause named before any data moves when they share none; from 1.0.0, a version is retired only at a major release. See `docs/RELEASES.md`.

### Changed

- BREAKING: the product is renamed Alcove, from psilink: the command is `alcove`, not `psi-link`, and the container image moves from `docker.io/vdorie/psi-link`, which takes no new release, to `ghcr.io/georgetown-mdi/alcove` and `docker.io/gumdi/alcove`. See `docs/notes/rename-to-alcove.md`.
- BREAKING: the container image runs unprivileged as uid 1000 instead of root. A bind-mounted working directory must be writable by uid 1000: run the container as your own account with `--user`, or `chown -R 1000:1000` the directory. See `docs/DEPLOYMENT.md`.
- BREAKING: the exchange record format starts at version 1 in this release, so the web app does not read a record an earlier hosted build wrote. A recurring exchange whose accounting of disclosures an earlier build stored says so on its page: download the stored records, then start a fresh accounting so its runs file their records again. See `docs/spec/MANAGED_EXCHANGE_RECORD.md`.
- BREAKING: the web app opens on the browser's recurring exchanges once one exists and on the quick path otherwise, and the legacy web interface is removed. See `docs/WEB_APP.md`.

### Security

- Recurring CLI exchanges are encrypted end-to-end with an application-layer AEAD and authenticated with a P-256 key exchange, and SFTP connections verify the server host key fail-closed. The web app and the CLI apply the same encryption on every WebRTC exchange. See `docs/SECURITY_DESIGN.md` and `docs/spec/CHANNEL_SECURITY.md`.
- The web app and the console send a Content-Security-Policy that runs only the app's own scripts, so an injected inline script or a script from another site does not run. See `docs/SECURITY_DESIGN.md`.

## [0.1.0] - 2026-05-08

Initial proof-of-concept release.

### Added

- Web application: browser-based PSI over WebRTC using ephemeral invitation links.
- Built-in PeerJS peer-coordination server in the web application, served under `/api/`.
- SFTP transport for recurring exchanges between two parties via the CLI.
- `exchange` CLI command: run an exchange over an SFTP connection and predefined linkage rules.
- PSI protocol implementation wrapping the OpenMined PSI WebAssembly module (`@openmined/psi.js`).
