---
title: "Alcove"
author: "Vincent Dorie"
---

# Overview

The goal of this project is to facilitate secure inter-agency data sharing of administrative records. This is accomplished by executing a privacy-preserving record linkage (PPRL) protocol based on private set intersection (PSI). A base implementation of PSI executes a cryptographic protocol between two parties who each have lists of strings and reveals to one or both parties the elements they have in common. Two parties can use it repeatedly to identify which of several statistical linkage keys they share, generating an association map between each party's matched elements, and can then exchange additional data elements for their common members. Alternatively, the parties can run a private set intersection cardinality (PSI-C) protocol to learn only the number of members they have in common (qualified in [SECURITY_DESIGN.md](SECURITY_DESIGN.md#count-only-exchanges)). PSI-C is a selectable algorithm alongside PSI; the count-only shape rules it runs under are specified in [PSI_C.md](spec/PSI_C.md).

Alcove works in a browser without additional software, and data flows only through the channel the exchange uses. A command line application performs the same functions and integrates with an organization's own infrastructure.

This document covers the project overview, architecture, the channels an exchange runs over, exchange specification summary, and high-level user journey. It does not cover the PSI protocol details (see [PROTOCOL.md](spec/PROTOCOL.md)), the threat model and authentication design (see [SECURITY_DESIGN.md](SECURITY_DESIGN.md)), running the supporting services (see [DEPLOYMENT.md](DEPLOYMENT.md)), or the CLI command reference (see [CLI.md](CLI.md)). Intended readers are program officers, evaluators, and new contributors.

# Exchange specification

The parameters necessary to execute an exchange are written into JSON or YAML documents supplied to an application. The components of an exchange specification include: the linkage terms which describes what will be exchanged and how, connection information which describes where the exchange will take place, metadata that describes the fields and their roles, and data cleaning transformations which provide convenience for low-tech users. See [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md) for the full reference covering all fields, types, constraints, and examples for each of these four components.

# Architecture

The linkage protocol, exchange agreements, and communication layer described in this document are built into a single library whose functionality is exposed to users through three applications: a public web application delivered in the browser, a command line application, and a local console that puts a browser-based management interface in front of the command line application. Their sources are `apps/web`, `apps/cli` and `apps/console`; the console's page is built from `apps/web`. What two of them share is a package under `packages/`.

Exchange parameters set in the web application can be exported and handed to IT staff, who automate the exchange with the command line application.

## The library

The library is divided among the packages under `packages/`, one subject to a package. It includes the base PSI function, linkage term verification, input ingestion and cleaning, linkage key generation, and the execution of the linkage algorithms over PSI. The library also generates a [self-attested exchange record](spec/EXCHANGE_RECORD.md) at the end of each exchange -- a local, unsigned record of what was exchanged that a party can retain for its own disclosure records. A separate signed receipt, from which a third party can check that both parties agreed to the same terms, is an opt-in mode, selected through the configuration's `signing` block and checked with `alcove record verify` (see [Receipt signing keys](SECURITY_DESIGN.md#receipt-signing-keys)). The various libraries that are run-time dependent, such as communication channels and cryptography, are abstracted over and need to be supplied by specific applications.

## Command line application

