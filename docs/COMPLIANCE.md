---
title: "Alcove Compliance"
review_owner: "Alcove maintainers"
last_reviewed: "2026-12-29"
---

# Alcove compliance

This document collects the regulatory and policy questions agency security, compliance, and privacy reviewers raise most often. It is not a certification or an attestation of compliance with any framework.

It states facts about Alcove and quotes or closely paraphrases the laws and standards it cites, each with its section and the edition read. It does not decide how a law or a standard applies to Alcove or to your agency: that is for your agency and its counsel. Where this document has not been checked against a text, it names the text and does not describe it.

## Start here

This section answers a reviewer's usual questions in plain language. The sections after it are the evidence a technical assessor works through: the control mapping, the standards citations, and the FIPS 140 position.

### What Alcove does, and what it protects

What two agencies get out of an exchange, who each party's records are protected from, and the limits of that protection are in [SECURITY_DESIGN.md](SECURITY_DESIGN.md#start-here).

### What your agency remains responsible for

Alcove is software an agency runs. Apart from the services the project runs for its hosted sites ([FedRAMP and StateRAMP](#fedramp-and-stateramp)), the project operates nothing for an exchange, so everything around the exchange stays with the deploying agency:

- the decision to disclose;
- at-rest confidentiality, the environment, and the credentials;
- retention and disposition;
- the assessment itself: your risk assessment, your privacy impact assessment, and your authority-to-operate (ATO) determination.

The split is stated area by area, for the container deployment and the hosted web application, in [SHARED_RESPONSIBILITY.md](SHARED_RESPONSIBILITY.md).

### Where a reviewer's usual questions are answered

| A reviewer asks | The short answer | Where it is set out |
|-----------------|------------------|---------------------|
| Is Alcove suitable for our data class? | Designed for PII. PHI under HIPAA and education records under FERPA are conditional and rest on your own determination. CJI under CJIS and FTI under IRS Publication 1075 have not been assessed: do not use Alcove for them without an independent assessment. Classified information is out of scope. | [Intended use and data classification](#intended-use-and-data-classification) |
| What does Alcove send, store, and log, and to whom? | The partner receives the overlap, your record count, and the payload columns you designated for matched rows. Supporting services see connection metadata and, for a relay's registrar, a relay key; none sees exchange content except the administrator of a quick exchange's SFTP server or shared folder. Logs are designed to hold no PII. | [PRIVACY.md](../PRIVACY.md) |
| Is our data encrypted at rest? | No. The software encrypts nothing on disk. The command line application writes its key file, signing key file, records, and result files owner-only, and at-rest confidentiality is your storage or full-disk encryption. | [SC-28](#nist-sp-800-53), [Where an unqualified claim fails](#where-an-unqualified-claim-fails), and [SECURITY_DESIGN.md](SECURITY_DESIGN.md#key-file-security) |
| Is our data encrypted in transit? | On a recurring exchange and every WebRTC exchange, yes: the exchange is wrapped in AES-256-GCM on top of the channel's own encryption. A quick exchange relies on the channel alone. | [SC-8](#sc-8-what-the-wrap-covers), [SECURITY_DESIGN.md](SECURITY_DESIGN.md#channel-security), and [CHANNEL_SECURITY.md](spec/CHANNEL_SECURITY.md#which-channels-request-it) |
| Which NIST SP 800-53 controls does it relate to? | The control mapping, with what each row does and does not claim. | [NIST SP 800-53](#nist-sp-800-53) |
| What happens if the shared secret leaks? | Treat it as invalid immediately, notify the partner, delete both key files, and re-invite over an uncompromised channel. | [SECURITY_DESIGN.md](SECURITY_DESIGN.md#compromise-response) |
| Do you use FIPS 140-validated cryptography? | A scoped claim: the default container image, the [Windows install without a container](NATIVE_INSTALL.md), and the browser application embed no validated cryptographic module, and a separate `-fips` image embeds one, which is not the same as being one. | [FIPS 140](#fips-140) |
| What is your post-quantum and FIPS plan? | Key exchange adds ML-KEM-1024 where both runtimes support it, and signing adds ML-DSA-87 where the signer's runtime supports it. The `-fips` image has neither, because its module refuses the first and is not known to perform the second. Each planned step has a trigger and no date. | [The post-quantum and FIPS plan](#the-post-quantum-and-fips-plan) |
| Which cryptographic algorithms does it use? | One table lists each primitive with its library, FIPS position, quantum exposure, and the check that pins it. | [Cryptographic algorithm inventory](#cryptographic-algorithm-inventory) |
| Do you hold an ATO, or a FedRAMP authorization? | Neither. The services the project operates for its hosted sites hold no FedRAMP or StateRAMP authorization either. | [Authority to Operate](#authority-to-operate) and [FedRAMP and StateRAMP](#fedramp-and-stateramp) |
| Where do we report a gap this document does not address? | A public issue for a compliance gap, the private process for a security-sensitive one. | [Reporting compliance gaps](#reporting-compliance-gaps) |

## Intended use and data classification

Alcove is designed to perform privacy-preserving record linkage between two partner agencies that have a signed data sharing agreement. The base PSI protocol reveals the membership intersection between the parties and each party's dataset size; records that are not in the intersection are not disclosed. See [PRIVACY.md](../PRIVACY.md#what-your-partner-receives) for what each party sends its partner, [SECURITY_DESIGN.md](SECURITY_DESIGN.md#data-handling) for how it is protected, and [PROTOCOL.md](spec/PROTOCOL.md) for the cryptographic details.

"Suitable" below says what the tool was built for. It is not a finding that a use complies with any law, and it does not relieve the deploying agency of its own obligations.

| Data type | Suitable? | Notes |
|-----------|-----------|-------|
| Personally Identifiable Information (PII) | Yes | The tool was designed for this use case. |
| Protected Health Information (PHI) under HIPAA | Conditionally | See [HIPAA considerations](#hipaa-considerations) below. |
| Educational records under FERPA | Conditionally | See [FERPA considerations](#ferpa-considerations) below. |
| Criminal Justice Information (CJI) under CJIS | Not validated | Alcove has not been assessed against the FBI CJIS Security Policy. Do not use for CJI workloads without an independent assessment. |
| Federal Tax Information (FTI) under IRS Pub 1075 | Not validated | Alcove has not been assessed against IRS Publication 1075. Do not use for FTI workloads without an independent assessment. |
| Classified information | No | The tool is not designed or evaluated for classified workloads. |

## Federal frameworks

### NIST SP 800-53

The table relates parts of Alcove's design to controls of [NIST SP 800-53 Rev. 5](https://doi.org/10.6028/NIST.SP.800-53r5) (September 2020, with updates as of December 10, 2020), whose control identifiers and titles the rows reproduce. A row says what Alcove does. It does not say that a control is met: that is for the assessment of the system Alcove runs in.

| Control | Title | What Alcove does |
|---------|-------|------------------|
| IA-3 | Device Identification and Authentication | On every recurring exchange and every WebRTC exchange, the mutual key confirmation in the P-256 authenticated key exchange authenticates both parties before any exchange data is sent ([KEY_EXCHANGE.md](spec/KEY_EXCHANGE.md#p-256-authenticated-key-exchange)). A quick exchange over SFTP or filedrop runs no key exchange, and its authentication is the transport's ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#transport-layer-authentication)). |
| IA-5 | Authenticator Management | The shared secret is a 256-bit credential. It is drawn from the platform's cryptographic random generator when first created, and derived from the key exchange's output and a fresh random value from each party at each rotation, which follows every successful exchange ([SHARED_SECRET_ROTATION.md](spec/SHARED_SECRET_ROTATION.md)). The command line application stores it in a key file with owner-only permissions ([CREDENTIAL_STORAGE.md](spec/CREDENTIAL_STORAGE.md)); a recurring exchange in the web application keeps it in browser storage ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#hosted-at-rest-threat-model-for-managed-exchanges)). |
| IA-5(1) | Authenticator Management: Password-Based Authentication | The shared secret is not a password a person chooses or remembers: it is the 256-bit value the IA-5 row describes, used by the key exchange and never by a password-hashing step. |
| IR-4 | Incident Handling | [INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md) sets out how a vulnerability reported against the software is handled, from intake to close-out, and a procedure, with no response time, for an incident [on a service the project runs](INCIDENT_RESPONSE.md#incidents-on-a-project-run-service). An incident inside an agency's own deployment is the agency's to detect and respond to; the operator's steps for a leaked shared secret are in [SECURITY_DESIGN.md](SECURITY_DESIGN.md#compromise-response). |
| IR-8 | Incident Response Plan | [INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md) is published with a named review owner and a last-reviewed date, and its reporter-facing timelines are those of [SECURITY.md](../SECURITY.md#response-timeline). It is walked once a year against a simulated report, and each walk is dated in the [exercise record](INCIDENT_RESPONSE.md#exercise-record). The path for an incident on a project-run service has not yet been walked. |
| RA-3 | Risk Assessment | The threat model, adversary capabilities, privacy guarantees, and known limitations are in [SECURITY_DESIGN.md](SECURITY_DESIGN.md#threat-model). |
| SA-22 | Unsupported System Components | The supported-version and end-of-life policy is in [SECURITY.md](../SECURITY.md). |
| SC-8 | Transmission Confidentiality and Integrity | An AES-256-GCM wrap over every recurring exchange and every WebRTC exchange, and none over a quick exchange. [What the wrap covers](#sc-8-what-the-wrap-covers) is below. |
| SC-12 | Cryptographic Key Establishment and Management | A P-256 authenticated key exchange, and a shared secret that rotates after every successful exchange. [How keys are established](#sc-12-how-keys-are-established) is below. Key-file permissions, backup, and compromise response are in [SECURITY_DESIGN.md](SECURITY_DESIGN.md#key-file-security). |
| SC-13 | Cryptographic Protection | Outside the private set intersection, the operations that protect an exchange use algorithms NIST publications specify, HKDF aside, which RFC 5869 specifies. That is not the same as a validated module. [Which publication specifies each operation](#sc-13-which-publication-specifies-each-operation) is below. |
| SC-28 | Protection of Information at Rest | Alcove applies access control at rest and no encryption. The key file, the signing key file, the exchange records, and the result CSV written to an output path are written unencrypted, with mode `0600` on Unix and a restricted ACL on Windows ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#key-file-security)), so at-rest confidentiality is the deploying agency's storage or full-disk encryption. An operator's configuration file may also hold an SFTP password or private key ([CREDENTIAL_STORAGE.md](spec/CREDENTIAL_STORAGE.md)). A result written to standard output gets no permission handling. What the web application keeps in browser storage, which has no owner-only mode, is in [SECURITY_DESIGN.md](SECURITY_DESIGN.md#hosted-at-rest-threat-model-for-managed-exchanges). `npm run check:crypto-claims` checks the code side: the only encryption calls in shipped source are the application-layer AEAD and the rotation's key wrap, whose output goes to the partner, and the FIPS image's start-up probe, which encrypts in memory. It reads first-party source only, so it does not see encryption a third-party library performs, as the SSH and WebRTC stacks do in transit. |
| AU-12 | Audit Record Generation | Alcove's log output is designed to hold only non-sensitive operational metadata and no PII ([PRIVACY.md](../PRIVACY.md#what-alcove-retains-on-your-systems)). A test checks part of that: a whole exchange run at the most verbose log level writes no value of either party's records to any logger (`packages/core/test/logsHoldNoRecordValues.test.ts`). It covers only the paths that run takes. An error path, a transport's own logging, and the applications' own log calls are not checked, and no check can tell an identifying value from any other text, so no check asserts that every log line holds no PII. |
| SI-2 | Flaw Remediation | Coordinated vulnerability disclosure with a target of a fix or advisory within 90 days of confirmation, and CVE assignment where applicable ([SECURITY.md](../SECURITY.md#response-timeline)); patch releases follow [RELEASES.md](RELEASES.md). |
| SI-7 | Software, Firmware, and Information Integrity | Release tags and container images are signed, images and the Windows installer have a build provenance attestation, and the Windows installer has no signature. See [Release integrity](#release-integrity). |

#### SC-8: what the wrap covers

On a recurring exchange over SFTP or filedrop, everything that crosses the network after the key exchange, protocol messages and exchange data alike, is wrapped in AES-256-GCM keyed from the key exchange's session key ([CHANNEL_SECURITY.md](spec/CHANNEL_SECURITY.md#application-layer-aead)). These stay outside the wrap, and none contains exchange data or the identifiers used for matching:

- **Each message file's name and framing header:** the format version, frame type, and sequence number.
- **The hello and joining files:** they precede the key exchange and contain the two bilateral mode flags.
- **The key-exchange handshake frames:** the ephemeral public keys, the confirmation MACs, and the other fields [KEY_EXCHANGE.md](spec/KEY_EXCHANGE.md#p-256-authenticated-key-exchange) lists, among them the initiator's wrapped rotation value. The handshake is authenticated, so tampering with a frame fails the exchange. On filedrop these are plaintext files anyone who can read the folder can read; on SFTP the SSH session protects them.
- **The abort marker** a failing party leaves: a version marker and one token derived from the session key, which an administrator without that key cannot produce.
- **The lock file and the acknowledgment markers:** no payload at all.

Every WebRTC exchange is wrapped the same way, over DTLS on the data channel or TLS to the WebSocket relay, so the coordination server and any relay see ciphertext. Its handshake frames precede the wrap as on the other channels.

A quick exchange has no application-layer encryption at all. It relies on the SSH session for SFTP and, for filedrop, on whatever protects the shared folder.

#### SC-12: how keys are established

Session keys come from an ephemeral P-256 ECDH, keyed with the pre-shared secret under the Noise NNpsk0 pattern, followed by a key-confirmation round. The construction is in [KEY_EXCHANGE.md](spec/KEY_EXCHANGE.md#p-256-authenticated-key-exchange), and why this scheme was chosen over the others in SP 800-56A is in [key-establishment-fips-boundary.md](notes/key-establishment-fips-boundary.md#an-approved-key-agreement-scheme-researched-2026-10-29).

- **The scheme.** The key agreement is built to the "(Cofactor) Ephemeral Unified Model, C(2e, 0s, ECC CDH) Scheme" of [NIST SP 800-56A Rev. 3](https://doi.org/10.6028/NIST.SP.800-56Ar3) (April 2018), section 6.1.2.2. Each party validates the peer's ephemeral public key at import, computes the shared secret `Z` (section 5.7.1.2), and passes `Z` to one [SP 800-56C Rev. 2](https://doi.org/10.6028/NIST.SP.800-56Cr2) two-step HKDF derivation and to nothing else.
- **Key confirmation is outside that scheme.** Section 6.1.2.3 states that "key confirmation is not incorporated for the C(2e, 0s) key-agreement schemes", and section 5.9.2 offers bilateral key confirmation for "any key-agreement scheme in which each party is required to own a static key-establishment key pair". Alcove's handshake has no static key pair. Its confirmation round is modelled on section 5.9.2, and no conformance to that section is claimed.
- **No section 5.6.2 assurance is claimed.** Certificate 5438's security policy, section 2.7.4, states: "To comply with the assurances found in Section 5.6.2 of SP 800-56Ar3, the operator must use the module together with an application that implements the TLS protocol." Alcove does not implement TLS.
- **The derivation's tested parameters.** The call is within every parameter CAVP certificate A7440 records as tested for the module's `KDA HKDF Sp800-56Cr1` service ([KEY_EXCHANGE.md](spec/KEY_EXCHANGE.md#p-256-authenticated-key-exchange)). That record lists no salting method, so whether the all-zero salt the call uses was among the tested parameters is not established. `Z` is held in a non-extractable key, so no value application code can read contains it, but it crosses the module boundary between the two services (the policy's Table 20).
- **The composition is not validated.** The key schedule is composed in application JavaScript above `crypto.subtle` calls and sits outside any validated module's boundary.
- **Rotation.** [NIST SP 800-57 Part 1 Rev. 5](https://doi.org/10.6028/NIST.SP.800-57pt1r5) (May 2020), section 8.2.3.2, calls replacing a key with one whose value "is dependent on the value of the old key" a key update, and states that "Federal applications shall not use key update". Alcove derives the next shared secret from the key agreement's derived output and a random value from each party, and not from the current secret's value. Each random value is sent under AES-KW with a key derived from the session key ([SHARED_SECRET_ROTATION.md](spec/SHARED_SECRET_ROTATION.md)). No conformance to the re-keying of section 8.2.3.1 is claimed.
- **What the `-fips` image's probe shows of the rotation.** The module performs the AES-KW wrap and unwrap. Which generator the two random values come from is unmeasured ([The AES-KW row](spec/CONTAINER_IMAGES.md#the-aes-kw-row-behind-the-rotations-wrap)).

#### SC-13: which publication specifies each operation

| Operation | Publication |
|-----------|-------------|
| P-256 ECDH | [SP 800-56A Rev. 3](https://doi.org/10.6028/NIST.SP.800-56Ar3) section 5.7.1.2, over the curve [SP 800-186](https://doi.org/10.6028/NIST.SP.800-186) (February 2023) section 3.2.1.3 publishes |
| ECDSA over P-256 with SHA-256, for receipt signing keys | [FIPS 186-5](https://doi.org/10.6028/NIST.FIPS.186-5) (February 2023), which refers to SP 800-186 for the curve |
| HKDF | [RFC 5869](https://www.rfc-editor.org/rfc/rfc5869). [SP 800-56C Rev. 2](https://doi.org/10.6028/NIST.SP.800-56Cr2) (August 2020) section 5.1 says that RFC "specifies a version of" its own extraction-then-expansion procedure. SP 800-56C's methods take a shared secret from an SP 800-56A or SP 800-56B scheme (section 2). |
| AES-GCM | [SP 800-38D](https://nvlpubs.nist.gov/nistpubs/Legacy/SP/nistspecialpublication800-38d.pdf) (November 2007). The 96-bit IV is the deterministic construction of section 8.2.1, read against that section in [CHANNEL_SECURITY.md](spec/CHANNEL_SECURITY.md#iv-construction-and-sp-800-38d-conformance). |
| SHA-256 and HMAC-SHA-256 | FIPS 180-4 and FIPS 198-1, as certificate 5438's security policy cites them |

ML-KEM-1024, ML-DSA-87, and AES-KW are in the [inventory](#cryptographic-algorithm-inventory), each with the publication its row names.

- **How each is called.** Each is a `crypto.subtle` call, so a validated module configured beneath the platform is what the call goes to. `npm run check:crypto-claims` checks that for the parties' protocol code: the library packages under `packages/` load no `node:crypto` and no package outside a reasoned list whose one cryptographic entry is the PSI engine. It does not see a primitive written out in JavaScript, or an operation an application makes through a library of its own.
- **What this table does not claim.** That a publication specifies an algorithm does not mean a module certificate approves the operation, or that any module Alcove publishes is validated for the environment it runs in. That question is [FIPS 140](#fips-140).
- **The private set intersection is in neither.** No NIST publication specifies its scheme, and no module certificate approves it ([Where an unqualified claim fails](#where-an-unqualified-claim-fails)).

### FedRAMP and StateRAMP

Alcove is software. The project holds no FedRAMP or StateRAMP authorization for its hosted sites or for any service it operates, and this document does not decide whether either program applies to an agency's use of them. Whether an exchange uses a service the project operates depends on how it is run:

- **The container over SFTP or a shared folder** uses none ([PRIVACY.md](../PRIVACY.md#container-deployment-cli-and-local-console)).
- **A WebRTC exchange** uses the coordination server its invitation names, whichever deployment each party runs, and normally a STUN server and sometimes a relay. An invitation from an agency's own copy of the web app, or its container, names the coordination server its build or configuration names ([DEPLOYMENT.md](DEPLOYMENT.md#coordination-server)).
- **The project's hosted sites,** `psi.alcoveproject.org`, `staging.alcoveproject.org`, and `demo.alcoveproject.org`, are delivered by Cloudflare Pages. Unless the invitation names another, they use the project's coordination server, on AWS in `us-west-2`. An exchange that uses the project's relay also uses its TURN relay, its WebSocket relay, and the relays' registrar, on the same host.

What each project service receives, stores, and keeps is in [SERVICE_FACT_SHEET.md](SERVICE_FACT_SHEET.md); when each is used, and what it can observe, is in [PRIVACY.md](../PRIVACY.md#hosted-web-application).

To keep a service out of an exchange:

- **The project's coordination server.** The invitation must name your own: create it on a hosted site with your coordination server in its [Connection settings](WEB_APP.md#connection-settings), on your own copy of the web app, or from your container's configuration. Only the inviting party's choice decides it.
- **The project's relay.** Both parties leave it out under Allowed relays ([COMMUNICATION.md](COMMUNICATION.md#stunturn)). In a browser that also leaves out the relay's STUN server. A container's `allowed_relays` does not, so there name your own `stun` as well ([EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md#connectionstun)).
- **Google's STUN server.** The inviting party names its own STUN server, in the Connection settings or in `stun`, and the accepting party uses it in place of Google's. A copy of the web app built before 2026-10-25 adds Google's beside it.

### FIPS 140

The position in plain terms:

- **No image Alcove publishes is FIPS 140-validated, and none is claimed to be.**
- **What it claims.** A separate `-fips` container image embeds and uses a validated cryptographic module, one CMVP validated for another vendor. On a host in FIPS mode that module performs the cryptographic operations protecting a recurring SFTP or filedrop exchange in transit. The claim is that the module's code performs the operation, measured at every container start for the five operations behind the wrap and its key. It is not that any operation runs as an approved service, which this document claims for none of them ([The scoped claim](#the-scoped-claim)).
- **What it claims for the default image, the Windows install without a container, and the browser application.** Nothing. None embeds such a module, and no statement here about a validated module is about any of them.
- **What no image reaches.** Alcove encrypts nothing on disk; the private set intersection uses a scheme no NIST publication specifies and no certificate approves; and the protocol composed above the primitive calls is attested by no certificate.
- **No certificate covers the environment.** The certificate names seven operational environments, four tested on bare metal and three vendor-affirmed hardware appliances, and no container among them.

Three statements are kept apart below:

- an algorithm is **approved by a NIST publication**. Section 10 of the [FIPS 140-3](https://doi.org/10.6028/NIST.FIPS.140-3) announcement (March 22, 2019) lists as approved a security function specified in a FIPS, adopted in one, or specified in NIST SP 800-140C, and a sensitive security parameter establishment method specified in SP 800-140D;
- a **module certificate** lists that algorithm among the ones it approves;
- the **operational environment** the module runs in, which is the host, the runtime, and the image together, is one that certificate names.

The target standard is FIPS 140-3. Its sections 2 and 3 base it on ISO/IEC 19790:2012 and ISO/IEC 24759:2017, as the SP 800-140 series modifies them. This document has been checked against neither ISO standard.

#### The scoped claim

Every statement in this section about a validated module performing an operation is about the `-fips` image, on a host in FIPS mode, and about nothing else Alcove publishes.

- **Which exchanges.** Recurring (authenticated) exchanges, over SFTP and filedrop alike.
- **Which bytes.** The protocol messages and exchange data that cross the network after the key exchange, whose content an AES-256-GCM AEAD wraps. What stays outside it, the key-exchange handshake frames among them, is listed under [SC-8](#sc-8-what-the-wrap-covers).
- **Which algorithms.** P-256 ECDH for the shared-secret computation, HKDF-SHA-256 for the key schedule, AES-256-GCM for the AEAD, HMAC-SHA-256 and SHA-256 beneath both, and ECDSA over P-256 with SHA-256 for receipt signing. Each is on the approved-algorithm list of the certificate the `-fips` image's module has (CMVP 5438), and each is a `crypto.subtle` call. The constructions are specified in [KEY_EXCHANGE.md](spec/KEY_EXCHANGE.md), [SIGNED_RECEIPT.md](spec/SIGNED_RECEIPT.md), [CHANNEL_SECURITY.md](spec/CHANNEL_SECURITY.md#application-layer-aead), and [EXCHANGE_RECORD.md](spec/EXCHANGE_RECORD.md).

**Performed by the validated module is not the same as performed as an approved service.** The certificate's security policy (document version 1.6, July 20, 2026) states a condition on two of the three algorithms behind the AEAD and its key, and Alcove's use meets neither:

- **AES-256-GCM.** Section 2.7.1 describes "a non-approved AES GCM encryption service which accepts arbitrary external IVs", and Table 8 lists `AES GCM (external IV)` as non-approved. Every `crypto.subtle` AES-GCM call supplies the IV from outside the module, so Alcove's AEAD is not an approved service on that certificate's terms, although its IV follows SP 800-38D section 8.2.1.
- **P-256 ECDH.** Section 2.7.4 conditions the SP 800-56A section 5.6.2 assurances on an application that implements TLS, quoted under [SC-12](#sc-12-how-keys-are-established). Alcove is not one.
- **HKDF-SHA-256.** The policy states no use-context condition on the module's HKDF. Table 8 makes it non-approved below a 112-bit key, and this key schedule's key is 256 bits. That a condition is not stated does not make the operation an approved service, and none is claimed.

What this document claims for all three is that the validated module's code performs the operation, at a parameter shape the certificate's approved-algorithm table lists. No approved-service indicator is read back from the module anywhere in this project. Both conditions are discussed in [fips-variant-image.md](notes/fips-variant-image.md#two-conditions-the-certificate-attaches-to-those-five).

#### The condition the claim rests on

**The image.** The `-fips` image (`ghcr.io/georgetown-mdi/alcove:X.Y.Z-fips`) builds on Amazon Linux 2023 and embeds the CMVP-validated OpenSSL FIPS provider AWS publishes for that distribution. The build checks both the certificate and the module's build, and fails on either mismatch, because at least ten builds share one upstream package name ([CONTAINER_IMAGES.md](spec/CONTAINER_IMAGES.md#the-fips-variant-images-pins)).

**The probe.** At every container start a probe (`support/fips-probe/image-engagement.mjs`) does the following, and requires all of it:

- It makes calls of P-256 ECDH, AES-256-GCM, HKDF-SHA-256, HMAC-SHA-256, and SHA-256, at the parameter shapes the AEAD and the application key derivation pass, not the key-agreement derivation's ([Cryptographic algorithm inventory](#cryptographic-algorithm-inventory)).
- It makes the rotation's value draw and AES-KW wrap.
- It checks, in the same process, that the validated module is loaded, and that OpenSSL refuses an MD5 digest and an RSA-1024 key generation, which no FIPS provider serves. A call served by an uncertified provider therefore cannot pass for one the module performed.

CI runs the probe against the image built for amd64 on every change that can affect it, and against one built for arm64 on a release pull request and on a dispatch only (`.github/workflows/image_smoke.yaml`). The release workflow runs it in the pushed image of each architecture before that image is signed or tagged (`.github/workflows/release.yaml`).

**Receipt signing's ECDSA is not measured.** No probe leg covers it. What supports it is the certificate's approved-algorithm list and the `crypto.subtle` call path.

**The certificate.** It is [CMVP 5438](https://csrc.nist.gov/projects/cryptographic-module-validation-program/certificate/5438), "Amazon Linux 2023 OpenSSL FIPS Provider": vendor Amazon Web Services, Inc.; FIPS 140-3, overall level 1; active; validated 7/27/2026 by atsec information security corporation; sunset 7/26/2031. Its fields are in [What certificate 5438 attests](spec/CONTAINER_IMAGES.md#what-certificate-5438-attests). Its Caveat, verbatim: "When operated in approved mode. When installed, initialized and configured as specified in Section 11.1 of the Security Policy. No assurance of minimum security of SSPs (e.g., keys, bit strings) that are externally loaded, or of SSPs established with externally loaded SSPs."

- **Section 11.1** requires the Amazon Linux 2023 system to be in the FIPS validated configuration, a host state the image cannot supply for itself.
- **An SSP is a sensitive security parameter.** Alcove's key schedule mixes in a pre-shared secret the module did not generate. The module makes no assurance about that secret's strength, and neither does this document. How it is generated and exchanged is in [SECURITY_DESIGN.md](SECURITY_DESIGN.md#bootstrapping-a-shared-secret).

**The operational environments.** The four tested environments are Amazon Linux 2023 on EC2 `c7g.metal` (AWS Graviton3) and `c6i.metal` (Intel Xeon Platinum 8375C), each with the processor's cryptographic acceleration on and off. The three vendor-affirmed ones are AWS Snowball and Snowcone appliances ([the full rows](spec/CONTAINER_IMAGES.md#the-tested-and-vendor-affirmed-operational-environments)).

- **None of the seven is a container or a virtual machine,** so a container running this module is not running in a tested environment on any host. The policy prints beneath the vendor-affirmed rows that CMVP "makes no statement as to the correct operation of the module or the security strengths of the generated keys when so ported if the specific operational environment is not listed on the validation certificate".
- **The image does not put the host in FIPS mode and cannot.** Supplying that host is the operator's. At every start the image reports whether its own cryptography is served by the module and what `/proc/sys/crypto/fips_enabled` says, and it warns rather than refusing (`docker-entrypoint-fips.sh`).
- **What each host supports** is in [fips-variant-image.md](notes/fips-variant-image.md#the-three-tiers-a-claim-has-to-distinguish). A host not in FIPS mode supports no claim at all.

**On your agency's own base image.** The [documented build](DEPLOYMENT.md#building-on-your-agencys-fips-base-image) puts Alcove on a base image you choose and uses that base's module.

- The same probe runs at every start, and the startup report names the module the build read. Alcove does not check whether that module is certified.
- What this section says of certificate 5438 is true of that image only if its base has the module that certificate names. For any other module, the certificate, its conditions, and its tested environments are yours to read, and this document claims nothing about them.
- For Red Hat Universal Base Image (UBI) 9, this repository records what [certificate 5573](spec/CONTAINER_IMAGES.md#what-certificate-5573-attests) says: its tested environments name no container and no ARM processor. Red Hat does not support or certify an Alcove image built on its base.

**What a product that embeds a module may say.** Entry P-17 of the [CMVP FAQ](https://csrc.nist.gov/Projects/cryptographic-module-validation-program/faqs) (retrieved 2026-08-10) states: "A product which uses an embedded validated cryptographic module cannot claim itself to be validated; only that it utilizes an embedded validated cryptographic module." It adds: "There is no assurance that a product is correctly utilizing an embedded validated cryptographic module". Entry P-18 lets a vendor call its product FIPS 140-3 "compliant" where it "believes its product implementation meets the FIPS 140-3 requirements" without CMVP validation. This project does not use that word.

#### Where an unqualified claim fails

- **Quick exchanges.** With no pre-shared secret there is no session key, so there is no application AEAD at all and the scoped claim does not reach them. What protects them is the channel: the SSH session on SFTP, and on a shared folder whatever transport and access controls its operator configures. On either, the server's or folder's administrator can read the files ([PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe)).
- **Data at rest.** Alcove encrypts nothing on disk. The key file, the signing key file, the exchange records, and a result CSV written to an output path are written unencrypted at owner-only permissions (`0600` on Unix, a restricted ACL on Windows), so at-rest confidentiality is the deploying agency's storage or full-disk encryption rather than a control this software provides. See [SC-28](#nist-sp-800-53) and [SECURITY_DESIGN.md#key-file-security](SECURITY_DESIGN.md#key-file-security).
- **The web application.** Its key exchange and any receipt signature it makes run on the browser's own Web Crypto implementation, and its PSI in WebAssembly, with no validated module beneath them. On a receipt whose partner signed in the `-fips` image, only the partner's signature can be module-backed ([receipt-signing-fips-boundary.md](notes/receipt-signing-fips-boundary.md#what-a-scoped-fips-claim-may-and-may-not-say-about-receipt-signing)).
- **The PSI scheme itself.** The masking is an elliptic-curve construction over P-384 that no NIST publication specifies and no module certificate approves as a scheme. It runs in BoringSSL, inside a vendored WebAssembly module or the native addon the CLI loads where a prebuild ships for the platform, neither of which an OpenSSL provider can reach ([fips-provider-surface.md](notes/fips-provider-surface.md)). What is unapproved is the scheme rather than its implementation, so no validated module and no future image makes the PSI layer approved. No outside cryptographer has reviewed the masking either: the project's own review is all it has had.
- **Protocol composition in JavaScript.** The key schedule, the AEAD envelope and its sequence discipline, the canonical encoding, and the receipt's domain separation and per-signer binding are composed in application JavaScript above primitive calls. CMVP validates modules, not protocols, so the result is never a validated protocol ([key-establishment-fips-boundary.md](notes/key-establishment-fips-boundary.md), [receipt-signing-fips-boundary.md](notes/receipt-signing-fips-boundary.md)).

#### What an authorizing official is being asked to accept

- **The AEAD's module is embedded, and its environment is on no certificate.** On a recurring exchange, the AES-256-GCM wrap is what keeps the exchange confidential from a transport administrator, an SFTP server operator, a file-sync provider, and anyone who can read the shared folder. The scoped claim and its condition above are the whole of the FIPS answer for that wrap.
- **The PSI layer has no FIPS answer.** It is what keeps the partner from learning your records outside the intersection, and it runs an unapproved scheme outside any validated module.
- **What CMVP says of cryptography that is not validated.** Entry P-4 of the CMVP FAQ (retrieved 2026-08-10) states: "Non-validated cryptography is viewed as providing no protection to the information or data -- in effect the data would be considered unprotected plaintext." It continues: "In essence, if cryptography is required, then it must be validated."

Whether the scoped claim is enough for a given authorization is the authorizing official's decision, and this document does not make it.

#### Constraining the SSH layer is a separate, achievable control

Restricting an SFTP exchange's SSH transport to approved algorithms is independent of everything above and available on any image. It is not a validated-module claim. The settings and the measured default offer are in [FIPS_SFTP_PROFILE.md](FIPS_SFTP_PROFILE.md#the-default-offer-measured-inside-the-image). The FIPS-configured build measured there did not narrow the offer to approved algorithms alone: it still offered `diffie-hellman-group-exchange-sha256`, whose modulus the server chooses, and the profile's `kex` list removes it. The host-key type is the partner server's to restrict.

#### The post-quantum and FIPS plan

This section says what each artifact ships today, what is planned next, and the event that starts each planned step. A planned step is not shipped, and none has a date. The reasoning is in [key-establishment-fips-boundary.md](notes/key-establishment-fips-boundary.md).

**What ships today**

- **The default image and the browser application.** No validated module. Where both parties' runtimes pass the ML-KEM-1024 detection, as the CLI and Chromium-based browsers do, the key exchange adds ML-KEM-1024 beside P-256 (key-exchange suite 4). Any other pair runs suite 3, P-256 alone ([KEY_EXCHANGE.md](spec/KEY_EXCHANGE.md#suite-4-p-256-ecdh-with-ml-kem-1024)).
- **The `-fips` image.** The module of certificate 5438. Its key exchange offers suite 3 alone, because that module refuses ML-KEM and suite 4 is not marked approved ([Suite 4 and the FIPS variant](notes/key-establishment-fips-boundary.md#suite-4-and-the-fips-variant)). Its signatures are ECDSA over P-256 alone, because the module is not known to perform ML-DSA-87.
- **A build on your agency's base image.** One [documented build](DEPLOYMENT.md#building-on-your-agencys-fips-base-image) layers Alcove onto the FIPS base image your agency chooses. CI builds and probes it on the bases and changes [Testing](TESTING.md#fips-base-image-build) lists. The project publishes no image built this way.
- **Receipt signing.** Since 0.9.0-beta.2, a new signing key signs with ML-DSA-87 beside ECDSA where the runtime can, as Node in the default image and Chromium do. Every other runtime, the `-fips` image included, makes an ECDSA-only key. A key made earlier, or in a runtime that cannot sign with ML-DSA-87, keeps signing with ECDSA until its holder makes a new key, which each partner then trusts ([SIGNED_RECEIPT.md](spec/SIGNED_RECEIPT.md#signing-formats-v2-ml-dsa-87-beside-ecdsa-over-p-256)).
- **No post-quantum form at all.** The PSI masking, the SSH layer of an SFTP exchange, and the DTLS layer of a WebRTC exchange are classical, and the project knows of no quantum-safe PSI construction to replace the masking ([Post-quantum horizon](notes/key-establishment-fips-boundary.md#post-quantum-horizon)).

**What is planned, and what starts each step.** The project re-reads the sources of these triggers on a monthly dated check ([The dated wait](notes/key-establishment-fips-boundary.md#the-dated-wait)).

| Step | What it will be | What starts it |
|------|-----------------|----------------|
| The move to a validated successor module | The `-fips` image moves from certificate 5438 to a newer Amazon Linux OpenSSL FIPS Provider. Its probe and this document then name the new certificate, and ML-KEM and ML-DSA are measured again on it. The move follows validation in a timely fashion, with no number of days committed. | CMVP lists that newer provider as validated. |
| Suite 4 and dual signing in the `-fips` image | The image offers the ML-KEM-1024 hybrid and signs with ML-DSA-87 once its module performs them. It takes neither from outside its validated module. | A validated module the image can ship covers both. Certificate 5586's provider, OpenSSL FIPS Provider 3.5.9, approves both and passed both in a measurement on linux/arm64, but its tested environments include no Amazon Linux, no Linux on ARM, and no container. The image does not ship it, and waits for its own module's successor. |
| Dual signing in Firefox and Safari | The browser application in that browser signs with both algorithms, as it does in Chromium, with no change to the build. | A release whose Web Crypto offers ML-DSA-87 by default. Firefox has it from version 164 behind a preference that is off by default; Safari did not offer it as of 27.2. |
| A native Windows artifact | A Windows build of the command line application on a validated module, with no container. The [Windows install without a container](NATIVE_INSTALL.md) is not this artifact: it has no validated module. | Deferred until an agency asks for Windows FIPS without containers, or a validated module lists Windows 11. |

**A build on a FIPS 140-3 validated module is maintained throughout.** The `-fips` image stays on certificate 5438 until a successor is validated. Moving a module does not widen the claim: its conditions and limits are read again against the successor's own certificate and security policy.

**The federal dates.**

- [NIST IR 8547](https://doi.org/10.6028/NIST.IR.8547) (October 2026), section 4: "NIST will deprecate quantum-vulnerable public-key cryptography after 2030 and disallow its use under NIST standards and guidelines after 2035."
- Executive Order 14412 (June 22, 2026; 91 FR 38483), section 4(b), directs the Office of Management and Budget to issue guidance requiring each agency to "transition all HVAs and high impact systems to use PQC for key establishment by December 31, 2030" and "for digital signatures by December 31, 2031". HVAs are high value assets, and the order excludes National Security Systems.
- IR 8547, section 4, states the same two dates for those systems and adds that "Agencies must give the same priority to other systems with highly sensitive data".

What the order, OMB Memorandum M-26-15, and IR 8547 each say is compared in [What the publications state](notes/key-establishment-fips-boundary.md#what-the-publications-state). This document does not classify any agency's system.

### Section 508 and accessibility

[ACCESSIBILITY.md](ACCESSIBILITY.md) is the project's self-assessment. It maps each WCAG 2.1 Level A and AA criterion to a test, a check, or a written judgment for the web application and the console, answers WCAG 2.0 Level A and AA for the command line application, answers the provisions of the Revised Section 508 Standards (36 CFR Part 1194), and lists the gaps still open. The command line application does not meet one WCAG 2.0 criterion and meets two in part.

Two accessibility conformance reports (VPAT®, self-assessed) are generated from it and checked against it:

- The [Section 508 report](ACCESSIBILITY_REPORT.md) answers WCAG 2.0 Level A and AA and the Section 508 provisions.
- The [WCAG 2.1 report](ACCESSIBILITY_REPORT_WCAG.md) answers WCAG 2.1 Level A and AA, for the web application and the console.

These are the project's own record, not a third-party evaluation, and this document does not determine whether Section 508 applies to a given deployment. Passes with two screen readers, NVDA and VoiceOver, were run on 2026-12-28. The reports rate the criteria the remaining faults fail Partially Supports, so neither application is claimed to meet WCAG 2.0 or 2.1 Level AA in full. A second screen-reader pass comes during the 1.0.0 review ([ROADMAP.md](ROADMAP.md)).

### Export control (EAR)

- Alcove's source code is publicly available.
- Every primitive in the [algorithm inventory](#cryptographic-algorithm-inventory) below is adopted by a standards body or published, and so is the protocol Alcove composes from them, in its public [specification](spec/README.md).
- The container images and the hosted web application are built from that source.
- The vendored PSI engine ships compiled code only. Its source is this repository's `engine/` directory. For the engine builds in `v0.9.0-beta.1` and `v0.9.0-beta.2`, it is the public [georgetown-mdi/OpenMinedPSI](https://github.com/georgetown-mdi/OpenMinedPSI) fork, which must stay public.

This document states no export classification of Alcove and does not decide whether an export notification is needed. No counsel has reviewed the question, and this document has not been checked against the regulation. A review would start from [15 CFR 734.3](https://www.ecfr.gov/current/title-15/section-734.3), [742.15(b)](https://www.ecfr.gov/current/title-15/section-742.15), and [772.1](https://www.ecfr.gov/current/title-15/section-772.1).

## Cryptographic algorithm inventory

The table lists every cryptographic primitive the two parties' code uses, one row each, with the specification section that governs it. It adds the library, quantum exposure, and pinning check of each primitive to the [scoped claim](#the-scoped-claim) above, and does not restate that claim.

Two things are not the parties' code. The last two rows cover the signatures that let an operator verify a release and the connection that delivers the hosted web application: both are third parties' choices, so their key types are unmeasured here. The relay services under `infra/relay/` are outside the table: they derive proof keys with HKDF-SHA-256 and check HMAC-SHA-256 proofs through Python's `hmac` and `hashlib`, and coturn checks the TURN credential.

How to read the columns:

- **Library.** `crypto.subtle` is Node's Web Crypto, backed by OpenSSL, in the CLI, and the browser's own Web Crypto in the web application.
- **FIPS position.** "Dispatch" means what the scoped claim means by it, under that claim's bounds: in the `-fips` image, on a host in FIPS mode, for a recurring SFTP or filedrop exchange, the validated module's code performs the operation at a parameter shape certificate 5438's approved-algorithm table lists. "Measured" means the container-start probe makes that call. Neither means the operation runs as an approved service. The default image and the browser application embed no validated module, so no row has a FIPS position for them.
- **Quantum exposure.** Whether a cryptanalytically relevant quantum computer breaks the primitive. Shor's algorithm solves the elliptic-curve and finite-field discrete-logarithm problems and factors RSA moduli, so it breaks every classical public-key row. Grover's search only weakens a symmetric key or a hash, at most halving its strength in bits. Which runtimes take the post-quantum rows is in [the plan](#the-post-quantum-and-fips-plan).
- **Pinning check.** The test or check that fails when the primitive's output changes. Paths are under `packages/core/test/` unless they name an application or a package; `kex.test.ts`, `kexSuite4.test.ts`, and `keyAgreement.test.ts` are in `packages/session/test/`, `relayCredential.test.ts` is in `packages/relay/test/`, and `relayRegistrarProof.test.ts` is in `packages/relay-protocol/test/`. An independent known answer comes from outside Alcove's code: Node's OpenSSL-backed `crypto`, the `openssl` command, or a published RFC vector. `npm run check:vectors` regenerates every generated file under `packages/testkit/vectors/` from its generator and fails on a difference, apart from the ECDSA signature values, which are randomized and which it masks (`scripts/check-vectors-generators.mjs`). A row with no such check says so.

| Primitive | Purpose | Algorithm and parameters | Library | FIPS position | Quantum exposure | Pinning check | Spec |
|-----------|---------|--------------------------|---------|---------------|------------------|---------------|------|
| PSI group | Masks each party's linkage values so that only the intersection is revealed. | Commutative encryption in the P-384 group: each value is hashed to a curve point by the RFC 9380 hash to the curve, suite `P384_XMD:SHA-384_SSWU_RO_` under Alcove's own domain separation tag, and multiplied by a per-exchange random scalar from BoringSSL's generator (note 1). | BoringSSL inside the vendored `@openmined/psi.js`: WebAssembly in the browser, a native addon in the CLI with WebAssembly as its fallback. | None in any image. No NIST publication specifies the scheme, and no OpenSSL provider reaches BoringSSL ([Where an unqualified claim fails](#where-an-unqualified-claim-fails)). | Broken by Shor, which recovers a masking scalar from a point and its masked image. A party could then test guessed values against the partner's masked set. | Independent known answer: `packages/psi/test/psiP384MaskingKnownAnswer.test.ts` checks an independent implementation of the RFC 9380 map against the RFC's own vectors and against `vectors/psi-p384-masking-vectors.json`, and checks the engine's masked, re-masked and unmasked points against that file on the WebAssembly and the native backend. `vectors/psi-engine-wire-vectors.json` pins the engine's own bytes for fixed keys (`packages/psi/test/psiEngineWireVectors.test.ts`, and the native addon against them in `packages/psi/test/psiEngineWireVectorsNative.test.ts`). `vectors/psi-intersection-vectors.json` pins the resolved intersection (`packages/psi/test/psiIntersectionVectors.test.ts`). | [PSI base function](spec/PROTOCOL.md#psi-base-function) |
| Key agreement | Authenticates both parties and derives the session key, on every recurring SFTP or filedrop exchange and every WebRTC exchange. A quick exchange runs none. | The Noise NNpsk0 pattern over ephemeral P-256 ECDH, with a 256-bit pre-shared secret as `psk0`, a SHA-256 handshake hash, and HMAC-SHA-256 confirmation tags. The shared secret is derived with `deriveKey` into a non-extractable HKDF key for the key-agreement KDF below. | `crypto.subtle` | ECDH: dispatch, measured. No approved-service claim: the certificate conditions the SP 800-56A assurances on an application that implements TLS, which Alcove is not. No certificate attests the schedule composed above it. | ECDH is broken by Shor. A recorded transcript stays confidential against an adversary who solves the Diffie-Hellman but never held the pre-shared secret, which is mixed into the chaining key. On suite 4 it also stays confidential against one who holds that secret, unless ML-KEM-1024 is broken too (the row below). | Independent known answer: `vectors/kex-vectors.json`, from a Node `crypto` generator, checked by `kex.test.ts` and `apps/web/test/browser/kex.test.ts`. `kex.test.ts` also anchors the curve to the RFC 6979 section A.2.5 key pair. | [P-256 authenticated key exchange](spec/KEY_EXCHANGE.md#p-256-authenticated-key-exchange) |
| Key encapsulation | Adds a post-quantum shared secret to the key agreement on key-exchange suite 4, which two parties take where both runtimes pass its detection. | ML-KEM-1024 (FIPS 203). The initiator's encapsulation key and the responder's ciphertext are sent beside the P-256 shares. The shared secret is a non-extractable HKDF key from `encapsulateKey` or `decapsulateKey`, mixed into the chaining key after the ECDH input and into the rotation and history inputs. | `crypto.subtle` | None. The suite is not marked approved, so the `-fips` image never offers it, and the default image and the browser application embed no validated module. | Not broken by Shor: its security rests on Module-LWE, which no known quantum algorithm solves. | Independent known answer: `vectors/kex-vectors.json`'s suite-4 case, from a `node:crypto` generator, checked by `kexSuite4.test.ts` in both roles and by `apps/web/test/browser/kex.test.ts`. Both also check the platform's decapsulation against a published ML-KEM-1024 vector from Wycheproof, recorded in the same file. | [Suite 4](spec/KEY_EXCHANGE.md#suite-4-p-256-ecdh-with-ml-kem-1024) |
| KDF: key agreement | The one derivation over the ECDH shared secret: the Noise `ee` input, the rotation input and the rotation-history input. | SP 800-56C Rev. 2 two-step HKDF-SHA-256 with a 64-byte zero salt, the fixed info `uPartyInfo||vPartyInfo` (266 bytes on suite 3 and 286 on suite 4, every item fixed-length) and a 2048-bit output whose first 768 bits are used. On suite 4 the rotation and history inputs are then derived again, by HKDF-SHA-256 keyed with the ML-KEM-1024 shared secret over those two blocks as salt. | `crypto.subtle` | Dispatch. Within every parameter CAVP certificate A7440 records as tested; the record lists no salting method (SC-12). The container-start probe makes no call of this shape, and no approved-service claim is made. | Weakened by Grover, not broken. An output is as exposed as the shared secret. | Independent known answer: `vectors/kex-vectors.json`, whose generator computes it with `node:crypto`'s `hkdfSync`, checked through `deriveKey` by `kex.test.ts`, `keyAgreement.test.ts`, `kexSuite4.test.ts` (the suite-4 case) and `apps/web/test/browser/kex.test.ts`. | [P-256 authenticated key exchange](spec/KEY_EXCHANGE.md#p-256-authenticated-key-exchange), The key-agreement derivation |
| KDF: Noise chaining | The key schedule's mixing steps. | HKDF-SHA-256 (RFC 5869) with the chaining key as salt and an empty info string, issued as one call for each step's output blocks. | `crypto.subtle` | Dispatch. The container-start probe makes an HKDF call of the application KDF's shape, not this row's salt, info and output length. The certificate's policy states no use-context condition on HKDF, and no approved-service claim is made. | Weakened by Grover, not broken. | Independent known answer: `kex.test.ts` checks it against RFC 5869 test case 3, and the `vectors/kex-vectors.json` generator writes the HMAC chain out in full. | [P-256 authenticated key exchange](spec/KEY_EXCHANGE.md#p-256-authenticated-key-exchange), Key schedule |
| KDF: application | Every other derived key or value: the AEAD keys, the session and confirmation keys, the rotation's wrapping keys and the next shared secret, the abort token, the receipt binder and payload-MAC keys, the WebRTC peer ids, the relay key and exchange id, the relay proof keys, the terms-update keys, and the rotation history's verifier and its proof and notice keys. | HKDF-SHA-256 with a fixed salt and a domain-separation label as the info string. The labels form one disjoint, prefix-free space. The parties' code uses no other KDF. | `crypto.subtle` | Dispatch, measured, as the row above. | Weakened by Grover, not broken. An output is as exposed as the key it is derived from. | Independent known answers: the AEAD keys (`vectors/aead-envelope-vectors.json`); the session and confirmation keys, the next shared secret, and the rotation's wrapping keys (`vectors/kex-vectors.json`, checked by `kex.test.ts` and `apps/web/test/browser/kex.test.ts`); the peer ids (`vectors/webrtc-interop-vectors.json`); the relay key and exchange id (`relayCredential.test.ts`, from `openssl kdf`); the relay proof keys (`vectors/relay-proof-vectors.json`); the abort token (`abortToken.test.ts`); and the receipt payload-MAC keys, the terms-update partnership identifier, and the terms-update MAC key (`vectors/receipt-terms-derivation-vectors.json`, checked by `receiptTermsDerivationVectors.test.ts`). A MAC key shows only through the MAC it keys, and a wrapping key only through the values it wraps. The receipt binder is the module's own output in `vectors/signed-receipt-vectors.json`. The rotation history's values are in `vectors/kex-vectors.json`, checked by `kex.test.ts`. `labelSpace.test.ts` checks that the labels are distinct and prefix-free. | [The domain-separation label space](spec/KEY_EXCHANGE.md#p-256-authenticated-key-exchange) |
| MAC | The key-confirmation tags, the salted record commitments, the receipt payload MACs, the terms-update MAC, the relay registrar request proof, the WebSocket relay proof, and the rotation history's proofs and notices. | HMAC-SHA-256. | `crypto.subtle` | Dispatch, measured. | Weakened by Grover, not broken. | Independent known answers: the confirmation tags (`vectors/kex-vectors.json`) and the relay proofs (`vectors/relay-proof-vectors.json`, and the OpenSSL vector block in [RELAY_CREDENTIALS.md](spec/RELAY_CREDENTIALS.md) that `relayRegistrarProof.test.ts` reads). The record commitments are the module's own output in `vectors/exchange-record-vectors.json`, reproduced by `apps/web/test/browser/exchangeRecord.test.ts`. The receipt payload MACs and the terms-update MAC are independent known answers in `vectors/receipt-terms-derivation-vectors.json`, checked by `receiptTermsDerivationVectors.test.ts`. | [Commitment scheme](spec/EXCHANGE_RECORD.md#commitment-scheme), [Receipt content](spec/EXCHANGE_RECORD.md#receipt-content) |
| Digest | The key-exchange handshake hash, the agreed-terms hash, the signing-certificate fingerprint a partner pins, the invitation checksum, and the SSH host-key fingerprint. | SHA-256. | `crypto.subtle` | Dispatch, measured. | Weakened by Grover, not broken. | Independent known answers: the handshake hash (`vectors/kex-vectors.json`) and the invitation checksum (`vectors/webrtc-interop-vectors.json`). The certificate fingerprint and the terms hash are the module's own output in `vectors/signing-cert-vectors.json` and `vectors/exchange-record-vectors.json`, reproduced by the browser suites under `apps/web/test/browser/`. | [The agreed-terms hash](spec/EXCHANGE_RECORD.md#the-agreed-terms-hash), [Signing identity and certificate pinning](spec/SIGNED_RECEIPT.md#signing-identity-and-certificate-pinning) |
| Signature: certificate | Binds a party's signing public key to its identity. The partner pins the certificate's fingerprint. | ECDSA over P-256 with SHA-256. Self-signed by the party's own key over a domain-separated canonical body, with no certificate authority. | `crypto.subtle` | The scoped claim names ECDSA for receipt signing only and makes no separate statement about this self-signature, which is the same `crypto.subtle` call. ECDSA is on certificate 5438's approved-algorithm list. No probe leg measures it. | Broken by Shor, which lets a signature be forged from the public key. A dual certificate adds an ML-DSA-87 self-signature beside it (the ML-DSA-87 rows below); an ECDSA-only certificate, which a runtime without ML-DSA-87 makes, has none ([The dated wait](notes/key-establishment-fips-boundary.md#the-dated-wait)). | Verify-only: `vectors/signing-cert-vectors.json` contains self-signatures made by `openssl`, loaded by `packages/signing/test/signingIdentity.test.ts` and `apps/web/test/browser/signedReceipt.test.ts`, with the fingerprint and public coordinates as deterministic anchors. ECDSA signing is randomized, so no signing known answer exists. | [Signing identity and certificate pinning](spec/SIGNED_RECEIPT.md#signing-identity-and-certificate-pinning) |
| Signature: receipt | Signs the statement both parties derive after an exchange, so that a third party given the pinned fingerprints can check that both signed it. | ECDSA over P-256 with SHA-256, over the shared receipt content plus the signer's certificate fingerprint and handshake role. | `crypto.subtle` | Named in the scoped claim and on certificate 5438's approved-algorithm list. No probe leg measures its dispatch. | Broken by Shor, as the row above. A block under a dual certificate adds an ML-DSA-87 signature beside it, as the row above. | Verify-only: `vectors/signed-receipt-vectors.json` contains signatures made by `openssl` over bytes assembled from the spec, checked by `packages/records/test/signedReceipt.test.ts`, `packages/records/test/signedReceiptVerification.test.ts`, and `apps/web/test/browser/signedReceipt.test.ts`. No signing known answer exists, as the row above. | [Receipt signature](spec/EXCHANGE_RECORD.md#receipt-signature) |
| Signature: certificate, ML-DSA-87 | Binds a dual v2 certificate's ML-DSA-87 public key to its identity, beside the ECDSA self-signature, so the fingerprint a partner pins covers both keys. | ML-DSA-87 (FIPS 204), the pure form with an empty context string, over the same domain-separated canonical body the ECDSA self-signature covers, which includes the ML-DSA-87 public key. A dual certificate self-verifies only when both signatures do. | `crypto.subtle` | None. The `-fips` image's module is not known to perform ML-DSA-87, so there is no dispatch claim and no probe leg ([SIGNED_RECEIPT.md](spec/SIGNED_RECEIPT.md#where-a-runtime-offers-ml-dsa-87)). | Not broken by Shor: its security rests on lattice problems (Module-LWE and Module-SIS), which no known quantum algorithm solves. | Verify-only: the `v2` section of `vectors/signing-cert-vectors.json` holds dual certificates whose ML-DSA-87 self-signatures verify, loaded by `packages/records/test/signingVectorsV2.test.ts` and `apps/web/test/browser/signedReceipt.test.ts`, each of which fails when either the ECDSA or the ML-DSA-87 half is changed. ML-DSA-87 signing is randomized, so no signing known answer exists. The generator makes the ML-DSA-87 signatures through `crypto.subtle`, so the vectors do not independently confirm that `crypto.subtle` signs the pure, empty-context form ([Limits](spec/SIGNED_RECEIPT.md#limits)). | [The v2 certificate](spec/SIGNED_RECEIPT.md#the-v2-certificate) |
| Signature: receipt, ML-DSA-87 | Signs the same facts as the ECDSA receipt signature, so that a receipt can still be told from a forgery after a break of P-256. | ML-DSA-87 (FIPS 204), the pure form with an empty context string, over the same signer-bound bytes as the ECDSA receipt signature, under the certificate's ML-DSA-87 public key. Each dual block carries both signatures, and the two blocks of a receipt are independent. | `crypto.subtle` | None, as the row above. | Not broken by Shor, as the row above. | Verify-only, as the row above: the `v2` section of `vectors/signed-receipt-vectors.json` holds a dual, an ECDSA-only and a mixed receipt, checked by `packages/records/test/signingVectorsV2.test.ts` and `apps/web/test/browser/signedReceipt.test.ts`, which change each half of each signature in turn. The ML-DSA-87 signatures come from `crypto.subtle`, with the limit the row above states. No signing known answer exists. | [The v2 signed receipt](spec/EXCHANGE_RECORD.md#the-v2-signed-receipt) |
| Payload AEAD | Wraps every protocol message and all exchange data after the key exchange, on every recurring SFTP or filedrop exchange and every WebRTC exchange. A quick exchange has none. | AES-256-GCM with one key per direction from the application KDF and a 128-bit tag. The 96-bit IV is built from the per-direction sequence number, the deterministic construction of SP 800-38D section 8.2.1. Envelope version 2, which two parties on a current build negotiate, encrypts a frame in chunks, adds the chunk index to the IV, and binds each chunk's position in the frame as associated data. Version 1, used with a partner on an earlier build, encrypts a frame in one call with no associated data. | `crypto.subtle` | Dispatch, measured. A non-approved service on certificate 5438's own terms, because the caller supplies the IV. | Weakened by Grover, not broken: a 256-bit key keeps about 128 bits of strength. Its key derives from the session key, so the key-agreement row's exposure applies to it. | Independent known answer: `vectors/aead-envelope-vectors.json`, from Node's `createCipheriv` and `hkdfSync`, checked by `packages/session/test/encryptedMessageConnection.test.ts`, which also pins the per-direction key derivation. Version 2: `vectors/aead-chunked-envelope-vectors.json`, from Node's `createCipheriv`, checked by `packages/session/test/chunkedEnvelope.test.ts`. | [Application-layer AEAD](spec/CHANNEL_SECURITY.md#application-layer-aead), [The chunked envelope](spec/CHANNEL_SECURITY.md#the-chunked-envelope-version-2), [IV construction](spec/CHANNEL_SECURITY.md#iv-construction-and-sp-800-38d-conformance) |
| Key wrap | Sends each party's rotation value to the partner on every recurring SFTP or filedrop exchange and every WebRTC exchange: the initiator's in key-exchange message 3, the responder's in terms message 2. A quick exchange has none. | AES-KW (SP 800-38F; the RFC 3394 algorithm), `crypto.subtle` `wrapKey` and `unwrapKey`, under a 256-bit key the application KDF derives from the session key with a label for each sender, straight to a non-extractable key. A 32-byte value wraps to 40 bytes. | `crypto.subtle` | Dispatch, measured. The container-start probe makes the wrap and unwrap in its `aes_kw_wrap_round_trip` leg, which fails the verdict when it fails, and an engaged transcript recorded that leg completing ([The AES-KW row](spec/CONTAINER_IMAGES.md#the-aes-kw-row-behind-the-rotations-wrap)). The scoped claim's list of algorithms does not name AES-KW. | Weakened by Grover, not broken. Its key derives from the session key, so the key-agreement row's exposure applies to it. | Independent known answers: `vectors/kex-vectors.json` holds both wrapped values, computed with OpenSSL's `id-aes256-wrap` by its generator and checked by `kex.test.ts` and `apps/web/test/browser/kex.test.ts`. `kex.test.ts` also checks `crypto.subtle` AES-KW against the RFC 3394 section 4.6 vector. | [Shared-secret rotation](spec/SHARED_SECRET_ROTATION.md) |
| Random draw: rotation value | Each party's 32-byte contribution to the next shared secret, drawn once per authenticated run. | A 256-bit HMAC-SHA-256 key drawn with `crypto.subtle.generateKey` and exported raw, held as a key so that `wrapKey` can wrap it. | `crypto.subtle` | No dispatch claim. The container-start probe makes the draw in its `rotation_value_draw` leg, which fails the verdict when it fails, and an engaged transcript, where the default provider is unreachable, recorded that leg completing ([The AES-KW row](spec/CONTAINER_IMAGES.md#the-aes-kw-row-behind-the-rotations-wrap)). Which generator produced the bytes is unmeasured. | Neither algorithm attacks a random draw. The next shared secret derived from it is as exposed as the application KDF row states. | No known answer: the value is random. `termsRotation.test.ts` checks that each run draws a fresh responder value. | [Shared-secret rotation](spec/SHARED_SECRET_ROTATION.md) |
| TURN credential | Alcove computes coturn's time-limited TURN credential locally, in the CLI and the browser, to authorize use of a relay for a WebRTC connection. | HMAC-SHA-1, keyed with the relay key. coturn's credential format fixes the algorithm. | `crypto.subtle` | Outside the scoped claim. This document makes no FIPS statement about it. | Weakened by Grover, not broken. It protects nothing Alcove relies on: the spec states that the exchange's confidentiality and authentication rest on DTLS and the key exchange, not on it. | Independent known answer: `relayCredential.test.ts` checks a credential computed by `openssl dgst -sha1 -hmac`. `infra/relay/verify.sh` repeats the keying check against a running coturn. | [Relay credential derivation](spec/RELAY_CREDENTIALS.md#relay-credential-derivation) |
| SSH | Encrypts and authenticates an SFTP connection. It is the only protection of a quick SFTP exchange, and the layer beneath the AEAD on a recurring one. | Negotiated with the server. Alcove sets no default list, so `ssh2`'s defaults apply, minus every key exchange built on a primitive the process cannot perform. An operator may replace the cipher, MAC, key-exchange, and compression lists, including with algorithms outside `ssh2`'s default offer, but not the host-key type. The lists are in [FIPS_SFTP_PROFILE.md](FIPS_SFTP_PROFILE.md) and the mechanics in [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md#connectionprovider_options). | `ssh2`, in the CLI | No validated-module claim. The profile constrains negotiation to approved algorithms, which is a separate control ([Constraining the SSH layer](#constraining-the-ssh-layer-is-a-separate-achievable-control)). | Broken by Shor: every key exchange and host-key type the [measured offer](FIPS_SFTP_PROFILE.md#the-default-offer-measured-inside-the-image) lists is a classical elliptic-curve, finite-field, or RSA construction. Its ciphers and MACs are weakened by Grover, not broken. | No known-answer check of the SSH primitives, which are `ssh2`'s. `apps/cli/test/integration/sftpKexOffer.test.ts` reads the offered key exchanges off the wire and pins the narrowing. The offer inside the FIPS image is a one-time capture recorded in FIPS_SFTP_PROFILE.md. | [Upgrading the SFTP stack](spec/SFTP_STACK.md#key-exchange-ciphers-and-delete-of-a-missing-path) |
| SSH: browser client | Encrypts and authenticates a browser party's SFTP connection, through the SFTP relay, on the hosted web app's SFTP runs, one-off and saved, as either party. It is the layer beneath the AEAD on every browser SFTP exchange, and alone protects the sign-in in transit. | The client offers only ECDH key exchanges (`ecdh-sha2-nistp256`, `-384`, `-521`), AES-256-GCM or AES-256-CTR, and HMAC-SHA-2. It accepts a host key of each of these types: `ssh-ed25519` (RFC 8032, RFC 8709), verify-only; `ecdsa-sha2-nistp256`, `-384` and `-521` (RFC 5656); and an RSA key signing with `rsa-sha2-512` or `rsa-sha2-256` (RFC 8332). ECDSA over P-256 with SHA-256 signs the client's authentication with a non-extractable key, or the client signs in with a password typed at the run. The library's code runs the rest of the session. | `crypto.subtle` (Ed25519 verification and the client key's ECDSA signing), and `@microsoft/dev-tunnels-ssh` over the browser's Web Crypto for the rest | None. The browser application embeds no validated module. | Broken by Shor: every key exchange and host-key type it offers is classical. Its ciphers and MACs are weakened by Grover, not broken. | Ed25519: an independent known answer, the RFC 8032 section 7.1 test 1 vector, and a signature made by `node:crypto`, in `apps/web/test/unit/psi/browserSsh/ed25519PublicKeyAlgorithm.test.ts`. The client's ECDSA signature is checked by `node:crypto` in `nonExtractableEcdsaKey.test.ts` beside it. `apps/web/test/browser/browserSshClient.test.ts` completes a session against OpenSSH's sshd with each accepted host-key type, and signs in with a password. | [Upgrading the browser SSH client](spec/DEPENDENCY_PINS.md#upgrading-the-browser-ssh-client-microsoftdev-tunnels-ssh) |
| WebRTC DTLS | Encrypts the WebRTC data channel, beneath the AEAD on every WebRTC exchange. | Negotiated by the two WebRTC stacks. Alcove sets no DTLS parameter in the browser. The CLI has werift offer DTLS 1.2 and 1.3, where werift's default is 1.2 alone, and turns on werift's `sped` option, which between two CLI parties carries the DTLS handshake's plaintext messages inside the ICE connectivity checks ([WEBRTC_STACK.md](spec/WEBRTC_STACK.md#the-behavioural-assumptions)). The algorithms are werift's and the browser's defaults, which this document does not list or measure. | `werift` in the CLI; the browser's WebRTC stack in the web application | None. The scoped claim does not reach WebRTC. | Not measured here. A classical key exchange is broken by Shor, and exchange content stays under the AEAD, whose exposure is the key-agreement row's. | No check of the DTLS algorithms. `apps/cli/test/integration/webrtc/dtlsFingerprint.test.ts` checks that werift refuses a certificate whose fingerprint the session description did not name. | [Upgrading the CLI WebRTC peer](spec/WEBRTC_STACK.md#upgrading-the-cli-webrtc-peer-werift) |
| Release signatures and build provenance | Lets an operator check that a published container image, the hosted web application's manifest, the Windows installer of a release that has one, or the signaling broker's archive came from the project's own workflows, and lets CI check that the vendored PSI engine's tarball came from this repository's engine release workflow. | Sigstore keyless signing. `cosign` signs with a short-lived certificate issued against the workflow's OIDC identity and records the signature in a public transparency log, and `actions/attest-build-provenance` adds a provenance attestation. The Windows installer has the attestation alone, with no `cosign` or Authenticode signature. The key types, curve and signature algorithm are Sigstore's and GitHub's to choose, and are unmeasured here. | `cosign` in the release, Pages deployment, and broker build workflows (`release.yaml`, `pages_deploy.yaml`, `broker_core_build.yaml`), GitHub's attestation action, and, for the PSI tarball, `gh attestation verify` in CI while the tarball's provenance marker is armed ([Arming state](PREBUILD_REVENDOR.md#arming-state)). | None. The scoped claim does not reach these signatures, and this document makes no FIPS statement about them. | Not measured here. If Sigstore's keys are elliptic-curve, Shor breaks them, and a forged signature or provenance statement on a substituted artifact would pass the published verify commands. A digest in the signed statement is weakened by Grover, not broken. | No known-answer check of the signature primitives, which are Sigstore's. The workflows run the verify command (`cosign verify` or `verify-blob`) after each signing step. The PSI tarball's provenance check is described in [Third-party code](spec/THIRD_PARTY_CODE.md#the-vendored-openminedpsijs-addon). | [Verifying a Release](RELEASES.md#verifying-a-release), [Third-party code](spec/THIRD_PARTY_CODE.md#the-vendored-openminedpsijs-addon) |
| Page-delivery TLS | Delivers the code a browser party runs from the hosted web application, so it is in that party's trust path ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#what-it-protects-and-from-whom)). | TLS between the browser and Cloudflare Pages, negotiated by Cloudflare's edge and the browser. The certificate's key type and curve, and the key-exchange groups, are Cloudflare's to choose. The key type is unmeasured here, and the one observation of the groups is in [Transport key exchange](notes/key-establishment-fips-boundary.md#transport-key-exchange). | Cloudflare Pages' edge; the browser's TLS stack. | None. The scoped claim does not reach this connection. | The certificate key type is not measured here. If it is elliptic-curve, Shor breaks it, and a service that could forge the certificate could serve modified code to browser parties. That attack must be made in real time. | No check of the certificate or the negotiated groups. The signed manifest of the deployed files, published at each release and each deploy of `main`, can be compared by an operator against what the site serves, and no workflow does so ([RELEASES.md](RELEASES.md#hosted-web-application)). | [What it protects, and from whom](SECURITY_DESIGN.md#what-it-protects-and-from-whom) |

Notes:

1. The P-384 group and the scalars from BoringSSL's generator are stated in [PROTOCOL.md](spec/PROTOCOL.md#psi-base-function), and the hash to the curve, its suite and its tag in [The masking map](spec/PROTOCOL.md#the-masking-map). The vendored package ships compiled code only, so the shipped binary is measured against that map by the known answer in the pinning-check column.
2. Each row was checked against the code at these paths:
   - PSI group: `packages/psi/src/psiEngine.ts` and `psiBackend.ts`.
   - Key agreement and the Noise chaining KDF: `packages/session/src/kex.ts`.
   - Application KDF, MAC, digest, and TURN credential: `hkdfDerive`, `hmacSha256`, `sha256`, and `hmacSha1` in `packages/crypto-primitives/src/crypto.ts`. Their callers are `auth.ts`, `kex.ts`, `nextSecret.ts` and `rotationHistory.ts` under `packages/session/src/`, `rendezvous.ts` under `packages/webrtc/src/`, `relayCredential.ts` (`mintRelayCredential`) under `packages/relay/src/`, `config/termsUpdate.ts` under `packages/core/src/`, `sshHostKey.ts` under `packages/file-sync/src/`, `exchangeRecord.ts` and `signedReceipt.ts` under `packages/records/src/`, `signingIdentity.ts` under `packages/signing/src/`, `canonicalHmac.ts` under `packages/document-schema/src/`, and `relayRegistrarProof.ts` and `websocketRelayProof.ts` under `packages/relay-protocol/src/`. `packages/core/src/config/invitation.ts` calls `crypto.subtle.digest` directly for the invitation checksum, and `nextSecret.ts` calls `crypto.subtle.deriveKey` directly for the rotation's wrapping keys.
   - Key wrap and the rotation-value draw: `packages/session/src/nextSecret.ts`.
   - Signatures: `packages/signing/src/signingKeys.ts` and `signingIdentity.ts`, and `packages/records/src/signedReceipt.ts`.
   - Payload AEAD: `packages/session/src/encryptedMessageConnection.ts`, with envelope version 2's chunking in `packages/connection/src/chunkedAead.ts`, keyed by `deriveAeadKey` in `packages/session/src/auth.ts`.
   - SSH: the `algorithms` filter in `packages/file-sync/src/internal/sftpConnect.ts`, and the key-exchange narrowing in `apps/cli/src/connection/sftpKexCapability.ts`.
   - SSH, browser client: `sshSessionConfiguration.ts`, `ed25519PublicKeyAlgorithm.ts` and `nonExtractableEcdsaKey.ts` in `apps/web/src/psi/transport/browserSsh/`.
   - WebRTC DTLS: `apps/cli/src/connection/webrtc/weriftPeer.ts`.
3. A WebRTC exchange that falls back to the WebSocket relay runs over TLS to the relay in place of the data channel, again beneath the AEAD ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#channel-security)).
4. Random values Alcove's own code draws, such as shared secrets, binding nonces, and commitment salts, come from the platform generator: `crypto.getRandomValues`, or `randomBytes` from `node:crypto` for the CLI's broker registration token. Key pairs and the two rotation values come from `crypto.subtle.generateKey`.
5. The applications also compute SHA-256 digests outside core that name local state, such as an invitation id or a lock name. They are not listed.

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
- Whether Alcove meets any safeguard of the HIPAA Security Rule. This document does not map Alcove's design to that rule and has not been checked against it. What Alcove does is in the [NIST SP 800-53 table](#nist-sp-800-53).

**The accounting of disclosures**

[45 CFR 164.528](https://www.ecfr.gov/current/title-45/section-164.528) (eCFR, as of August 7, 2026), paragraph (a)(1), gives an individual "a right to receive an accounting of disclosures of protected health information made by a covered entity in the six years prior to the date on which the accounting is requested", and lists nine exceptions. Paragraph (b)(2) states what the accounting must include for each disclosure.

Once an exchange has disclosed, each party writes a self-attested, unsigned exchange record, whether or not the run went on to finish, stating which it was ([EXCHANGE_RECORD.md](spec/EXCHANGE_RECORD.md)). It contains no protected values. A run killed from outside, by a power loss for example, writes no record, and neither does a run given `--no-record`. The table sets it beside the elements of paragraph (b)(2):

| Paragraph (b)(2) | In the exchange record |
|------------------|------------------------|
| (i) "The date of the disclosure" | Yes: the record's UTC date and time. |
| (ii) "The name of the entity or person who received the protected health information and, if known, the address of such entity or person" | The name the partner stated for itself, absent where it stated none. There is no field for an address. |
| (iii) "A brief description of the protected health information disclosed" | The names of the payload columns sent, a description of each where the terms give one, the fields matched on, the number of records this party contributed, and the result size where both parties learn it. |
| (iv) "A brief statement of the purpose of the disclosure that reasonably informs the individual of the basis for the disclosure or, in lieu of such statement, a copy of a written request" | The purpose, only where the agreed terms name a data sharing agreement and state a purpose for it. Both are optional. |

- **It names no individual.** The record is one per exchange, so which individuals' information was disclosed must come from your own files.
- **Agree on terms with a named partner and a stated purpose** if you will file these records toward an accounting. The command line warns at terms agreement on a run that will write a record and finds the partner unnamed. It gives no such warning for a missing purpose.
- **Keeping the records.**
  - Retaining the per-run source is the operator's own step on the command line and for one-off browser exchanges. For a recurring exchange run from the web application, each run that discloses files its record in the exchange's own accounting of disclosures -- including a run cancelled or cut after its payload was sent, marked as such -- exportable as a table and deleted with the exchange (see [MANAGED_EXCHANGE.md](MANAGED_EXCHANGE.md#the-accounting-of-disclosures)).
  - The record can also contain a note of where this party filed the result and its retention schedule. Paragraph (b)(2) does not list it.
- **What stays with your agency.** Whether a given disclosure is accountable, and keeping and producing the accounting.

### FERPA considerations

Supporting services and the partner see what the [HIPAA section](#hipaa-considerations) lists, the quick-exchange exception included. The decision to disclose education records, to whom, and under which provision of 34 CFR Part 99 is the educational agency's. Alcove enforces no FERPA-specific control.

[34 CFR 99.32](https://www.ecfr.gov/current/title-34/section-99.32) (eCFR, as of August 7, 2026), the only section of Part 99 this document has been checked against, states in paragraph (a)(1) that an educational agency or institution "must maintain a record of each request for access to and each disclosure of personally identifiable information from the education records of each student". Paragraph (a)(2) has it kept with the student's education records as long as they are maintained. Paragraph (a)(3) has it include "The parties who have requested or received personally identifiable information" and "The legitimate interests the parties had in requesting or obtaining the information". Paragraph (d) lists when paragraph (a) does not apply.

The exchange record described above is one per exchange and names no student. It names the partner and states the purpose only where the agreed terms do. An agency can keep it as a source for its own record; maintaining the record of disclosures stays with the agency.

### CJIS considerations

Alcove has not been assessed against the FBI CJIS Security Policy. **Do not use Alcove for CJI workloads without an independent CJIS assessment.**

Version 6.1 of the policy (June 25, 2026, from [fbi.gov/cjis](https://www.fbi.gov/cjis)) states:

- **SC-13, for CJI in transit:** "cryptographic modules which are Federal Information Processing Standard (FIPS) 140-3 certified, or a FIPS validated algorithm for symmetric key encryption and decryption (FIPS 197 [AES]), with a symmetric cipher key of at least 256-bit strength". It adds: "FIPS 140-2 certificates will not be acceptable after September 21, 2026."
- **SC-28, for CJI at rest** outside physically secure locations: "cryptographic modules which are certified FIPS 140-3 with a symmetric cipher key of at least 256-bit strength, or FIPS 197 with a symmetric cipher key of at least 256-bit strength".
- **Controls on the environment,** among them multi-factor authentication (IA-2), audit record retention "for a minimum of one (1) year or until it is determined they are no longer needed" for the purposes it lists (AU-11), physical protection (PE), and personnel security (PS). Alcove provides none of these.

What Alcove has beside the first two:

- No artifact Alcove publishes is FIPS 140-validated. The `-fips` image embeds a validated module, no operational environment on its certificate is a container, and the default image embeds none ([FIPS 140](#fips-140)).
- The private set intersection uses a scheme no NIST publication specifies, whatever module is beneath it.
- A quick exchange has no encryption of Alcove's own.
- Alcove encrypts nothing on disk.

### IRS Publication 1075 considerations

Alcove has not been assessed against IRS Publication 1075. **Do not use Alcove for FTI workloads without an independent assessment.**

[Publication 1075](https://www.irs.gov/pub/irs-pdf/p1075.pdf) (Rev. 11-2021) states:

- **Section 4.0:** "Selected controls are based on the moderate security baseline defined by NIST and have been tailored". Requirements the IRS adds are marked IRS-Defined.
- **SC-13:** "Latest FIPS-140 validated encryption mechanism".
- **IA-7:** "A product does not meet the FIPS 140 requirements by simply implementing an approved security function. Only modules tested and validated to FIPS 140 standards meet the applicability requirements for cryptographic modules to protect sensitive information."
- **AU-11:** "Retain audit records seven (7) years".
- **Configuration management, IRS-Defined:** agencies "must use SCSEMs provided on the Office of Safeguards website to ensure secure configurations". An SCSEM is a Safeguards Computer Security Evaluation Matrix, which section 3.2 describes as what the Office of Safeguards' reviewers assess systems with.
- **Section 3.3.1:** "FTI may only be introduced to cloud environments that have been provided an authorization by the Joint Advisory Board (JAB) or a Federal Agency." The project's services hold no FedRAMP authorization ([FedRAMP and StateRAMP](#fedramp-and-stateramp)).

The four facts at the end of the [CJIS section](#cjis-considerations) are the same here.

## State and local laws

Alcove enforces no jurisdiction-specific control, and this document describes no state or local law. Your agency is responsible for finding which laws apply, privacy, breach, records, and biometric laws among them, and for any notice, opt-out, retention limit, or data-subject process they call for. No collected set of state-law guidance is available: consult your own counsel.

## Supply chain

### Section 889

This document makes no determination under Section 889 of the John S. McCain National Defense Authorization Act for Fiscal Year 2019, and has not been checked against its text. To check a published image for a given vendor's software, read two lists, one per layer:

- **The npm dependency tree:** the CycloneDX Software Bill of Materials (SBOM) attached to each release.
- **The OS packages:** the attribution lists beside [NOTICE](../NOTICE), one for each of the default image, the FIPS variant, and the SFTP relay image (`NOTICE-os-packages-sftp-relay.tsv`). Each has one row per package the image's own package manager records, generated from the built image (`scripts/generate-os-package-attribution.mjs`). CI compares the amd64 image's package set and license strings against the committed list, and reports a changed version without failing ([CONTAINER_IMAGES.md](spec/CONTAINER_IMAGES.md#the-os-layer-attribution-lists)).

**Neither covers the Node.js runtime.** Each image installs it as an upstream binary distribution rather than as an npm or OS package, so what identifies it is the version and digest each image pins, recorded in [CONTAINER_IMAGES.md](spec/CONTAINER_IMAGES.md).

### Software Bill of Materials

The release workflow generates the SBOM and attaches it to every GitHub Release. It covers the npm dependency tree and no OS package; its scope is in [RELEASES.md](RELEASES.md#software-bill-of-materials-sbom).

### Dependency origins and licenses

- **Vendored and redistributed components,** and their upstreams, are in [NOTICE](../NOTICE).
- **npm packages:** the SBOM lists the license each installed package declares.
- **OS packages:** the attribution lists record the license string each package's manager declares. They are not an audit of the package's contents.
- **License policy.** The [dependency policy](../CONTRIBUTING.md#dependency-policy) covers the npm tree only. The images' OS layers include packages whose declared licenses carry GPL-3.0 or LGPL-3.0 terms, as their base distributions ship them.

### Release integrity

- **Container images** are signed with Cosign keylessly through Sigstore, against the release workflow's OIDC identity rather than a project-held key. Every signature is recorded in Rekor's public transparency log.
- **Each released image has a SLSA build provenance attestation** over the same manifest-list digest, signed through Sigstore against the same identity. It states the source repository, the commit, and the workflow that built the image. The signature and the attestation are in each registry beside the image, where an admission policy can check them ([Admitting only the released image](DEPLOYMENT.md#admitting-only-the-released-image)). Releases up to and including v0.9.0-beta.1 have the attestation in GitHub's store only.
- **Release tags** are signed with a maintainer's SSH key. The release workflow verifies the tag against the `allowed_signers` file on `main` before anything publishes, and a verifier checks it the same way ([RELEASES.md](RELEASES.md#source-integrity)).
- **Each release signs a manifest of the hosted web application's files** and attests its provenance. It lists every file of the hosted application and the demo site with its SHA-256, so a party can compare what the site serves with what the release built. It does not show what any other browser received.
- **The Windows installer has a build provenance attestation and no signature,** neither Cosign nor Authenticode, so Windows warns when it is installed. A release has the installer only when its test passed; v0.9.0-beta.3 is the first with it ([RELEASES.md](RELEASES.md#windows-installer)).
- **The check.** `npm run check:release-signing` checks that the release workflow signs and attests each image before tagging it. It does not read the installer's attestation step.
- **Limits.** The build, the signature, and the attestation are all produced by a workflow in the same repository as the source, not by an isolated trusted builder, so they are trustworthy to the extent that repository's Actions configuration is. Alcove makes no claim to a specific SLSA build level.

Verification procedures are in [Verifying a release](RELEASES.md#verifying-a-release), [Build provenance](RELEASES.md#build-provenance), and [Hosted web application](RELEASES.md#hosted-web-application).

## Authority to Operate

Alcove does not hold an ATO. NIST SP 800-53 Rev. 5's glossary, taking the definition from OMB Circular A-130, defines an authorization to operate as "The official management decision given by a senior Federal official or officials to authorize operation of an information system and to explicitly accept the risk to agency operations" and to the others it lists, "based on the implementation of an agreed-upon set of security and privacy controls".

This repository's documentation can support an agency's own ATO process and does not substitute for it: the threat model and authentication design in [SECURITY_DESIGN.md](SECURITY_DESIGN.md), the protocol in [PROTOCOL.md](spec/PROTOCOL.md), the [control mapping](#nist-sp-800-53) above, and the SBOM described in [RELEASES.md](RELEASES.md).

## Privacy review

Start with the project's privacy statement, [PRIVACY.md](../PRIVACY.md). A reviewer will also want:

- what is sent, and what is kept: [What your partner receives](../PRIVACY.md#what-your-partner-receives) and [What Alcove retains on your systems](../PRIVACY.md#what-alcove-retains-on-your-systems);
- what third parties can see: [What supporting services can observe](../PRIVACY.md#what-supporting-services-can-observe);
- how the data and the shared secret are protected, and from whom: [Data handling](SECURITY_DESIGN.md#data-handling), [Key file security](SECURITY_DESIGN.md#key-file-security), and [Threat model](SECURITY_DESIGN.md#threat-model);
- who operates what: [SHARED_RESPONSIBILITY.md](SHARED_RESPONSIBILITY.md).

### Privacy Impact Assessment

The project does not publish a privacy impact assessment (PIA), and a privacy statement is not a substitute for one. NIST SP 800-53 Rev. 5, control RA-8, describes a PIA as "an analysis of how personally identifiable information is handled to ensure that handling conforms to applicable privacy requirements, determine the privacy risks associated with an information system or activity, and evaluate ways to mitigate privacy risks".

The deploying agency has facts the project does not: the system owner, the authority for collection, the populations whose records are linked, and the retention schedule for the output. The project's side is in [PRIVACY.md](../PRIVACY.md) and this document. If your agency needs it restated in a particular PIA template, ask through the channels in [SUPPORT.md](../SUPPORT.md).

## Reporting compliance gaps

If you find a compliance gap this document does not address:

- Open a [GitHub issue](https://github.com/georgetown-mdi/alcove/issues) with "compliance" in its title if the gap is not security-sensitive.
- Follow the private reporting process in [SECURITY.md](../SECURITY.md) if it is.

## See also

- [FIPS_SFTP_PROFILE.md](FIPS_SFTP_PROFILE.md) - constraining an SFTP exchange's SSH layer to approved algorithms
- [INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md) - the responder-side runbook, and the dated exercise record
- [KEY_EXCHANGE.md](spec/KEY_EXCHANGE.md) - key-exchange protocol specification
- [PRIVACY.md](../PRIVACY.md) - the project's privacy statement, by deployment
- [PROTOCOL.md](spec/PROTOCOL.md) - PSI protocol specification
- [RELEASES.md](RELEASES.md) - release artifacts, signing, and SBOM
- [SECURITY.md](../SECURITY.md) - vulnerability reporting and response
- [SECURITY_DESIGN.md](SECURITY_DESIGN.md) - threat model, authentication design, channel security
- [SHARED_RESPONSIBILITY.md](SHARED_RESPONSIBILITY.md) - what the project and the agency each operate, per deployment
