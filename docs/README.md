---
title: "Alcove Documentation"
---

# Alcove documentation

Alcove is a privacy-preserving record linkage (PPRL) tool that enables partner agencies to identify shared members across administrative datasets without revealing the records they do not have in common. It implements a private set intersection (PSI) protocol available both as a browser-based web application and a CLI, and is designed to work within the policy and infrastructure constraints typical of government agencies.

## Role-based reading guide

| I am a... | Start with... | Then read... |
|-----------|--------------|--------------|
| Analyst running one exchange in the browser | [Invite with the web app](../site/guides/web-invite.md) | [Run it on a schedule](../site/guides/web-schedule.md), [WEB_APP.md](WEB_APP.md) |
| Partner who received an invitation | [Accept with the web app](../site/guides/web-accept.md), or [Choose a guide](../site/guides/index.md) for another app | [WEB_APP.md](WEB_APP.md#accepting-an-invitation), [PRIVACY.md](../PRIVACY.md) |
| Program officer evaluating the software | [DESIGN.md](DESIGN.md) | [SECURITY_DESIGN.md](SECURITY_DESIGN.md), [COMPLIANCE.md](COMPLIANCE.md) |
| Security reviewer or auditor | [SHARED_RESPONSIBILITY.md](SHARED_RESPONSIBILITY.md) | [SECURITY_DESIGN.md](SECURITY_DESIGN.md), [PROTOCOL.md](spec/PROTOCOL.md), [CHANNEL_SECURITY.md](spec/CHANNEL_SECURITY.md), [COMPLIANCE_CONTROLS.md](COMPLIANCE_CONTROLS.md), [COMPLIANCE_CRYPTOGRAPHY.md](COMPLIANCE_CRYPTOGRAPHY.md) |
| Compliance officer | [COMPLIANCE.md](COMPLIANCE.md) | [PRIVACY.md](../PRIVACY.md), [SECURITY_DESIGN.md](SECURITY_DESIGN.md) |
| Privacy reviewer | [PRIVACY.md](../PRIVACY.md) | [COMPLIANCE_PRIVACY_LAWS.md](COMPLIANCE_PRIVACY_LAWS.md), [SECURITY_DESIGN.md](SECURITY_DESIGN.md) |
| IT professional operationalizing an exchange | [Invite a partner](../site/guides/cli-invite.md), then [Schedule it](../site/guides/cli-schedule.md) | [CLI.md](CLI.md), [WHEN_A_RUN_FAILS.md](WHEN_A_RUN_FAILS.md), [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md), [DEPLOYMENT.md](DEPLOYMENT.md), [RUNNING_THE_CONTAINER.md](RUNNING_THE_CONTAINER.md), [NETWORK_REQUIREMENTS.md](NETWORK_REQUIREMENTS.md) |
| Operator running one exchange from a graphical console on their own machine | [Start the console](../site/guides/console-start.md) | [CONSOLE.md](CONSOLE.md), [CLI.md](CLI.md), [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md) |
| Analyst or IT professional with a Windows computer and no container engine | [NATIVE_INSTALL.md](NATIVE_INSTALL.md) | [CONSOLE.md](CONSOLE.md), [CLI.md](CLI.md) |
| Operator running a recurring exchange from the browser | [Run it on a schedule](../site/guides/web-schedule.md) | [MANAGED_EXCHANGE.md](MANAGED_EXCHANGE.md), [SECURITY_DESIGN.md](SECURITY_DESIGN.md), [MANAGED_EXCHANGE_RECORD.md](spec/MANAGED_EXCHANGE_RECORD.md) |
| Developer contributing to the project | [DESIGN.md](DESIGN.md) | [PROTOCOL.md](spec/PROTOCOL.md), [COMMUNICATION.md](COMMUNICATION.md), [FILE_SYNC.md](spec/FILE_SYNC.md), [CONTRIBUTING.md](../CONTRIBUTING.md), [TESTING.md](TESTING.md) |
| Maintainer upgrading a pinned dependency | [CONTRIBUTING.md](../CONTRIBUTING.md#dependency-policy) | [DEPENDENCY_PINS.md](spec/DEPENDENCY_PINS.md), [SFTP_STACK.md](spec/SFTP_STACK.md), [WEBRTC_STACK.md](spec/WEBRTC_STACK.md), [THIRD_PARTY_CODE.md](spec/THIRD_PARTY_CODE.md), [PREBUILD_REVENDOR.md](PREBUILD_REVENDOR.md) |
| Partner agency whose IT staff run the command line app | [Accept an invitation](../site/guides/cli-accept.md) | [CLI.md](CLI.md), [WHEN_A_RUN_FAILS.md](WHEN_A_RUN_FAILS.md), [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md) |

## Glossary

The screens, messages, and guides use the words below. Configuration keys, command-line flags, environment variable names, and code keep their own names.

| Word | What it names | Where it is set |
|------|---------------|-----------------|
| Alcove | This software, on either side of an exchange | - |
| partner | The other party to an exchange; "you" and "your" are this party | - |
| invitation | What one party sends the other to set up an exchange: the proposed terms, a short-lived secret, and optionally where to meet. It is sent as a link to the web app or as text to paste | `alcove invite`, `alcove accept`, `alcove exchange --invitation` ([CLI.md](CLI.md#invitations)) |
| quick exchange | An exchange with no invitation and no shared secret, run against a server or shared folder both parties already agreed on | `alcove URL INPUT_FILE`, or the console's quick exchange; `--save` keeps its settings ([CLI.md](CLI.md#quick-exchange)) |
| shared folder | The folder both parties read and write when an exchange runs through files: a network share or a synced folder | `connection.channel: filedrop` with [`connection.path`](EXCHANGE_REFERENCE.md#connectionpath), or `inbound_path` and `outbound_path`; on the console, `JOB_RENDEZVOUS_DIR` |
| coordination server | The server two parties connect through to start a WebRTC exchange; it passes setup messages and never sees exchange data | `connection.channel: webrtc` with `connection.server`; for the web app, `VITE_SIGNALING_SERVER_URL` ([DEPLOYMENT.md](DEPLOYMENT.md#coordination-server)). Code and the package name call it the broker |
| working folder | The one folder the console works in, holding an exchange's configuration, key file, input, and results. Console screens call it "your folder" | `JOB_DATA_ROOT` ([CONSOLE.md](CONSOLE.md)) |
| exchange record | The file each party keeps of what its exchange disclosed, `alcove-record-<time>.json`, with its verification keys | Written by default; `--no-record` turns it off |
| signed receipt | The file both parties sign at the end of an exchange, `alcove-receipt-<time>.json`: evidence a third party can check that both agreed to the same terms, but not of which data was sent | [`signing.mode: certificate`](EXCHANGE_REFERENCE.md#signingmode) |

## Document inventory

The documentation is organized in three tiers: this **overview** tier (`docs/`) of conceptual and operational documents; a **technical specification** tier ([`docs/spec/`](spec/README.md)) of wire formats, byte encodings, normative constants, and implementation-level design for implementors and auditors; and a **design notes** tier ([`docs/notes/`](notes/README.md)) of citeable, non-normative design records: the model behind a mechanism, the options weighed, and the decisions taken. The spec and notes tiers each have their own index.

### Guides ([`site/guides/`](../site/guides/index.md))

Step-by-step instructions for one reader's path through an exchange: agreeing on the terms with a partner, then inviting, accepting, and scheduling in the web app, the console, or the command line. Each guide links into the overview documents below for depth. On the [project site](../infra/hosted/README.md#the-project-site) the guides are a section of their own, whose home page is at `/guides`.

### Overview (`docs/`)

- [WEB_APP.md](WEB_APP.md) - running one exchange in the browser: creating or accepting an invitation, the results, and the exchange record
- [MANAGED_EXCHANGE.md](MANAGED_EXCHANGE.md) - running that exchange again on a schedule from the browser: saving, installing, the schedule, moving it, failed runs, the accounting of disclosures, and backups
- [CLI.md](CLI.md) - IT staff running exchanges from the command line: a task index, every command, and scheduling
- [WHEN_A_RUN_FAILS.md](WHEN_A_RUN_FAILS.md) - whoever looks after a command line exchange that failed: what each exit code calls for, recovery from a lost or out-of-step key file, and a WebRTC exchange that does not connect
- [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md) - every field of the exchange configuration file, `alcove.yaml`
- [CONSOLE.md](CONSOLE.md) - running one exchange from the graphical console on your own machine: the container, its mounts and settings, and the hand-off to the command line
- [DEPLOYMENT.md](DEPLOYMENT.md) - IT staff hosting Alcove: the supporting services and how large an exchange can be
- [RUNNING_THE_CONTAINER.md](RUNNING_THE_CONTAINER.md) - IT staff running the image: Docker, a FIPS base image, restricting outbound access, Kubernetes, Helm, and Vault
- [NETWORK_REQUIREMENTS.md](NETWORK_REQUIREMENTS.md) - a network or firewall team: every connection each role opens, and what works behind an HTTP proxy or with only TCP 443 out
- [NATIVE_INSTALL.md](NATIVE_INSTALL.md) - installing the command line app and the console on Windows without a container, and what that gives up
- [FIPS_SFTP_PROFILE.md](FIPS_SFTP_PROFILE.md) - the SFTP settings for an agency required to use FIPS-approved cryptography, what they exclude, and the host-key gap
- [DESIGN.md](DESIGN.md) - the whole picture: what Alcove does, its architecture, the configuration in summary, and the user journey
- [SECURITY_DESIGN.md](SECURITY_DESIGN.md) - the PSI privacy guarantee, the threat model, authentication, channel security, and key rotation
- [SHARED_RESPONSIBILITY.md](SHARED_RESPONSIBILITY.md) - what the project is responsible for and what the deploying agency is, per deployment
- [COMPLIANCE.md](COMPLIANCE.md) - for a program manager: a reviewer's usual questions, data classification, what stays with the agency, Section 508, and authority to operate
- [COMPLIANCE_CRYPTOGRAPHY.md](COMPLIANCE_CRYPTOGRAPHY.md) - the FIPS 140 position, the post-quantum and FIPS plan, and the algorithm inventory
- [COMPLIANCE_CONTROLS.md](COMPLIANCE_CONTROLS.md) - the NIST SP 800-53 control mapping, FedRAMP and StateRAMP, the supply chain, and export control
- [COMPLIANCE_PRIVACY_LAWS.md](COMPLIANCE_PRIVACY_LAWS.md) - HIPAA, FERPA, CJIS, IRS Publication 1075, state and local laws, and the privacy review
- [ACCESSIBILITY_REPORT.md](ACCESSIBILITY_REPORT.md) - the accessibility conformance report (VPAT®, Section 508 edition, self-assessed) for procurement offices, answering WCAG 2.0 A and AA and the Section 508 provisions, generated from ACCESSIBILITY.md
- [ACCESSIBILITY_REPORT_WCAG.md](ACCESSIBILITY_REPORT_WCAG.md) - the accessibility conformance report (VPAT®, WCAG edition, self-assessed) for an agency held to WCAG 2.1, answering WCAG 2.1 A and AA for the web application and the console, generated from ACCESSIBILITY.md
- [ACCESSIBILITY.md](ACCESSIBILITY.md) - the accessibility self-assessment behind those reports: each WCAG 2.1 A and AA criterion and Section 508 provision, its evidence, and the open gaps
- [SERVICE_FACT_SHEET.md](SERVICE_FACT_SHEET.md) - services we host, for a person deciding whether to use them, and for counsel: who uses each, what each one sees and logs, for how long it is kept, the traffic limits, domains and certificates
- [COMMUNICATION.md](COMMUNICATION.md) - how an exchange proceeds: the channels, synchronization, the web invitation and consent screens, message delivery, error handling, and the supporting services
- [INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md) - how the maintainer handles a reported vulnerability, behind [SECURITY.md](../SECURITY.md), and an incident on a service the project runs, with the tabletop exercise record
- [VERIFYING_A_RELEASE.md](VERIFYING_A_RELEASE.md) - checking a release before you run it: the signatures, build provenance, and source tag, and what the SBOM covers
- [RELEASES.md](RELEASES.md) - the versioning policy and the release checklist
- [PREBUILD_REVENDOR.md](PREBUILD_REVENDOR.md) - replacing the vendored native PSI build: the integrity controls, the procedure, and chain of custody
- [TESTING.md](TESTING.md) - where a test goes, the integration backends and profiles, the console check, the browser suite, and coverage
- [STATUS_COLOURS.md](STATUS_COLOURS.md) - the web app's status colours: the token table, the theme, and what a component names
- [ROADMAP.md](ROADMAP.md) - what is planned next

### Technical specifications ([`docs/spec/`](spec/README.md))

- [PROTOCOL.md](spec/PROTOCOL.md) - the PSI algorithm, linkage keys and the linkage strategies, the self-attested record's place in the exchange, and the result file
- [TERMS_EXCHANGE.md](spec/TERMS_EXCHANGE.md) - role resolution from the record counts, a terms change at the terms exchange, and the protocol-version reconcile
- [LINKAGE_MEMORY.md](spec/LINKAGE_MEMORY.md) - the CSV intake cap, the limits on a round's set and its matched records, what a browser tab can match, and the receive ceiling each party states
- [SINGLE_PASS_CEILING.md](spec/SINGLE_PASS_CEILING.md) - what bounds a single-pass exchange (receiver memory, masking compute, the dataset ceiling), the masking chunks and worker pool both strategies use, and the progress timeout
- [SIGNED_RECEIPT.md](spec/SIGNED_RECEIPT.md) - the signed receipt: the signing identity and certificate pinning, the signed-receipt step, and the verification of a stored receipt
- [DEDUPLICATING_MATCHES.md](spec/DEDUPLICATING_MATCHES.md) - the deduplicating cardinalities: the per-side rules, the association table derived from the exchanged maps, the both-sided table's bound, the disclosure a deduplicating match pays, and the `many-to-many` entity closure
- [FAN_OUT_MATCHING.md](spec/FAN_OUT_MATCHING.md) - matching multiplicity and fan-out matching: the (record, value) incidence, a record's several candidate values for one key and their resolution, the width bound, where the expansion runs, the wire-format deltas, the disclosure a fan-out pays, and the combinations that stay unsupported
- [FAN_OUT_CASCADE.md](spec/FAN_OUT_CASCADE.md) - the cascade realization of fan-out: the per-round candidacy, the per-round grouping a cascade round's frames hold and its checks, the widened mapped-element entry, the normative double-match cases, and what the realization must provide
- [LINKAGE_MESSAGES.md](spec/LINKAGE_MESSAGES.md) - how the linkage rounds' messages are checked and sent: the checks on a partner's index tables, an abort where a round awaits a byte frame, the parts a PSI set, a single-pass message and a list of matched records are sent in, and the still-working frame
- [PSI_C.md](spec/PSI_C.md) - the PSI-C count-only algorithm: its rounds, how the count is computed and reported, its refusals, and what each party learns
- [KEY_EXCHANGE.md](spec/KEY_EXCHANGE.md) - the P-256 authenticated key exchange and the derivation of the WebRTC rendezvous peer ids
- [SHARED_SECRET_ROTATION.md](spec/SHARED_SECRET_ROTATION.md) - how the shared secret is replaced after each run, how a run cut between the two saves heals, and when a secret expires
- [RELAY_CREDENTIALS.md](spec/RELAY_CREDENTIALS.md) - the relay credentials derived from the shared secret, the invitation's relay locator, the registrar and WebSocket relay proofs, and how a relay key is enrolled
- [RELAY_REGISTRAR.md](spec/RELAY_REGISTRAR.md) - the relay registrar's calls and answers, its bounds on a connection, and the limits on enrollment without a token
- [CHANNEL_SECURITY.md](spec/CHANNEL_SECURITY.md) - the application-layer encryption and the authenticated abort marker
- [TRANSPORT_BOUNDS.md](spec/TRANSPORT_BOUNDS.md) - memory bounds on what a hostile server or partner writes for a party to read
- [TRANSPORT_LIVENESS.md](spec/TRANSPORT_LIVENESS.md) - the deadlines that fail a stalled transport operation, and the SFTP heartbeat
- [SFTP_CONNECTION.md](spec/SFTP_CONNECTION.md) - the server-provisioning call, SFTP crash safety, and host-key verification
- [SFTP_SESSION_RECOVERY.md](spec/SFTP_SESSION_RECOVERY.md) - how a dropped SFTP session is re-dialed, and its bounds
- [PARSED_INPUT_BOUNDS.md](spec/PARSED_INPUT_BOUNDS.md) - bounds on a partner's input, the CSV-read ceiling and header sanitation, and the linkage-terms name rule
- [TRANSFORM_REGEX_DIALECT.md](spec/TRANSFORM_REGEX_DIALECT.md) - the linear-time regular expression dialect of partner-authored transforms (its syntax, operation semantics and versioning), and its bounds
- [TRANSFORM_PARAMETER_BOUNDS.md](spec/TRANSFORM_PARAMETER_BOUNDS.md) - the type of each transform parameter, and the bounds on per-row work
- [DISPLAY_ESCAPE.md](spec/DISPLAY_ESCAPE.md) - how partner- and server-chosen text is escaped where it is shown
- [DISPLAY_REDACTION.md](spec/DISPLAY_REDACTION.md) - how private-key material is removed from what is shown, and the length budgets
- [SIGNALING_SERVER_BOUNDS.md](spec/SIGNALING_SERVER_BOUNDS.md) - the bounds the coordination server holds against an unauthenticated client
- [FILE_SYNC.md](spec/FILE_SYNC.md) - the `sftp` and `filedrop` channels: the shared folder as a state machine, file names, and preconditions
- [FILE_SYNC_RUN.md](spec/FILE_SYNC_RUN.md) - how an `sftp` or `filedrop` run goes: its phases, poll interval, errors, writing without renaming, and the waits on a partner
- [FILE_SYNC_MODES.md](spec/FILE_SYNC_MODES.md) - the `sftp` and `filedrop` modes: lock and lockless rendezvous, delete and retain, split directories, the per-run peer id, and how a mismatch between the parties is detected
- [FILE_SYNC_MEMORY.md](spec/FILE_SYNC_MEMORY.md) - the largest set a round holds, the heap the PSI worker runs under, and the memory checks before and during a run
- [WEBRTC_TRANSPORT.md](spec/WEBRTC_TRANSPORT.md) - the `webrtc` channel: rendezvous roles, signaling messages, data-channel framing and close, the ICE list rule, and limits
- [EXCHANGE_RECORD.md](spec/EXCHANGE_RECORD.md) - the exchange record: its files, the commitment scheme, governance metadata, and privacy properties
- [EXCHANGE_FILE.md](spec/EXCHANGE_FILE.md) - the exchange file the web app downloads, its versioning, the invitation channel-binding rule, and key file provisioning
- [INVITATION_TOKEN.md](spec/INVITATION_TOKEN.md) - the invitation token's encoding, fields, size bounds, and the checks on minting and accepting it
- [WEB_ACCEPTANCE.md](spec/WEB_ACCEPTANCE.md) - what the web app shows an accepting party before it consents, the consent gate, the column checks before launch, and the terms the exchange then runs
- [DEFAULT_STANDARDIZATION.md](spec/DEFAULT_STANDARDIZATION.md) - the default cleaning per data type, and the column-name table behind the inferred defaults
- [CANONICAL_ENCODING.md](spec/CANONICAL_ENCODING.md) - the RFC 8785 encoding that receipts, record commitments, and the agreed-terms hash are computed over
- [CREDENTIAL_STORAGE.md](spec/CREDENTIAL_STORAGE.md) - how the key file, signing identity, exchange record, and result CSV are written owner-only and durably
- [MANAGED_EXCHANGE_RECORD.md](spec/MANAGED_EXCHANGE_RECORD.md) - the record a recurring web exchange stores: its fields, what it takes from a command-line configuration, and how an older record is read
- [MANAGED_EXCHANGE_RUNS.md](spec/MANAGED_EXCHANGE_RUNS.md) - what the runs of a recurring web exchange store: the outcome of each run, a change to the agreed terms, the standing condition, and the results a scheduled run keeps
- [MANAGED_DISCLOSURE_ACCOUNTING.md](spec/MANAGED_DISCLOSURE_ACCOUNTING.md) - the accounting of disclosures of a recurring web exchange: the exchange records it keeps, their retention, recovery from an accounting that cannot be read, and the note of a run that filed none
- [MANAGED_EXCHANGE_CUSTODY.md](spec/MANAGED_EXCHANGE_CUSTODY.md) - the custody of a recurring web exchange's secret: the save-before-success order, the one-owner rule, the export file, and importing it back
- [MANAGED_EXCHANGE_SCHEDULE.md](spec/MANAGED_EXCHANGE_SCHEDULE.md) - the schedule of a recurring web exchange: the window arithmetic, catch-up after a sleep, the retries inside a window, and the scheduled lines and command rules (mount paths, PowerShell and pasted-text quoting) of the command-line export
- [CLI_EVENTS.md](spec/CLI_EVENTS.md) - the opt-in `--event-stream` output: framing, event types, error categories, and sanitization
- [CLI_STDOUT_LINES.md](spec/CLI_STDOUT_LINES.md) - the lines `alcove terms apply --dry-run`, `alcove terms update --json`, `alcove signing fingerprint --json`, `alcove config show --json`, `alcove check --json`, and `alcove accept --review-only` print on stdout for a program to read
- [CLI_DOCTOR.md](spec/CLI_DOCTOR.md) - the `alcove doctor --json` document: fields, schema version, status values, checks, and exit codes
- [SERVER_JOB_API.md](spec/SERVER_JOB_API.md) - the console's job API: endpoints and startup rules
- [SERVER_JOB_HANDOFF.md](spec/SERVER_JOB_HANDOFF.md) - what a console exchange hands the operator: the recurring-run hand-off, the partner accept kit, the console's image report, and the signing identity
- [SERVER_JOB_CONNECTIONS.md](spec/SERVER_JOB_CONNECTIONS.md) - a console job's connections: the authored SFTP connection and coordination server, the host-key probe, the relay check, and the secrets mount
- [SERVER_JOB_CONFIGURATION.md](spec/SERVER_JOB_CONFIGURATION.md) - a console job's configuration: request schema, composed CLI configuration, loading and saving the mounted configuration, terms updates, and reading an invitation
- [SERVER_JOB_SUBPROCESS.md](spec/SERVER_JOB_SUBPROCESS.md) - the console's CLI subprocess: working-folder layout, invocations, event relay, exit-code reconciliation, cancellation, and job lifetime
- [DEPENDENCY_PINS.md](spec/DEPENDENCY_PINS.md) - how the pinned packages are versioned, the GitHub Action pin mirror, and the residuals npm's resolver leaves
- [SFTP_STACK.md](spec/SFTP_STACK.md) - the SFTP stack internals and the checklist to re-verify them when `ssh2` or `ssh2-sftp-client` is upgraded
- [WEBRTC_STACK.md](spec/WEBRTC_STACK.md) - the WebRTC stack internals and the checklists to re-verify them when `peerjs`, `peerjs-js-binarypack` or `werift` is upgraded
- [THIRD_PARTY_CODE.md](spec/THIRD_PARTY_CODE.md) - the vendored addon's integrity and provenance controls, the inlined dependencies, and the install-script policy
- [CONTAINER_IMAGES.md](spec/CONTAINER_IMAGES.md) - the standard and FIPS images: dependency pinning, the FIPS provider's CMVP certificate coverage, and the writable and setuid inventories

### Design notes ([`docs/notes/`](notes/README.md))

Tracked, citeable design records: the model behind a mechanism, the options weighed, and the decisions taken. Nothing here binds an implementation; a note points at the spec for the normative rows. Its [index](notes/README.md) lists each note with its status and holds the maturity ladder from `scratch/` up to the formal tiers.

The web application's interface has its own record outside this tree: [`design/web-redesign/`](../design/web-redesign/README.md) holds the chosen redesign as a non-functional HTML mockup, with the framing, the alternatives weighed, and the civic-design sourcing behind it. `apps/web/src/exchange/`, `apps/web/src/web/`, `apps/web/src/recurring/`, and `apps/web/src/console/` implement that direction.

## System architecture

![Component diagram: the library, the applications that supply what it leaves abstract, and the external transport boundary](img/architecture.svg)

One library, the packages under `packages/`, holds the protocol; the web and command line applications supply what it leaves abstract - the transport channel (`MessageConnection`) and the PSI compute backend (`PsiEngine`). The console runs the command line application, and those two ship in one Docker image. [DESIGN.md](DESIGN.md) narrates this architecture; the [spec tier](spec/README.md) holds the wire-level detail.

To revise this diagram or add another figure to the docs, follow the `doc-figure` skill ([`.claude/skills/doc-figure/SKILL.md`](../.claude/skills/doc-figure/SKILL.md)).