The command line application enables the automation of all exchange operations and can be integrated into data transformations. Recurring exchanges are run by external schedulers or orchestrators ([Scheduling the run](CLI.md#scheduling-the-run)). The application is distributed as a Docker image, the recommended default, with a default working directory of `/work`; users mount their exchange directory there so that configuration, credentials, and data files are all accessible within the container. For a Windows computer with no container engine there is an install without one, which gives up the container's confinement ([NATIVE_INSTALL.md](NATIVE_INSTALL.md)). A CLI party and a browser party exchange over WebRTC through the shared peer-coordination server (`alcove exchange` on a `channel: webrtc` configuration). No WebSocket-to-TCP proxy is involved: that prerequisite is for a browser reaching a TCP service such as an SFTP server, and the command line application opens its sockets itself ([DEPLOYMENT.md](DEPLOYMENT.md#websocket-to-tcp-proxy)).

## Web application

The web application is the browser-based, install-free entry point for conducting an exchange. When this browser holds recurring (managed) exchanges, the home route is the operator's list of them, from which one is run again without a new invitation. Otherwise, including in a browser that cannot store recurring exchanges, home is the start page for setting up or accepting a one-off exchange. The recurring-exchange list is always reachable at its own route, whose empty state offers setting one up, accepting a recurring invitation, or restoring one from a backup file. Verifying a receipt and starting with built-in synthetic sample data are secondary entries on the start page. Files are read and processed in the browser; nothing leaves the machine except the protocol traffic of an exchange the operator has consented to.

The web application is an equal partner to the command line application. A web party pairs with a command line party on the same terms, and a capability the command line application gives a party is not withheld from the web application to save work; a gap between them is at most an interim, stated limit, with one exception: a shared-folder exchange. The project owner, 2026-11-30: "I want the web app to be an equal partner to the CLI."

The exception is decided, not interim: the web application does not run a shared-folder exchange, and points people to the console or the command line. In the runs measured, a browser's access to a folder did not give an exchange what it needs: Chrome on a Mac reported a file written to a network share that held nothing, Chrome on Windows was often refused when it replaced a file the partner was reading, and neither could create a file exclusively ([what was measured](notes/browser-shared-folder.md)). The question is reopened if an agency asks for it.

The public web application is a static site: its server only delivers the code. The peer-coordination server is a service of its own and stays apart from it ([DEPLOYMENT.md](DEPLOYMENT.md#coordination-server)).

Starting an exchange walks the inviter through a short flow: choose your data file, decide how records are matched and which columns are shared, then review and create the invitation. Data cleaning, the matching keys, and an optional legal agreement can be set within the flow; their defaults are derived from the chosen file. Creating the invitation produces a single-use deep link to send to the partner out of band; the inviter then waits for the partner to connect and watches the exchange run. For WebRTC the exchange runs between the two browsers over a peer-to-peer connection. For SFTP it runs in the browser too, as either party, one-off or recurring, through an SFTP relay the SFTP server's operator runs, since a browser cannot open a TCP connection ([DEPLOYMENT.md](DEPLOYMENT.md#websocket-to-tcp-proxy)). The browser does not run a shared-folder exchange: for one, or for an SFTP exchange the operator prefers to run from the command line, the flow produces a downloadable exchange file that the command line application runs.

Accepting an invitation opens the partner's deep link and walks the acceptor through reviewing the invitation's terms, consenting to them (an explicit acknowledgement and a typed name, with the inviter's legal agreement shown when one is attached), confirming which of the acceptor's own columns take part, and running the exchange. The invitation's secret travels in the link's URL fragment and is never sent to a server; the two parties meet through the PeerJS coordination server the web application is built to use, deriving their peer identifiers from that shared secret.

Verifying a receipt checks a completed exchange's self-attested record against its verification keys, entirely in the browser, so a party can confirm its own disclosure record without uploading anything.

## Web console

The web console is a browser-based management interface for the command line application, served on the operator's own machine and not shared beyond that host. It writes the configuration and supplies the arguments, and conducts a single SFTP, shared-folder, or WebRTC exchange by invoking the CLI as a subprocess: from an invitation the operator authors or accepts, or, when both parties already agreed on a server out of band, from a "Quick exchange" with no invitation and terms inferred from each party's own file (see [CONSOLE.md](CONSOLE.md)).
The console works on one working directory at a time, a mount in the container or a folder the operator picks in the Windows install without one, holding that one exchange's configuration, secret, input, and results. It is not a directory of saved connections, a scheduler or recurring-exchange manager (recurring exchanges live in the web application, and the command line application is scheduled from the command line), a manager of many exchanges at once, or a network service that fronts the operator behind an access-control perimeter. The published Docker image and the Windows install run the console when started with `serve`. How it is enabled and deployed is in [CONSOLE.md](CONSOLE.md), the single-operator trust invariant and what violates it in [SECURITY_DESIGN.md](SECURITY_DESIGN.md#single-party-console-trust-boundary), and the server-side job API's wire contract in [SERVER_JOB_API.md](spec/SERVER_JOB_API.md), [SERVER_JOB_CONNECTIONS.md](spec/SERVER_JOB_CONNECTIONS.md), [SERVER_JOB_CONFIGURATION.md](spec/SERVER_JOB_CONFIGURATION.md), and [SERVER_JOB_HANDOFF.md](spec/SERVER_JOB_HANDOFF.md).

## Channels

Three communication channels are supported:

* Peer-to-peer using WebRTC - a protocol primarily used by browsers to communicate with each other, for example in video calls. Behind corporate firewalls and Network Address Translation (NAT), a connection usually needs a supporting server to help establish it or to relay its traffic (see [STUN/TURN](DEPLOYMENT.md#stunturn)).
* SFTP - an SFTP server one partner already runs is used as a message-passing channel, through polling and a synchronization protocol, with a short delay for each message. The number of messages does not depend on the size of the datasets, so the delay is a fixed cost.
* Shared-folder - a directory both parties can access, for example an NFS or SMB network share provisioned by IT, or a folder backed by an SFTP server and mounted locally. The same file-based polling and synchronization protocol used for SFTP is applied directly to the mounted path. No supporting service is required beyond read/write access to the shared folder. One party can use a shared folder synchronized to a directory served by an SFTP server to which the other party connects.

The configuration block each channel takes, one runnable example apiece, is in [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md#connection-blocks-by-channel).

## Synchronization

The protocol requires both parties to execute it at the same time. For a new exchange where one party may "invite" the other, the inviter can listen for the other partner to respond. For scheduled exchanges, which party shows up first is arbitrary and in order to execute the protocol there needs to be a way of resolving who will "speak" first and who will "listen".

For WebRTC, this is solved by the role each party has from the invitation: the inviter listens and the acceptor dials, whichever starts first ([WEBRTC_TRANSPORT.md](spec/WEBRTC_TRANSPORT.md#roles)). For SFTP, an implementation has been written that utilizes the uniqueness of file handles and catching server errors to handle rare race conditions ([FILE_SYNC_RUN.md](spec/FILE_SYNC_RUN.md#phase-1----rendezvous-lock-path)).

# User journey

A user should be able to *invite* someone to conduct an exchange, *accept* an extended invitation, and *exchange* data for previously arranged details. The bare minimum necessary to conduct an exchange is an *input* file and a *location*, although most exchanges will also use a *shared secret* and want to save the *output*. Linkage terms, connection details, metadata, and data cleaning transformations form further exchange parameters.

For the rest of this section we describe use cases as in the command line application. The application provides eleven explicit subcommands - `init`, `invite`, `accept`, `terms` (whose `terms update` and `terms apply` change an established partnership's linkage terms without a new shared secret), `config` (whose `config show` prints the configuration file's settings, `config set` changes this party's own settings in it, and `config move-key` moves the key file into Vault), `check` (which checks that the configuration's files, folders, and signing key can be used here, without running an exchange), `exchange`, `signing` (whose `signing fingerprint` shows this party's signing-certificate fingerprint), `record` (whose `record verify` checks a stored exchange record or signed receipt), `relay` (whose `relay enroll` enrolls an exchange's relay key at the registrar of the relay this party operates, and whose `relay check` checks that this host reaches a WebRTC exchange's relay), and `doctor` (which checks a network shared folder or the Vault key store before an exchange is attempted, and whose `doctor host-key` reads an SFTP server's host-key fingerprint) - alongside a quick exchange mode in which both parties run the same command against a shared server without specifying a subcommand. The full command inventory and behavior is in [CLI.md](CLI.md). Web application versions implement the same functionality with an appropriate graphical user interface and use browser storage instead of the file system.

A typical first exchange of a recurring relationship begins with one party generating an invitation with `alcove invite` and securely transmitting it to their partner out-of-band. The partner accepts with `alcove accept`, which establishes the shared configuration and key on both sides. Both parties then run `alcove exchange` to conduct the data exchange. Subsequent exchanges use `alcove exchange` with the stored configuration and shared secret, requiring no further coordination. After any successful exchange the shared secret is rotated. As a one-step alternative, parties can run `invite` and `accept` with a server URL as an argument, in which case acceptance leads to immediately conducting an exchange, unless `--no-run` is given or the configuration does not send a column the invitation requests, when it writes the configuration and stops.

Two invitation flows are supported: an offline flow where no server is involved and a server-coordinated flow where a server address is used for coordination and is given to both parties. In the server-coordinated flow, setup and exchange happen in one step: the inviter waits for the acceptor to respond, and both parties exchange immediately on acceptance.

| Intent | Invocation |
|---|---|
| Quick exchange (both parties) | `alcove URL input.csv` |
| Generate a config file for editing | `alcove init [URL] [input.csv]` |
| Start a recurring exchange relationship (offline) | `alcove invite --identity IDENTITY [input.csv]`, then share the invitation out-of-band |
| Start a recurring exchange relationship and exchange (server-coordinated) | `alcove invite --identity IDENTITY URL input.csv`, then share the invitation; the exchange runs on acceptance |
| Accept an offline invitation | `alcove accept --identity IDENTITY INVITATION [input.csv]` |
| Accept a WebRTC invitation and exchange | `alcove accept --identity IDENTITY INVITATION input.csv` |
| Accept a server-coordinated invitation and exchange | `alcove accept --identity IDENTITY URL INVITATION input.csv` |
| Recurring exchange | `alcove exchange input.csv` |
| Quick exchange, establish recurring relationship (both parties) | `alcove --save URL input.csv` |
| Re-establish after lost secret | The inviting party removes its key file and runs `alcove invite`; the other runs `alcove accept`, which replaces its key in place |

If only one party uses `--save` during a quick exchange, no shared secret is established; see [Bootstrapping a shared secret](SECURITY_DESIGN.md#bootstrapping-a-shared-secret) for the full set of outcomes.

For full documentation of each subcommand, configuration files, and invitations, see [CLI.md](CLI.md); for recovery procedures, see [WHEN_A_RUN_FAILS.md](WHEN_A_RUN_FAILS.md#recovery).

# Possible extensions

## Multiple potential matches

The deterministic cascade requires that each linkage key be precise enough to produce only definitive matches. This rules out pairing algorithms that score or threshold matches across multiple keys. Doing so requires running PSI on keys that may produce non-definitive matches, revealing information about individuals who are not in the final intersection.

Threshold and weighted scoring approaches could be supported without this privacy cost using secure multi-party computation (MPC) to evaluate match scores over encrypted data, never exposing intermediate per-key match results. This would substantially increase protocol complexity and is left as a potential future extension.

## SSH as a replacement for SFTP

Communication over SFTP requires polling for messages, which adds latency. Where both parties can reach a shared SSH server, SSH channels - bidirectional byte streams that need no polling - could replace it: the parties would establish order through the server's SFTP subsystem, or through a shell primitive such as `mkdir` where remote commands are permitted, then pass messages over SSH channels. Such a transport must satisfy the message-delivery contract in [WEBRTC_TRANSPORT.md](spec/WEBRTC_TRANSPORT.md#message-delivery-and-teardown).

This is not pursued: on real data sets latency is not the bulk of the time, and polling faster trips servers' attack prevention. A CLI exchange that needs no polling runs over WebRTC.

## WebSocket relay

A WebSocket relay is built. It carries a WebRTC exchange for two parties whose network blocks the WebRTC connection and TURN but passes a WebSocket on port 443: each party opens one `wss://` connection to the relay, which pairs the two connections of one exchange and forwards their messages. The relay terminates TLS and reads the WebSocket frames; the application-layer encryption both applications apply keeps the exchange's contents from it, apart from the key-exchange handshake frames that set that encryption up. What its operator can observe is in [PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe).

- **When a run uses it.** A run connects to each WebSocket relay it lists as it starts waiting for its partner, and moves the exchange onto one only when no WebRTC path opens or the relay reports that the partner has already moved there ([WEBRTC_TRANSPORT.md](spec/WEBRTC_TRANSPORT.md#falling-back-to-the-websocket-relay)). Nothing checks that report, so a relay can move an exchange onto itself ([WEBSOCKET_RELAY.md](spec/WEBSOCKET_RELAY.md#pairing-and-the-start)).
- **What admits a party.** A proof made from the exchange's shared secret, checked against the relay key the relay's registrar or its owner enrolled for the exchange, as for the TURN relay ([RELAY_CREDENTIALS.md](spec/RELAY_CREDENTIALS.md#the-websocket-relay-proof)).

## Other applications

The hosted web application is an installable progressive web app: it ships a web manifest and an app-shell service worker, so once installed its shell and recurring-exchange list render with no network. Installation gives an unattended recurring exchange a runtime to run in ([Installing the app](MANAGED_EXCHANGE.md#installing-the-app)).

# License and disclaimer

Alcove is free, open-source software released under the [Apache License, Version 2.0](../LICENSE.md) and will remain available at no cost. It is provided "as-is," without warranty of any kind, express or implied, including without limitation any warranties of merchantability, fitness for a particular purpose, or non-infringement. The full warranty disclaimer and limitation of liability appear in sections 7 and 8 of the Apache License.

Agencies evaluating Alcove for operational use are responsible for their own risk assessments, authority-to-operate (ATO) determinations, and compliance reviews under applicable federal, state, or local regulations. The project documentation -- including this document, [SECURITY_DESIGN.md](SECURITY_DESIGN.md), [PROTOCOL.md](spec/PROTOCOL.md), and [COMPLIANCE.md](COMPLIANCE.md) -- is intended to support those reviews, not to substitute for them.

# See also

- [PROTOCOL.md](spec/PROTOCOL.md) - PSI algorithm details and post-linkage steps
- [PSI_C.md](spec/PSI_C.md) - PSI-C algorithm details
- [SECURITY_DESIGN.md](SECURITY_DESIGN.md) - threat model, authentication design, and channel security
- [DEPLOYMENT.md](DEPLOYMENT.md) - operating the supporting services
- [CLI.md](CLI.md) - full CLI command reference and configuration guide
- [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md) - complete exchange reference
- [COMPLIANCE.md](COMPLIANCE.md) - data classification, and where each compliance question is answered
