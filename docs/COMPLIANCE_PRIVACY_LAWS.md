---
title: "Alcove compliance: privacy laws"
review_owner: "Alcove maintainers"
last_reviewed: "2026-12-31"
---

# Alcove compliance: privacy laws

This page is for a privacy officer or counsel. It holds HIPAA, FERPA, CJIS, IRS Publication 1075, state and local laws, and the privacy review. It is one of the four pages of [Alcove compliance](COMPLIANCE.md), and "this document" means all four. It is not a certification or an attestation of compliance with any framework, and how a law or a standard applies is for your agency and its counsel.

## Sector-specific framings

Each section below quotes the text it names, or states that it has not been checked against it, and sets beside it what Alcove does. None decides whether the text applies to your exchange or whether Alcove's behavior is enough under it.

### HIPAA considerations

**Who sees what in an exchange**

- **Supporting services, on a recurring exchange and every WebRTC exchange.** The coordination server, the STUN and TURN servers, the WebSocket relay, and any shared SFTP server see connection metadata, key-exchange frames, and ciphertext, and a relay's registrar sees a relay key. None sees exchange content.
- **The server or folder, on a quick exchange over SFTP or a shared folder.** Its administrator can read the exchange's files, including the payload values disclosed for matched rows ([PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe)).
- **The partner.** The identifiers used for linkage (names, dates of birth, Social Security numbers, and the like) are used to compute the intersection and by default are not sent. Each party sends its record count and, for matched rows, the payload columns it designated, a linkage column among them only where the operator marks it for sending ([PRIVACY.md](../PRIVACY.md#what-your-partner-receives)).
- **The project.** The services it runs receive connection metadata, encrypted traffic, and a relay key for an exchange that uses its relay, and no readable exchange content. [SERVICE_FACT_SHEET.md](SERVICE_FACT_SHEET.md) gives your counsel one page of facts about each: what it receives, stores, and keeps, where it runs, and who operates it.
- **Your own files.** What each party's output contains is in [PRIVACY.md](../PRIVACY.md#what-alcove-retains-on-your-systems). Whether a payload column you designate contains PHI, and how the written output is handled, are your agency's to determine.

**What this document does not decide**

- Whether the project, a partner, or the operator of a supporting service is a business associate, whether a business associate agreement (BAA) is required, and whether a service is a conduit. No sample determination memo is available; your own counsel should make that determination. What the Department of Health and Human Services has published on conduits and cloud services is quoted in [turn-provisioning-governance.md](notes/turn-provisioning-governance.md#relaying-through-a-third-party-managed-service).
- Whether Alcove meets any safeguard of the HIPAA Security Rule. This document does not map Alcove's design to that rule and has not been checked against it. What Alcove does is in the [NIST SP 800-53 table](COMPLIANCE_CONTROLS.md#nist-sp-800-53).

**The accounting of disclosures**

[45 CFR 164.528](https://www.ecfr.gov/current/title-45/section-164.528) (eCFR, as of August 7, 2026), paragraph (a)(1), gives an individual "a right to receive an accounting of disclosures of protected health information made by a covered entity in the six years prior to the date on which the accounting is requested", and lists nine exceptions. Paragraph (b)(2) states what the accounting must include for each disclosure, "Except as otherwise provided by paragraphs (b)(3) or (b)(4)", which set other content for some repeated disclosures to one recipient and some research disclosures.

Once an exchange has disclosed, each party writes a self-attested, unsigned exchange record, whether or not the run went on to finish, stating which it was ([EXCHANGE_RECORD.md](spec/EXCHANGE_RECORD.md)). It holds both parties' full terms, column names and matching rules included, and no protected values. A run killed from outside, by a power loss for example, writes no record, and neither does a run given `--no-record`. A command-line run killed once it was about to send has a line in its log saying so, at every `--log-level` but `silent`, so keep the log (`--log-file`; [WHEN_A_RUN_FAILS.md](WHEN_A_RUN_FAILS.md#exits-134-and-137-the-run-was-killed)). A run whose record cannot be built or written reports that and leaves none. The table sets it beside the elements of paragraph (b)(2):

| Paragraph (b)(2) | In the exchange record |
|------------------|------------------------|
| (i) "The date of the disclosure" | Yes: the record's UTC date and time. |
| (ii) "The name of the entity or person who received the protected health information and, if known, the address of such entity or person" | The name the partner stated for itself, absent where it stated none. There is no field for an address. |
| (iii) "A brief description of the protected health information disclosed" | The names of the payload columns sent, a description of each where the terms give one, the fields matched on, the number of records this party contributed, and the result size where both parties learn it. |
| (iv) "A brief statement of the purpose of the disclosure that reasonably informs the individual of the basis for the disclosure or, in lieu of such statement, a copy of a written request for a disclosure" under 164.502(a)(2)(ii) or 164.512, "if any" | The purpose, only where the agreed terms name a data sharing agreement and state a purpose for it. Both are optional. |

- **It names no individual.** The record is one per exchange, so which individuals' information was disclosed must come from your own files.
- **Agree on terms with a named partner and a stated purpose** if you will file these records toward an accounting. The command line warns at terms agreement on a run that will write a record and finds the partner unnamed. It gives no such warning for a missing purpose.
- **Keeping the records.**
  - Retaining the per-run source is the operator's own step on the command line and for one-off browser exchanges. For a recurring exchange run from the web application, a run with a working folder writes its record there, with the keys that check it, and each run that discloses files its record in the exchange's own accounting of disclosures -- including a run cancelled or cut after its payload was sent, marked as such -- exportable as a table, copied into each backup file unless it is too large for one, and deleted with the exchange (see [MANAGED_EXCHANGE.md](MANAGED_EXCHANGE.md#the-accounting-of-disclosures)).
  - The record can also contain a note of where this party filed the result and its retention schedule. Paragraph (b)(2) does not list it.
- **What stays with your agency.** Whether a given disclosure is accountable, and keeping and producing the accounting.

### FERPA considerations

Supporting services and the partner see what the [HIPAA section](#hipaa-considerations) lists, the quick-exchange exception included. The decision to disclose education records, to whom, and under which provision of 34 CFR Part 99 is the educational agency's. Alcove enforces no FERPA-specific control.

[34 CFR 99.32](https://www.ecfr.gov/current/title-34/section-99.32) (eCFR, as of August 7, 2026), the only section of Part 99 this document has been checked against, states in paragraph (a)(1) that an educational agency or institution "must maintain a record of each request for access to and each disclosure of personally identifiable information from the education records of each student", as well as the names of certain authorities that may disclose it further. Paragraph (a)(2) has it kept with the student's education records as long as they are maintained. Paragraph (a)(3) has it include "The parties who have requested or received personally identifiable information from the education records" and "The legitimate interests the parties had in requesting or obtaining the information". Paragraphs (a)(5) and (b) ask for more on some disclosures, and paragraph (d) lists when paragraph (a) does not apply.

The exchange record described above is one per exchange and names no student. It names the partner and states the purpose only where the agreed terms do. An agency can keep it as a source for its own record; maintaining the record of disclosures stays with the agency.

### CJIS considerations

Alcove has not been assessed against the FBI CJIS Security Policy. **Do not use Alcove for CJI workloads without an independent CJIS assessment.**

Version 6.1 of the policy (June 25, 2026, from [fbi.gov/cjis](https://www.fbi.gov/cjis)) states:

- **SC-13, for CJI in transit** when outside a physically secure location: "cryptographic modules which are Federal Information Processing Standard (FIPS) 140-3 certified, or a FIPS validated algorithm for symmetric key encryption and decryption (FIPS 197 [AES]), with a symmetric cipher key of at least 256-bit strength". It adds: "Subsequent versions of approved cryptographic modules that are under current review for FIPS 140-3 compliancy can be used in the interim until certification is complete. FIPS 140-2 certificates will not be acceptable after September 21, 2026."
- **SC-28, for CJI at rest** outside physically secure locations: "cryptographic modules which are certified FIPS 140-3 with a symmetric cipher key of at least 256-bit strength, or FIPS 197 with a symmetric cipher key of at least 256-bit strength".
- **Controls on the environment,** among them multi-factor authentication (IA-2), audit record retention "for a minimum of one (1) year or until it is determined they are no longer needed" for the purposes it lists (AU-11), physical protection (PE), and personnel security (PS). Alcove provides none of these.

What Alcove has beside the first two:

- No artifact Alcove publishes is FIPS 140-validated. The `-fips` image embeds a validated module, no operational environment on its certificate is a container, and the default image embeds none ([FIPS 140](COMPLIANCE_CRYPTOGRAPHY.md#fips-140)).
- The private set intersection uses a scheme no NIST publication specifies, whatever module is beneath it.
- A quick exchange has no encryption of Alcove's own.
- Alcove encrypts nothing on disk.

### IRS Publication 1075 considerations

Alcove has not been assessed against IRS Publication 1075. **Do not use Alcove for FTI workloads without an independent assessment.**

[Publication 1075](https://www.irs.gov/pub/irs-pdf/p1075.pdf) (Rev. 11-2021) states:

- **Section 4.0:** "Selected controls are based on the moderate security baseline defined by NIST and have been tailored based on the integration of privacy control requirements and those controls required to protect the confidentiality of FTI." Requirements the IRS adds are marked IRS-Defined.
- **SC-13:** "Latest FIPS-140 validated encryption mechanism, NIST 800-52, Guidelines for the Selection, Configuration, and Use of Transport Layer Security (TLS) Implementations, Encryption in transit (payload encryption)."
- **IA-7:** "A product does not meet the FIPS 140 requirements by simply implementing an approved security function. Only modules tested and validated to FIPS 140 standards meet the applicability requirements for cryptographic modules to protect sensitive information."
- **AU-11:** "Retain audit records seven (7) years to provide support for after-the-fact investigations of incidents and to meet regulatory and organizational information retention requirements."
- **Configuration management, IRS-Defined:** agencies "must use SCSEMs provided on the Office of Safeguards website to ensure secure configurations of all agency information technology and communication systems receiving, processing, storing, accessing, protecting and/or transmitting FTI". An SCSEM is a Safeguards Computer Security Evaluation Matrix, which section 3.2 describes as what the Office of Safeguards' reviewers assess systems with.
- **Section 3.3.1, on cloud services:** "FTI may only be introduced to cloud environments that have been provided an authorization by the Joint Advisory Board (JAB) or a Federal Agency." The project's services hold no FedRAMP authorization ([FedRAMP and StateRAMP](COMPLIANCE_CONTROLS.md#fedramp-and-stateramp)).

The four facts at the end of the [CJIS section](#cjis-considerations) are the same here.

## State and local laws

Alcove enforces no jurisdiction-specific control, and this document describes no state or local law. Your agency is responsible for finding which laws apply, privacy, breach, records, and biometric laws among them, and for any notice, opt-out, retention limit, or data-subject process they call for. No collected set of state-law guidance is available: consult your own counsel.

## Privacy review

Start with the project's privacy statement, [PRIVACY.md](../PRIVACY.md). A reviewer will also want:

- what is sent, and what is kept: [What your partner receives](../PRIVACY.md#what-your-partner-receives) and [What Alcove retains on your systems](../PRIVACY.md#what-alcove-retains-on-your-systems);
- what third parties can see: [What supporting services can observe](../PRIVACY.md#what-supporting-services-can-observe);
- how the data and the shared secret are protected, and from whom: [Data handling](SECURITY_DESIGN.md#data-handling), [Key file security](SECURITY_DESIGN.md#key-file-security), and [Threat model](SECURITY_DESIGN.md#threat-model);
- who operates what: [SHARED_RESPONSIBILITY.md](SHARED_RESPONSIBILITY.md).

### Privacy Impact Assessment

The project does not publish a privacy impact assessment (PIA), and a privacy statement is not a substitute for one. NIST SP 800-53 Rev. 5, control RA-8, describes a PIA as "an analysis of how personally identifiable information is handled to ensure that handling conforms to applicable privacy requirements, determine the privacy risks associated with an information system or activity, and evaluate ways to mitigate privacy risks".

The deploying agency has facts the project does not: the system owner, the authority for collection, the populations whose records are linked, and the retention schedule for the output. The project's side is in [PRIVACY.md](../PRIVACY.md) and this document. If your agency needs it restated in a particular PIA template, ask through the channels in [SUPPORT.md](../SUPPORT.md).
