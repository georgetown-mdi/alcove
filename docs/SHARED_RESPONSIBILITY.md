---
title: "Alcove Deployment Model and Shared Responsibility"
review_owner: "Alcove maintainers"
last_reviewed: "2026-12-30"
---

# Deployment model and shared responsibility

This document names what the project operates and what the deploying agency operates, separately for the two deployments.

It is not a certification, an attestation, or a contract. It describes how Alcove is built and deployed; the deploying agency remains responsible for its own risk assessment and authorization ([COMPLIANCE.md](COMPLIANCE.md)).

## Alcove is not a hosted service

The deploying agency decides what data Alcove processes, and the project never receives that data in readable form. What the project runs is covered in [Hosted web application](#hosted-web-application) below. Nothing in either deployment asks an agency to register, checks a license, or reports usage, and the one update check is the web application's request to the site that served it for a new version of its own code, and the open page of a recurring exchange's request to that site for one small static file, sending no data, every 15 seconds ([PRIVACY.md](../PRIVACY.md#hosted-web-application); [MANAGED_EXCHANGE.md](MANAGED_EXCHANGE.md#what-works-with-no-network)).

The hosted web application, its coordination server, and the project's relays are optional. An agency can run its exchanges over SFTP or a shared folder without them, or host the same services itself. If an exchange does not use them, the project receives no data about it.

[PRIVACY.md](../PRIVACY.md#the-projects-role) states what the project keeps when they are used, and is the authority on what the project collects, transmits, and retains.

## The two deployments

The split differs by deployment. Read the section for the deployment in question.

One responsibility precedes both and is the same in each: the decision to disclose -- its legal basis, the data sharing agreement behind it, and which columns are designated for disclosure -- together with the risk assessment, the privacy impact assessment, and the authorization that cover it. Alcove conducts the exchange the two parties configured and makes no determination about whether a disclosure is lawful ([COMPLIANCE.md](COMPLIANCE.md)).

### Container deployment (CLI and local console)

Both deployments are suitable for real exchanges. This one runs every component on infrastructure you control.

- **The project operates no part of it.** The container runs on hardware the agency controls, connects only to the endpoints the exchange's configuration names, plus Google's public STUN server for a WebRTC exchange that names no STUN server and, for an invitation made at a web app's address, one read of that app's public `/alcove.json` ([PRIVACY.md](../PRIVACY.md#container-deployment-cli-and-local-console)), and no component of it reports back.
- **No agency data is transmitted to, stored on, or accessible from project-operated infrastructure** -- an exchange over SFTP or a shared folder touches none, and a WebRTC exchange touches it only where it uses the project's coordination server or relays ([PRIVACY.md](../PRIVACY.md#container-deployment-cli-and-local-console)). Otherwise the project receives no data, no metadata, and no record that an exchange took place.
- **Even the registry the image comes from is not project-operated.** It is a public one ([PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe)).

The local console is part of this deployment rather than a hosted one: it rides in the same container, served over loopback to the operator's own machine ([CONSOLE.md](CONSOLE.md#reachable-only-where-you-publish-it)).

### Hosted web application

- **Status: suitable for real exchanges, including important one-off ones.** The project operates it on a best-effort basis, with no uptime commitment. Its relays pause, and then its host stops, past a [limit on traffic](SERVICE_FACT_SHEET.md#traffic-limits).
- **This is the one deployment where the project operates infrastructure at all**: the coordination server the application connects through, the TURN relay, the WebSocket relay, and the relay registrar, all on one host of the project's own on AWS in `us-west-2`.
- **What that infrastructure receives:** connection metadata, and from the registrar an exchange id and a relay key derived from the shared secret. When an exchange uses the project's relay is in [PRIVACY.md](../PRIVACY.md#hosted-web-application), and what each service receives and keeps in [SERVICE_FACT_SHEET.md](SERVICE_FACT_SHEET.md#what-each-service-sees-and-keeps).
- **The inviting user can keep the project's coordination server out.** An exchange uses the coordination server its invitation names. A user who names their own coordination server in an invitation's Connection settings creates an invitation naming it, and both parties of that exchange contact it rather than the project's ([WEB_APP.md](WEB_APP.md#connection-settings)). Choosing and operating that server, and what it logs, are then the agency's. An invitation already sent keeps the server it named. A saved exchange keeps its server until its inviter changes it in the exchange's Connection settings and re-invites ([MANAGED_EXCHANGE.md](MANAGED_EXCHANGE.md#connection-settings)).
- **Third parties serve the pages and answer STUN.** Cloudflare Pages delivers the application code under Cloudflare's own retention, and carries none of the coordination server's traffic. Each release, and each push to `main` that deploys production between releases, publishes a signed manifest of the files it deploys, to compare against what the site serves while it serves that build ([VERIFYING_A_RELEASE.md](VERIFYING_A_RELEASE.md#hosted-web-application)). A party who cannot trust the host to deliver that code runs the container instead ([RUNNING_THE_CONTAINER.md](RUNNING_THE_CONTAINER.md#docker-deployment)). Google's public STUN server is contacted where the run lists no STUN server: neither the invitation nor the exchange's own Connection settings name one, or the only one named is the project relay's and the exchange's Allowed relays leave its TURN relay out, since the run lists that server where the site's build names it and the exchange uses the relay ([PRIVACY.md](../PRIVACY.md#hosted-web-application)).
- **The project's two domains,** their redirects and their certificates are in [SERVICE_FACT_SHEET.md](SERVICE_FACT_SHEET.md#domains-and-certificates).
- **What it does not receive is the exchange:** not its content, the input file, the linkage identifiers, the shared secret, the agreed terms, or any record of what was linked. Matching happens in the browser ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#egress-hardening-and-its-limits)), and the exchange is end-to-end encrypted under the application-layer encryption keyed by the two parties' shared secret ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#channel-security)).

An agency that deploys the web application on its own infrastructure takes every project-side row of the hosted table below.

## Responsibility split: container deployment

| Area | The Alcove project | The deploying agency |
|------|---------------------|----------------------|
| Infrastructure and network controls | Publishes the container image and documents how to restrict its outbound network access ([RUNNING_THE_CONTAINER.md](RUNNING_THE_CONTAINER.md#restricting-the-containers-outbound-network-access)). Operates no infrastructure an SFTP or shared-folder exchange touches; a WebRTC exchange can use its coordination server and relays ([PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe)). | All of it: the host, the container engine, the network path, egress rules, and the SFTP server or shared folder the two parties rendezvous through. Alcove requires no particular SFTP server and provides none ([DEPLOYMENT.md](DEPLOYMENT.md#sftp-server)). |
| Host and OS hardening | Ships the image running unprivileged as uid 1000, with its program files owned by root ([RUNNING_THE_CONTAINER.md](RUNNING_THE_CONTAINER.md#the-user-the-image-runs-as)). | The host operating system and its patching, the container engine's configuration, and the ownership and permissions of every mounted directory. |
| Identity and access | The exchange's own authentication: a pre-shared secret and an authenticated key exchange for recurring exchanges ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#authentication)), and SFTP host-key verification whose no-pin default is fail-closed ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#transport-layer-authentication)). No accounts, no login, no directory integration. | Who may log into the host and run the container; the SFTP accounts, their per-exchange directory permissions, and a separate account per party ([DEPLOYMENT.md](DEPLOYMENT.md#shared-folder-checklist)); and sending the shared secret and the host-key fingerprint to the partner out of band. |
| Encryption in transit | Wraps every recurring exchange in application-layer AES-256-GCM keyed from the key exchange, with the stated exceptions; a quick exchange relies on the transport alone ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#channel-security)). | The transport beneath it: the SSH server's configuration and the access controls on a shared folder. Constraining SSH negotiation to approved algorithms is a connection setting the agency applies ([FIPS_SFTP_PROFILE.md](FIPS_SFTP_PROFILE.md)). |
| Encryption at rest | None. Alcove applies owner-only access control rather than encryption: the key file, signing key file, exchange records, and result CSV are written unencrypted at owner-only permissions ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#key-file-security)). | At-rest confidentiality in full -- storage or full-disk encryption on the host and on any backup medium ([COMPLIANCE_CONTROLS.md](COMPLIANCE_CONTROLS.md#nist-sp-800-53), SC-28). |
| Backup and recovery | Documents that a backed-up shared secret must hold the same owner-only restrictions as the original, and that re-invitation is the recovery when no backup exists ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#backup)). Provides no backup mechanism and holds no copy of anything. | Backing up, restoring, and protecting the key file, signing key file, configuration, input, and results, and the media those backups live on. |
| Data retention and disposal | Retains nothing. In the default mode the exchange deletes each file it has consumed; in retain mode it leaves the whole transcript in the shared folder, and nothing removes it afterwards ([DEPLOYMENT.md](DEPLOYMENT.md#shared-folder-checklist)). | Retention and disposition of the input, the result CSV, the exchange records, and the shared folder's contents, including clearing a retain-mode transcript. The exchange record can hold a self-facing pointer to where the result was filed and under what schedule ([COMPLIANCE_PRIVACY_LAWS.md](COMPLIANCE_PRIVACY_LAWS.md#hipaa-considerations)). |
| Logging and monitoring | Writes operational logs to the container's own output, designed to hold no PII ([PRIVACY.md](../PRIVACY.md#what-alcove-retains-on-your-systems) lists what they hold). Emits no telemetry and receives no logs. | Collecting, storing, protecting, and monitoring those logs; reviewing output before forwarding it to a third-party logging service; and alerting on a failed or missed exchange. |
| Incident response | Coordinated vulnerability disclosure on the timeline in [SECURITY.md](../SECURITY.md#reporting-a-vulnerability), with advisories and CVE assignment where applicable, and a documented compromise response for a leaked shared secret ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#compromise-response)). An incident on the coordination server or relays it runs, which a WebRTC exchange can use, takes the procedure the hosted table below describes ([INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md#incidents-on-a-project-run-service)). | Detection and response in its own environment, executing the compromise response with the partner, any breach notification it owes, and applying patched releases. |
| Patching and supply chain | Signed release tags, Cosign-signed images holding a SLSA build provenance attestation, a CycloneDX SBOM per release ([COMPLIANCE_CONTROLS.md](COMPLIANCE_CONTROLS.md#release-integrity)), and security patches for the current and previous major release ([SECURITY.md](../SECURITY.md#supported-versions)). | Verifying those signatures before deploying, tracking releases, and scheduling the upgrade ([VERIFYING_A_RELEASE.md](VERIFYING_A_RELEASE.md)). |

**The local console adds one operator-side control.** Its job API has no authentication. What it is reachable from is decided by the container's publish binding and the host firewall, both the agency's ([CONSOLE.md](CONSOLE.md#reachable-only-where-you-publish-it)); the trust invariant and what violates it are in [SECURITY_DESIGN.md](SECURITY_DESIGN.md#single-party-console-trust-boundary).

### Without a container, on Windows

The [native install for Windows](NATIVE_INSTALL.md) runs the command line and the console with no container engine.
The container image is the recommended default.
The Windows installer is a preview, and the project does not audit this install.
Where the table above relies on the container, the agency has this instead ([what you give up](NATIVE_INSTALL.md#what-you-give-up)):

- **Confinement.** Alcove can reach every file the Windows account running it can reach, and whatever network the computer allows. Which account runs it, and what that computer can reach, are the agency's to restrict.
- **Program files.** That account can change them, unless Alcove is installed for every user.
- **Patching.** Alcove does not update itself: the agency installs each newer version. The installer is not signed.
- **FIPS and the matching engine.** There is no validated FIPS module, and the matching engine's compiled code is not compared with a rebuild from source; its build provenance is checked.
- **The console.** It does not ask who is connecting. Run it only on a computer that one person alone uses; on a shared Remote Desktop or virtual-desktop host, use the command line.

## Responsibility split: hosted web application

| Area | The Alcove project | The deploying agency |
|------|---------------------|----------------------|
| Infrastructure and network controls | Operates the coordination server, the TURN relay, the WebSocket relay, the relay's registrar, and the TLS front in front of the coordination server, on one host of its own ([DEPLOYMENT.md](DEPLOYMENT.md#hardening-the-coordination-server)). The application's pages are served by Cloudflare Pages, a third party the project configures rather than operates; Cloudflare keeps its own request records under its own retention. Operates no SFTP server and no SFTP relay. | The network path from its own endpoints, and any egress or proxy controls it applies to them. For an SFTP exchange the browser runs against a server the agency operates, that server and the SFTP relay in front of it, with its allowed origins and TLS, and the server's algorithms and sign-in methods a browser needs ([DEPLOYMENT.md](DEPLOYMENT.md#websocket-to-tcp-proxy)). |
| Host and OS hardening | The hosting platform and the application it serves. | The endpoint the browser runs on -- operating system and browser patching, disk encryption, screen lock. All data handling happens there. |
| Identity and access | No accounts, no registration, no cookies, and no login of any kind. Exchange authentication is the same authenticated key exchange the container runs. | Who may use the device and the browser profile, and sending the invitation -- which contains the secret that authenticates the exchange -- over a trusted channel ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#invitation-contents-and-confidentiality)). |
| Encryption in transit | The application's pages are served over HTTPS by Cloudflare, which terminates that TLS session. The coordination server is served over HTTPS by the project's own TLS front on its host; Cloudflare does not carry that traffic. The exchange itself is end-to-end encrypted under the application-layer encryption keyed by the two parties' shared secret, which neither Cloudflare nor the coordination server holds, over WebRTC DTLS, or over SSH through the SFTP relay in front of the server for an SFTP exchange the browser runs; the relay forwards SSH it cannot read ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#channel-security)). | The network path from its own endpoints to the coordination server and to the partner. For an SFTP exchange, the SFTP server's host key, which the browser shows for the operator to confirm where no fingerprint was entered: once per page for a one-off invitation, and once for a saved exchange, which keeps the key. The sign-in: the password typed or the private key file chosen, which the browser keeps only for a saved exchange and only where the operator chooses to save it, a password readable by anyone who can open the browser profile ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#a-saved-sftp-sign-in-at-rest)). Which SFTP relay the browser dials, its own or the one the invitation names: only that host-key check stops a relay that puts another server in the real one's place. Choosing a relay, if it uses one, in the exchange's Connection settings; every relay an exchange lists learns the party's address ([PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe)). |
| Encryption at rest | No agency data is stored on project infrastructure, so there is nothing there to encrypt. A managed (recurring) exchange persists its record -- including the rotating shared secret -- in browser storage on the operator's own device, where the at-rest posture is weaker than the CLI's owner-only key file: the store has no owner-only mode, and any script running in the origin can read it ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#hosted-at-rest-threat-model-for-managed-exchanges)). | Device-level protection for that storage: full-disk encryption, browser-profile hygiene, and removing the managed exchange when the partnership ends ([MANAGED_EXCHANGE.md](MANAGED_EXCHANGE.md#removing-a-managed-exchange)). |
| Backup and recovery | Holds no copy of anything to restore. Re-invitation is the documented recovery for a lost or suspect secret. | Everything on the device, and one hazard specific to it: a browser-profile backup, a VM snapshot, or an exported credential file can silently re-arm the secret it captured ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#rollback-at-rest-copies-can-silently-resurrect)). |
| Data retention and disposal | Keeps one log, the system journal of the coordination server's host, which deletes each entry about 90 days after the newest entry in its file: connection metadata, and no exchange content, input data, or record of what was linked. Not claimed: Cloudflare's records of page requests, kept under Cloudflare's own retention. [SERVICE_FACT_SHEET.md](SERVICE_FACT_SHEET.md#what-each-service-sees-and-keeps) lists each log's fields and retention. | The input file, the result file, and any managed-exchange record on the device. Removing the managed exchange erases its stored record ([MANAGED_EXCHANGE.md](MANAGED_EXCHANGE.md#removing-a-managed-exchange)). |
| Logging and monitoring | Operates and monitors the hosted service itself. What the coordination server's log records is in [SERVICE_FACT_SHEET.md](SERVICE_FACT_SHEET.md#coordination-server). | Any monitoring of its own exchanges. The project provides no per-agency audit feed and no exchange history. |
| Incident response | The same disclosure process as above. For an incident on a service it runs -- a compromised host or credential, a deploy that serves unintended code, or a service that keeps more than documented -- the procedure in [INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md#incidents-on-a-project-run-service), with no response time set. | Incidents in its own environment, including a lost or compromised device holding a managed exchange's secret; treat a captured export or profile copy as a captured token ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#compromise-response)). |
| Patching and supply chain | Maintains and deploys the hosted application; there is no package for the agency to install or patch. No analytics or tracking scripts are served, and the pages load no script, style, or font from a third-party host; Cloudflare Pages, named above, is the one third party in the delivery path. | The browser's own patching, and any extension or endpoint agent running in it. The in-browser data-handling property is a reviewed property of the codebase, not one the browser enforces against an injected script ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#egress-hardening-and-its-limits)). |

## Third-party supporting services

An exchange relies on services operated by one of the parties, by the project, or by a third party, depending on the channel and the deployment. Who operates a service is who answers for it. By default none of them sees the identifiers used for matching, which are not sent unless an operator marks a linkage column for sending ([PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe)).

| Supporting service | Typically operated by | What it can observe |
|--------------------|----------------------|---------------------|
| Page hosting (Cloudflare) | Cloudflare, which serves the hosted web application's pages through Cloudflare Pages for the project; not present when the agency deploys the web application itself | [PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe) |
| Coordination host (AWS) | Amazon Web Services, which provides the infrastructure the project's coordination server, TURN relay, WebSocket relay, relay registrar, and TLS front run on; not present when the agency deploys the coordination server itself | [PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe) |
| Peer coordination (signaling) | The project, for the hosted web application, unless the invitation names another server, such as one the inviting user named in the invitation's Connection settings; the agency, if it deploys the web application itself or names its own server there; or a public third-party service the agency points at | [PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe) |
| STUN | A third party: Google's public STUN server where the run lists no STUN server: neither the configuration, the invitation, nor the exchange's own Connection settings name one, or the only one named is the project relay's and a browser exchange's Allowed relays leave its TURN relay out; the project, for an exchange that uses the project's relay on a hosted site whose build names the relay's STUN server; otherwise whoever runs the STUN servers they name | [PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe) |
| TURN relay | Whoever the agency configures, in the container deployment's connection block or in the exchange's Connection settings; commonly a commercial ICE service. The project runs one at `turn.alcoveproject.org`, used on the terms in [PRIVACY.md](../PRIVACY.md#hosted-web-application) | [PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe) |
| WebSocket relay | Whoever the agency configures, in the container deployment's `connection.websocket_relay` or in the exchange's Connection settings; no commercial service runs this relay. The project runs one at `relay.alcoveproject.org`, on the same terms as its TURN relay | [PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe) |
| Shared SFTP server or shared folder | One of the two parties, or a third party both trust | [PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe) |
| SFTP relay | Whoever runs it in front of the SFTP server, usually the server's operator: the browser party's own organization, or its partner's where the partner's invitation names the relay; never the project | [PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe) |
| Container registry | A public registry the project does not operate | [PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe) |

## What this document does not cover

- **A security questionnaire's usual questions** -- hosting, access, uptime, subprocessors, encryption, FIPS 140, and authorizations: [COMPLIANCE.md](COMPLIANCE.md#where-a-reviewers-usual-questions-are-answered). Vulnerability reporting and the patch commitment: [SECURITY.md](../SECURITY.md).
- **Each service the project runs** -- who uses it, what it sees, and what it logs: [SERVICE_FACT_SHEET.md](SERVICE_FACT_SHEET.md).
- **Data practices** -- what is collected, transmitted, and retained, and by whom: [PRIVACY.md](../PRIVACY.md) is the authority.
- **Regulatory framings and control mappings** -- NIST SP 800-53 and export control: [COMPLIANCE_CONTROLS.md](COMPLIANCE_CONTROLS.md). FIPS 140: [COMPLIANCE_CRYPTOGRAPHY.md](COMPLIANCE_CRYPTOGRAPHY.md). HIPAA, FERPA, CJIS, and IRS 1075: [COMPLIANCE_PRIVACY_LAWS.md](COMPLIANCE_PRIVACY_LAWS.md). Section 508: [COMPLIANCE.md](COMPLIANCE.md#section-508-and-accessibility).
- **The threat model and the security controls themselves**: [SECURITY_DESIGN.md](SECURITY_DESIGN.md).
- **How to operate a deployment** -- the container, the console, the SFTP server checklist, and egress restriction: [RUNNING_THE_CONTAINER.md](RUNNING_THE_CONTAINER.md) and [DEPLOYMENT.md](DEPLOYMENT.md).

## Review and ownership

- **Owner:** the Alcove maintainers. This is a maintainer responsibility rather than a named individual's; use the reporting channels in [SECURITY.md](../SECURITY.md) and [SUPPORT.md](../SUPPORT.md) rather than contacting a person.
- **Last reviewed:** the `last_reviewed` date in the front matter at the top of this document.
- **Cadence:** reviewed on any change that moves the line between what the project operates and what the deploying agency operates, and at least annually regardless of whether anything changed. Every revision and its date are recorded in this repository's version history.

## See also

- [PRIVACY.md](../PRIVACY.md) - what the project collects, transmits, and retains, and what supporting services can observe
- [SERVICE_FACT_SHEET.md](SERVICE_FACT_SHEET.md) - each service the project hosts, what it sees, and what it keeps
- [COMPLIANCE.md](COMPLIANCE.md) - data classification, and where each compliance question is answered
- [COMPLIANCE_CONTROLS.md](COMPLIANCE_CONTROLS.md) - the NIST SP 800-53 control mapping
- [COMPLIANCE_CRYPTOGRAPHY.md](COMPLIANCE_CRYPTOGRAPHY.md) - the FIPS 140 position
- [SECURITY_DESIGN.md](SECURITY_DESIGN.md) - threat model, authentication design, channel security, and data handling
- [RUNNING_THE_CONTAINER.md](RUNNING_THE_CONTAINER.md) - operating the container
- [DEPLOYMENT.md](DEPLOYMENT.md) - operating the console and the supporting services
- [SECURITY.md](../SECURITY.md) - vulnerability reporting, response timeline, and supported versions
