---
title: "Alcove Compliance"
review_owner: "Alcove maintainers"
last_reviewed: "2027-01-02"
---

# Alcove compliance

This document collects the regulatory and policy questions agency security, compliance, and privacy reviewers raise most often. It is not a certification or an attestation of compliance with any framework.

It is four pages, and "this document" means all of them: this one, for a program manager, and its companions on [cryptography](COMPLIANCE_CRYPTOGRAPHY.md), [security controls](COMPLIANCE_CONTROLS.md), and [privacy laws](COMPLIANCE_PRIVACY_LAWS.md).

It states facts about Alcove and quotes or closely paraphrases the laws and standards it cites, each with its section and the edition read. It does not decide how a law or a standard applies to Alcove or to your agency: that is for your agency and its counsel. Where this document has not been checked against a text, it names the text and does not describe it.

## Start here

This section answers a reviewer's usual questions in plain language. The companion pages are the evidence a technical assessor works through: the control mapping, the standards citations, and the FIPS 140 position.

### What Alcove does, and what it protects

What two agencies get out of an exchange, who each party's records are protected from, and the limits of that protection are in [SECURITY_DESIGN.md](SECURITY_DESIGN.md#start-here).

### What your agency remains responsible for

Alcove is software an agency runs. Apart from the services the project runs for its hosted sites ([FedRAMP and StateRAMP](COMPLIANCE_CONTROLS.md#fedramp-and-stateramp)), the project operates nothing for an exchange, so everything around the exchange stays with the deploying agency:

- the decision to disclose;
- at-rest confidentiality, the environment, and the credentials;
- retention and disposition;
- the assessment itself: your risk assessment, your privacy impact assessment, and your authority-to-operate (ATO) determination.

The split is stated area by area, for the container deployment and the hosted web application, in [SHARED_RESPONSIBILITY.md](SHARED_RESPONSIBILITY.md).

### Where a reviewer's usual questions are answered

| A reviewer asks | The short answer | Where it is set out |
|-----------------|------------------|---------------------|
| Is Alcove suitable for our data class? | Designed for PII. PHI and education records are conditional. CJI and FTI have not been assessed: do not use Alcove for them without an independent assessment. Classified information is out of scope. | [Intended use and data classification](#intended-use-and-data-classification) |
| What does Alcove send, store, and log, and to whom? | The partner receives the overlap, your record count, and the payload columns you designated for matched rows. Supporting services see connection metadata and, for a relay's registrar, a relay key; none sees exchange content except the administrator of a quick exchange's SFTP server or shared folder. Logs are designed to hold no value from either party's records. A log can name the partner as its terms state it, often a person's name and contact details. | [PRIVACY.md](../PRIVACY.md) |
| Where is our data hosted? | Where you run Alcove. The web application reads and matches your file in the browser, and what leaves the browser for your partner is encrypted. | [The two deployments](SHARED_RESPONSIBILITY.md#the-two-deployments) and [SERVICE_FACT_SHEET.md](SERVICE_FACT_SHEET.md) |
| Who at the project can access our data? | Nobody. The project never receives it in readable form, in either deployment. | [PRIVACY.md](../PRIVACY.md#the-projects-role) |
| Who are your subprocessors? | None for a container exchange over SFTP or a shared folder. For the hosted web application, and a container WebRTC exchange that uses the project's coordination server or relays, two: Cloudflare, which serves the web pages, and Amazon Web Services (AWS), which provides the host those services run on. A WebRTC exchange that names no STUN server of its own can also ask Google's, which then learns the IP address that asks. | [Third parties](SERVICE_FACT_SHEET.md#third-parties) and [PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe) |
| What is your uptime commitment or disaster recovery plan? | None. The project runs its hosted services on a best-effort basis. A container exchange over SFTP or a shared folder depends on nothing the project operates; one over WebRTC does where it uses the project's coordination server or relays. | [Hosted web application](SHARED_RESPONSIBILITY.md#hosted-web-application) and [Traffic limits](SERVICE_FACT_SHEET.md#traffic-limits) |
| Is our data encrypted at rest? | No. The software encrypts nothing on disk. The command line application writes its key file, signing key file, records, and result files owner-only, and at-rest confidentiality is your storage or full-disk encryption. | [SC-28](COMPLIANCE_CONTROLS.md#nist-sp-800-53), [Where an unqualified claim fails](COMPLIANCE_CRYPTOGRAPHY.md#where-an-unqualified-claim-fails), and [SECURITY_DESIGN.md](SECURITY_DESIGN.md#key-file-security) |
| Is our data encrypted in transit? | On a recurring exchange and every WebRTC exchange, yes: the exchange is wrapped in AES-256-GCM on top of the channel's own encryption. A quick exchange relies on the channel alone. | [SC-8](COMPLIANCE_CONTROLS.md#sc-8-what-the-wrap-covers), [SECURITY_DESIGN.md](SECURITY_DESIGN.md#channel-security), and [CHANNEL_SECURITY.md](spec/CHANNEL_SECURITY.md#which-channels-request-it) |
| Which NIST SP 800-53 controls does it relate to? | The control mapping, with what each row does and does not claim. | [NIST SP 800-53](COMPLIANCE_CONTROLS.md#nist-sp-800-53) |
| What happens if the shared secret leaks? | Treat it as invalid immediately, notify the partner, delete both key files, and re-invite over an uncompromised channel. | [SECURITY_DESIGN.md](SECURITY_DESIGN.md#compromise-response) |
| Do you use FIPS 140-validated cryptography? | A scoped claim: the default container image, the [Windows install without a container](NATIVE_INSTALL.md), and the browser application embed no validated cryptographic module, and a separate `-fips` image embeds one, which is not the same as being one. | [FIPS 140](COMPLIANCE_CRYPTOGRAPHY.md#fips-140) |
| What is your post-quantum and FIPS plan? | Key exchange and signing each add a post-quantum algorithm where the runtimes support it; the `-fips` image has neither. Each planned step has a trigger and no date. | [The post-quantum and FIPS plan](COMPLIANCE_CRYPTOGRAPHY.md#the-post-quantum-and-fips-plan) |
| Which cryptographic algorithms does it use? | One table lists each primitive with its library, FIPS position, quantum exposure, and the check that pins it. | [Cryptographic algorithm inventory](COMPLIANCE_CRYPTOGRAPHY.md#cryptographic-algorithm-inventory) |
| Do you hold an ATO, or a FedRAMP authorization? | Neither. The services the project operates for its hosted sites hold no FedRAMP or StateRAMP authorization either. | [Authority to Operate](#authority-to-operate) and [FedRAMP and StateRAMP](COMPLIANCE_CONTROLS.md#fedramp-and-stateramp) |
| Where do we report a gap this document does not address? | A public issue for a compliance gap, the private process for a security-sensitive one. | [Reporting compliance gaps](#reporting-compliance-gaps) |

What the companion pages hold, by topic:

- **[Cryptography](COMPLIANCE_CRYPTOGRAPHY.md)**
  - [FIPS 140](COMPLIANCE_CRYPTOGRAPHY.md#fips-140): [the scoped claim](COMPLIANCE_CRYPTOGRAPHY.md#the-scoped-claim), [the condition it rests on](COMPLIANCE_CRYPTOGRAPHY.md#the-condition-the-claim-rests-on), [where an unqualified claim fails](COMPLIANCE_CRYPTOGRAPHY.md#where-an-unqualified-claim-fails), [what an authorizing official is asked to accept](COMPLIANCE_CRYPTOGRAPHY.md#what-an-authorizing-official-is-being-asked-to-accept), and [the SSH layer](COMPLIANCE_CRYPTOGRAPHY.md#constraining-the-ssh-layer-is-a-separate-achievable-control)
  - [The post-quantum and FIPS plan](COMPLIANCE_CRYPTOGRAPHY.md#the-post-quantum-and-fips-plan)
  - [The algorithm inventory](COMPLIANCE_CRYPTOGRAPHY.md#cryptographic-algorithm-inventory)
- **[Security controls](COMPLIANCE_CONTROLS.md)**
  - [NIST SP 800-53](COMPLIANCE_CONTROLS.md#nist-sp-800-53): the control table, with more on [SC-8](COMPLIANCE_CONTROLS.md#sc-8-what-the-wrap-covers), [SC-12](COMPLIANCE_CONTROLS.md#sc-12-how-keys-are-established), and [SC-13](COMPLIANCE_CONTROLS.md#sc-13-which-publication-specifies-each-operation)
  - [FedRAMP and StateRAMP](COMPLIANCE_CONTROLS.md#fedramp-and-stateramp), and how to keep a project service out of an exchange
  - [Supply chain](COMPLIANCE_CONTROLS.md#supply-chain): [Section 889](COMPLIANCE_CONTROLS.md#section-889), the [Software Bill of Materials](COMPLIANCE_CONTROLS.md#software-bill-of-materials), [dependency origins and licenses](COMPLIANCE_CONTROLS.md#dependency-origins-and-licenses), and [release integrity](COMPLIANCE_CONTROLS.md#release-integrity)
  - [Export control (EAR)](COMPLIANCE_CONTROLS.md#export-control-ear)
- **[Privacy laws](COMPLIANCE_PRIVACY_LAWS.md)**
  - [HIPAA](COMPLIANCE_PRIVACY_LAWS.md#hipaa-considerations), with the accounting of disclosures
  - [FERPA](COMPLIANCE_PRIVACY_LAWS.md#ferpa-considerations)
  - [CJIS](COMPLIANCE_PRIVACY_LAWS.md#cjis-considerations)
  - [IRS Publication 1075](COMPLIANCE_PRIVACY_LAWS.md#irs-publication-1075-considerations)
  - [State and local laws](COMPLIANCE_PRIVACY_LAWS.md#state-and-local-laws)
  - [Privacy review](COMPLIANCE_PRIVACY_LAWS.md#privacy-review), and the [privacy impact assessment](COMPLIANCE_PRIVACY_LAWS.md#privacy-impact-assessment)

## Intended use and data classification

Alcove is designed to perform privacy-preserving record linkage between two partner agencies that have a signed data sharing agreement. The base PSI protocol reveals the membership intersection between the parties and each party's dataset size; records that are not in the intersection are not disclosed. See [PRIVACY.md](../PRIVACY.md#what-your-partner-receives) for what each party sends its partner, [SECURITY_DESIGN.md](SECURITY_DESIGN.md#data-handling) for how it is protected, and [PROTOCOL.md](spec/PROTOCOL.md) for the cryptographic details.

"Suitable" below says what the tool was built for. It is not a finding that a use complies with any law, and it does not relieve the deploying agency of its own obligations.

| Data type | Suitable? | Notes |
|-----------|-----------|-------|
| Personally Identifiable Information (PII) | Yes | The tool was designed for this use case. |
| Protected Health Information (PHI) under HIPAA | Conditionally | Rests on your agency's own determination under its rules and its data sharing agreement. See [HIPAA considerations](COMPLIANCE_PRIVACY_LAWS.md#hipaa-considerations). |
| Educational records under FERPA | Conditionally | Rests on your agency's own determination under its rules and its data sharing agreement. See [FERPA considerations](COMPLIANCE_PRIVACY_LAWS.md#ferpa-considerations). |
| Criminal Justice Information (CJI) under CJIS | Not validated | Alcove has not been assessed against the FBI CJIS Security Policy. Do not use for CJI workloads without an independent assessment. |
| Federal Tax Information (FTI) under IRS Pub 1075 | Not validated | Alcove has not been assessed against IRS Publication 1075. Do not use for FTI workloads without an independent assessment. |
| Classified information | No | The tool is not designed or evaluated for classified workloads. |

## Section 508 and accessibility

[ACCESSIBILITY.md](ACCESSIBILITY.md) is the project's self-assessment. It maps each WCAG 2.1 Level A and AA criterion to a test, a check, or a written judgment for the web application and the console, answers WCAG 2.0 Level A and AA for the command line application, answers the provisions of the Revised Section 508 Standards (36 CFR Part 1194), and lists the gaps still open. The command line application does not meet one WCAG 2.0 criterion and meets two in part.

Two accessibility conformance reports (VPAT®, self-assessed) are generated from it and checked against it:

- The [Section 508 report](ACCESSIBILITY_REPORT.md) answers WCAG 2.0 Level A and AA and the Section 508 provisions.
- The [WCAG 2.1 report](ACCESSIBILITY_REPORT_WCAG.md) answers WCAG 2.1 Level A and AA, for the web application and the console.

These are the project's own record, not a third-party evaluation, and this document does not determine whether Section 508 applies to a given deployment. Passes with two screen readers, NVDA and VoiceOver, were run on 2026-12-28. The reports rate the criteria the remaining faults fail Partially Supports, so neither application is claimed to meet WCAG 2.0 or 2.1 Level AA in full. A second screen-reader pass comes during the 1.0.0 review ([ROADMAP.md](ROADMAP.md)).

## Authority to Operate

Alcove does not hold an ATO. NIST SP 800-53 Rev. 5's glossary, taking the definition from OMB Circular A-130, defines an authorization to operate as "The official management decision given by a senior Federal official or officials to authorize operation of an information system and to explicitly accept the risk to agency operations" and to the others it lists, "based on the implementation of an agreed-upon set of security and privacy controls".

This repository's documentation can support an agency's own ATO process and does not substitute for it: the threat model and authentication design in [SECURITY_DESIGN.md](SECURITY_DESIGN.md), the protocol in [PROTOCOL.md](spec/PROTOCOL.md), the [control mapping](COMPLIANCE_CONTROLS.md#nist-sp-800-53), and the SBOM described in [VERIFYING_A_RELEASE.md](VERIFYING_A_RELEASE.md#software-bill-of-materials-sbom).

## Reporting compliance gaps

If you find a compliance gap this document does not address:

- Open a [GitHub issue](https://github.com/georgetown-mdi/alcove/issues) with "compliance" in its title if the gap is not security-sensitive.
- Follow the private reporting process in [SECURITY.md](../SECURITY.md) if it is.

## See also

- [PRIVACY.md](../PRIVACY.md) - the project's privacy statement, by deployment
- [SECURITY.md](../SECURITY.md) - vulnerability reporting and response
- [SECURITY_DESIGN.md](SECURITY_DESIGN.md) - threat model, authentication design, channel security
- [SERVICE_FACT_SHEET.md](SERVICE_FACT_SHEET.md) - the services the project hosts, what each one sees, and what it keeps
- [SHARED_RESPONSIBILITY.md](SHARED_RESPONSIBILITY.md) - what the project and the agency each operate, per deployment
